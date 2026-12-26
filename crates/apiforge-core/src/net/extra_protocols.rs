use std::future::Future;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::db_tls::{upgrade_to_tls, DbStream};
use crate::net::redact::now_ms;

const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;
const MAX_MQTT_MESSAGES: usize = 200;
fn default_mqtt_port() -> u16 { 1883 }
fn default_listen_ms() -> u64 { 2_500 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MqttActionRequest {
    pub host: String,
    #[serde(default = "default_mqtt_port")] pub port: u16,
    #[serde(default)] pub client_id: String, #[serde(default)] pub username: String, #[serde(default)] pub password: String,
    pub action: String, pub topic: String, #[serde(default)] pub payload: String,
    #[serde(default = "default_listen_ms")] pub listen_ms: u64, #[serde(default)] pub use_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MqttMessageItem { pub topic: String, pub payload: String, pub size_bytes: usize, pub timestamp_ms: u64 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MqttActionResponse {
    pub ok: bool, pub action: String, pub duration_ms: u64, pub summary: String,
    pub messages: Vec<MqttMessageItem>, #[serde(default)] pub error: Option<String>,
}

async fn io_to<T, E: std::fmt::Display>(t: Duration, f: impl Future<Output = Result<T, E>>, ctx: &str) -> Result<T, ApiForgeError> {
    tokio::time::timeout(t, f).await.map_err(|_| ApiForgeError::Stream(format!("{ctx} timed out")))?.map_err(|e| ApiForgeError::Stream(format!("{ctx} failed: {e}")))
}

fn read_be_i16(b: &[u8], p: &mut usize) -> Result<i16, ApiForgeError> {
    if *p + 2 > b.len() { return Err(ApiForgeError::Stream("truncated Kafka i16".into())); }
    let v = i16::from_be_bytes([b[*p], b[*p + 1]]); *p += 2; Ok(v)
}
fn read_be_i32(b: &[u8], p: &mut usize) -> Result<i32, ApiForgeError> {
    if *p + 4 > b.len() { return Err(ApiForgeError::Stream("truncated Kafka i32".into())); }
    let v = i32::from_be_bytes([b[*p], b[*p + 1], b[*p + 2], b[*p + 3]]); *p += 4; Ok(v)
}
fn read_kafka_str(b: &[u8], p: &mut usize) -> Result<String, ApiForgeError> {
    let len = read_be_i16(b, p)?; if len < 0 { return Ok(String::new()); }
    let n = len as usize; if *p + n > b.len() { return Err(ApiForgeError::Stream("truncated Kafka string".into())); }
    let s = String::from_utf8_lossy(&b[*p..*p + n]).into_owned(); *p += n; Ok(s)
}

/// Probes a Kafka broker using MetadataRequest v0 (`api_key = 3`) and parses brokers & topics.
pub async fn probe_kafka_broker(req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant) -> Result<DbQueryResponse, ApiForgeError> {
    let (host, target_port) = (req.host.trim(), if port == 0 { 9092 } else { port });
    let mut frame = Vec::with_capacity(26);
    frame.extend_from_slice(&22i32.to_be_bytes()); frame.extend_from_slice(&3i16.to_be_bytes());
    frame.extend_from_slice(&0i16.to_be_bytes()); frame.extend_from_slice(&1i32.to_be_bytes());
    frame.extend_from_slice(&8i16.to_be_bytes()); frame.extend_from_slice(b"apiforge"); frame.extend_from_slice(&0i32.to_be_bytes());
    let mut stream = io_to(timeout, TcpStream::connect((host, target_port)), "Kafka connect").await?;
    io_to(timeout, stream.write_all(&frame), "Kafka write").await?;
    let mut lb = [0u8; 4]; io_to(timeout, stream.read_exact(&mut lb), "Kafka size").await?;
    let resp_len = i32::from_be_bytes(lb) as usize;
    if !(8..=MAX_FRAME_BYTES).contains(&resp_len) { return Err(ApiForgeError::Stream(format!("invalid Kafka size: {resp_len}"))); }
    let mut buf = vec![0u8; resp_len]; io_to(timeout, stream.read_exact(&mut buf), "Kafka body").await?;
    let mut p = 0usize; let _corr_id = read_be_i32(&buf, &mut p)?;
    let b_cnt = read_be_i32(&buf, &mut p)?.clamp(0, 1024) as usize;
    let mut brokers = Vec::with_capacity(b_cnt);
    for _ in 0..b_cnt {
        let (node_id, b_host, b_port) = (read_be_i32(&buf, &mut p)?, read_kafka_str(&buf, &mut p)?, read_be_i32(&buf, &mut p)?);
        brokers.push(json!({ "nodeId": node_id, "host": b_host, "port": b_port }));
    }
    let t_cnt = read_be_i32(&buf, &mut p)?.clamp(0, 4096) as usize;
    let mut topics = Vec::with_capacity(t_cnt);
    for _ in 0..t_cnt {
        let (err_code, name, p_cnt) = (read_be_i16(&buf, &mut p)?, read_kafka_str(&buf, &mut p)?, read_be_i32(&buf, &mut p)?.clamp(0, 4096) as usize);
        for _ in 0..p_cnt {
            let _ = (read_be_i16(&buf, &mut p)?, read_be_i32(&buf, &mut p)?, read_be_i32(&buf, &mut p)?);
            let r_cnt = read_be_i32(&buf, &mut p)?.max(0) as usize; p = p.saturating_add(r_cnt.saturating_mul(4));
            let i_cnt = read_be_i32(&buf, &mut p)?.max(0) as usize; p = p.saturating_add(i_cnt.saturating_mul(4));
        }
        topics.push(json!({ "name": name, "errorCode": err_code, "partitionCount": p_cnt }));
    }
    let result = json!({ "brokers": brokers, "topics": topics, "brokerCount": brokers.len(), "topicCount": topics.len() });
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_default();
    Ok(DbQueryResponse { ok: true, engine: "kafka".into(), duration_ms: started.elapsed().as_millis() as u64, banner: format!("Kafka Metadata ({host}:{target_port})"), result, raw_text, error: None })
}

fn push_mqtt_str(out: &mut Vec<u8>, s: &str) {
    let b = &s.as_bytes()[..s.len().min(u16::MAX as usize)];
    out.extend_from_slice(&(b.len() as u16).to_be_bytes()); out.extend_from_slice(b);
}
fn build_mqtt_pkt(hdr: u8, body: &[u8]) -> Vec<u8> {
    let (mut pkt, mut n) = (Vec::with_capacity(5 + body.len()), body.len()); pkt.push(hdr);
    loop { let mut b = (n % 128) as u8; n /= 128; if n > 0 { b |= 0x80; } pkt.push(b); if n == 0 { break; } }
    pkt.extend_from_slice(body); pkt
}
async fn read_mqtt_pkt(stream: &mut DbStream, timeout: Duration) -> Result<Option<(u8, Vec<u8>)>, ApiForgeError> {
    let mut first = [0u8; 1];
    match tokio::time::timeout(timeout, stream.read_exact(&mut first)).await {
        Err(_) => return Ok(None), Ok(Err(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Ok(Err(e)) => return Err(ApiForgeError::Stream(format!("MQTT read failed: {e}"))), Ok(Ok(_)) => {}
    }
    let (mut rem, mut mult) = (0usize, 1usize);
    for _ in 0..4 {
        let mut b = [0u8; 1]; io_to(timeout, stream.read_exact(&mut b), "MQTT length").await?;
        rem += usize::from(b[0] & 0x7F) * mult; if (b[0] & 0x80) == 0 { break; } mult *= 128;
    }
    if rem > MAX_FRAME_BYTES { return Err(ApiForgeError::Stream("MQTT packet exceeded 4 MiB".into())); }
    let mut body = vec![0u8; rem]; if rem > 0 { io_to(timeout, stream.read_exact(&mut body), "MQTT payload").await?; }
    Ok(Some((first[0], body)))
}
fn mqtt_resp(ok: bool, action: String, started: Instant, summary: String, messages: Vec<MqttMessageItem>, error: Option<String>) -> MqttActionResponse {
    MqttActionResponse { ok, action, duration_ms: started.elapsed().as_millis() as u64, summary, messages, error }
}

/// Executes an MQTT 3.1.1 publish or subscribe action over plain TCP or TLS (`DbStream`).
pub async fn execute_mqtt_action(req: MqttActionRequest) -> Result<MqttActionResponse, ApiForgeError> {
    let (host, topic) = (req.host.trim(), req.topic.trim());
    if host.is_empty() || topic.is_empty() { return Err(ApiForgeError::InvalidInput("MQTT host and topic are required".into())); }
    let action = req.action.trim().to_ascii_lowercase();
    if action != "publish" && action != "subscribe" { return Err(ApiForgeError::InvalidInput(format!("unsupported MQTT action: {action}"))); }
    let port = if req.port == 0 { if req.use_tls { 8883 } else { 1883 } } else { req.port };
    let (started, io_t) = (Instant::now(), Duration::from_secs(8));
    let tcp = io_to(io_t, TcpStream::connect((host, port)), "MQTT connect").await?;
    let mut stream = if req.use_tls { upgrade_to_tls(tcp, host, true, io_t).await? } else { DbStream::Plain(tcp) };

    let cid = if req.client_id.trim().is_empty() { format!("apiforge-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]) } else { req.client_id.trim().to_string() };
    let mut cbody = vec![0, 4, b'M', b'Q', b'T', b'T', 4];
    let mut flags = 0x02u8;
    if !req.username.is_empty() { flags |= 0x80; if !req.password.is_empty() { flags |= 0x40; } }
    cbody.extend_from_slice(&[flags, 0, 60]); push_mqtt_str(&mut cbody, &cid);
    if !req.username.is_empty() { push_mqtt_str(&mut cbody, &req.username); if !req.password.is_empty() { push_mqtt_str(&mut cbody, &req.password); } }
    io_to(io_t, stream.write_all(&build_mqtt_pkt(0x10, &cbody)), "MQTT CONNECT").await?;
    let Some((0x20, ack)) = read_mqtt_pkt(&mut stream, io_t).await? else { return Err(ApiForgeError::Stream("MQTT broker did not return CONNACK".into())); };
    if ack.get(1).copied().unwrap_or(1) != 0 {
        let code = ack.get(1).copied().unwrap_or(255);
        return Ok(mqtt_resp(false, action, started, format!("MQTT CONNACK rejected (code {code})"), Vec::new(), Some(format!("CONNACK code {code}"))));
    }
    if action == "publish" {
        let mut pbody = Vec::with_capacity(topic.len() + req.payload.len() + 2);
        push_mqtt_str(&mut pbody, topic); pbody.extend_from_slice(req.payload.as_bytes());
        io_to(io_t, stream.write_all(&build_mqtt_pkt(0x30, &pbody)), "MQTT PUBLISH").await?;
        let _ = stream.write_all(&[0xE0, 0x00]).await;
        return Ok(mqtt_resp(true, action, started, format!("Published {} bytes to '{topic}'", req.payload.len()), Vec::new(), None));
    }
    let mut sbody = vec![0, 1]; push_mqtt_str(&mut sbody, topic); sbody.push(0);
    io_to(io_t, stream.write_all(&build_mqtt_pkt(0x82, &sbody)), "MQTT SUBSCRIBE").await?;
    let deadline = Instant::now() + Duration::from_millis(req.listen_ms.clamp(200, 15_000));
    let mut messages = Vec::new();
    while messages.len() < MAX_MQTT_MESSAGES {
        let Some(rem) = deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()) else { break; };
        let Some((hdr, body)) = read_mqtt_pkt(&mut stream, rem).await? else { break; };
        if (hdr & 0xF0) == 0x90 && body.get(2) == Some(&0x80) { return Ok(mqtt_resp(false, action, started, "MQTT subscription rejected".into(), messages, Some("SUBACK failure (0x80)".into()))); }
        if (hdr & 0xF0) == 0x30 && body.len() >= 2 {
            let mut off = 2 + usize::from(u16::from_be_bytes([body[0], body[1]]));
            if off <= body.len() {
                let mtopic = String::from_utf8_lossy(&body[2..off]).into_owned();
                if ((hdr >> 1) & 0x03) > 0 && off + 2 <= body.len() { off += 2; }
                let pl = &body[off..];
                messages.push(MqttMessageItem { topic: mtopic, payload: String::from_utf8_lossy(pl).into_owned(), size_bytes: pl.len(), timestamp_ms: now_ms() });
            }
        }
    }
    let _ = stream.write_all(&[0xE0, 0x00]).await;
    Ok(mqtt_resp(true, action, started, format!("Received {} message(s) on '{topic}'", messages.len()), messages, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn db_req(engine: &str, port: u16) -> DbQueryRequest {
        serde_json::from_value(json!({ "engine": engine, "host": "127.0.0.1", "port": port, "timeoutMs": 3000 })).expect("db req")
    }

    #[tokio::test]
    async fn tests_kafka_probe_and_mqtt_over_loopback() {
        let ksrv = TcpListener::bind("127.0.0.1:0").await.expect("bind"); let kport = ksrv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = ksrv.accept().await.expect("acc"); let mut lb = [0u8; 4]; s.read_exact(&mut lb).await.expect("len");
            let mut reqb = vec![0u8; i32::from_be_bytes(lb) as usize]; s.read_exact(&mut reqb).await.expect("req");
            let mut p = Vec::new(); for n in [1i32, 1, 1] { p.extend_from_slice(&n.to_be_bytes()); }
            p.extend_from_slice(&9i16.to_be_bytes()); p.extend_from_slice(b"127.0.0.1"); p.extend_from_slice(&9092i32.to_be_bytes());
            p.extend_from_slice(&1i32.to_be_bytes()); p.extend_from_slice(&0i16.to_be_bytes()); p.extend_from_slice(&6i16.to_be_bytes()); p.extend_from_slice(b"orders");
            p.extend_from_slice(&1i32.to_be_bytes()); p.extend_from_slice(&0i16.to_be_bytes()); for n in [0i32, 1, 0, 0] { p.extend_from_slice(&n.to_be_bytes()); }
            s.write_all(&(p.len() as i32).to_be_bytes()).await.expect("wl"); s.write_all(&p).await.expect("wp");
        });
        let kresp = probe_kafka_broker(&db_req("kafka", kport), kport, Duration::from_secs(2), Instant::now()).await.expect("kafka");
        assert!(kresp.ok && kresp.result["brokers"][0]["nodeId"] == json!(1) && kresp.result["topics"][0]["name"] == json!("orders"));

        let qsrv = TcpListener::bind("127.0.0.1:0").await.expect("bind"); let qport = qsrv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (s, _) = qsrv.accept().await.expect("acc"); let mut db = DbStream::Plain(s);
            assert_eq!(read_mqtt_pkt(&mut db, Duration::from_secs(2)).await.expect("c").expect("p").0, 0x10);
            db.write_all(&[0x20, 2, 0, 0]).await.expect("connack");
            let (ph, pb) = read_mqtt_pkt(&mut db, Duration::from_secs(2)).await.expect("pub").expect("p");
            assert_eq!(ph, 0x30); assert!(pb.ends_with(b"hello"));
        });
        let qresp = execute_mqtt_action(MqttActionRequest { host: "127.0.0.1".into(), port: qport, client_id: "c1".into(), username: String::new(), password: String::new(), action: "publish".into(), topic: "demo/ch".into(), payload: "hello".into(), listen_ms: 500, use_tls: false }).await.expect("mqtt");
        assert!(qresp.ok && qresp.summary.contains("5 bytes"));
    }
}
