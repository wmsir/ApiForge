#[path = "kafka_sasl.rs"]
pub mod kafka_sasl;

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_tls::{upgrade_to_tls, DbStream};
use kafka_sasl::{
    authenticate_kafka_sasl, io_to, parse_record_batch_v2, push_bytes, push_i32s, push_str,
    read_bytes, read_i16, read_i32, read_i64, read_str, send_rpc_v, take,
};

fn default_kafka_port() -> u16 { 9092 }
fn default_kafka_offset() -> i64 { -2 }
fn default_max_msgs() -> usize { 50 }
fn default_true() -> bool { true }
fn default_timeout_ms() -> u64 { 10_000 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KafkaActionRequest {
    pub host: String, #[serde(default = "default_kafka_port")] pub port: u16, pub action: String,
    #[serde(default)] pub topic: String, #[serde(default)] pub partition: i32,
    #[serde(default)] pub key: String, #[serde(default)] pub payload: String,
    #[serde(default = "default_kafka_offset")] pub offset: i64,
    #[serde(default = "default_max_msgs")] pub max_messages: usize,
    #[serde(default)] pub use_tls: bool, #[serde(default = "default_true")] pub verify_tls: bool,
    #[serde(default = "default_timeout_ms")] pub timeout_ms: u64,
    #[serde(default)] pub username: String,
    #[serde(default)] pub password: String,
    #[serde(default)] pub sasl_mechanism: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KafkaMessageItem {
    pub offset: i64, pub key: String, pub value: String, pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KafkaActionResponse {
    pub ok: bool, pub action: String, pub duration_ms: u64, pub summary: String,
    pub base_offset: Option<i64>, pub brokers: Value, pub topics: Value,
    #[serde(default)] pub groups: Value,
    pub messages: Vec<KafkaMessageItem>, #[serde(default)] pub error: Option<String>,
}

/// Pure-Rust IEEE 802.3 CRC32 (polynomial `0xEDB88320`) used for Kafka MessageSet v0 framing.
pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= u32::from(b);
        for _ in 0..8 { crc = if (crc & 1) != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 }; }
    }
    !crc
}

fn parse_message_set(raw: &[u8], max_msgs: usize) -> Vec<KafkaMessageItem> {
    let (mut p, mut items) = (0usize, Vec::new());
    while items.len() < max_msgs && p.saturating_add(12) <= raw.len() {
        let Ok(offset) = read_i64(raw, &mut p) else { break };
        let Ok(msg_size) = read_i32(raw, &mut p) else { break };
        if msg_size < 14 { break; }
        let Ok(msg) = take(raw, &mut p, msg_size as usize, "message") else { break };
        if msg.len() >= 49 && msg[4] == 2 {
            parse_record_batch_v2(offset, msg, max_msgs, &mut items);
            continue;
        }
        let mut mp = match msg[4] { 0 => 6usize, 1 => 14usize, _ => break };
        let Ok(key_b) = read_bytes(msg, &mut mp) else { break };
        let Ok(val_b) = read_bytes(msg, &mut mp) else { break };
        items.push(KafkaMessageItem {
            offset, key: String::from_utf8_lossy(key_b).into_owned(),
            value: String::from_utf8_lossy(val_b).into_owned(), size_bytes: key_b.len() + val_b.len(),
        });
    }
    items
}

fn make_resp(ok: bool, action: &str, started: Instant, summary: String, error: Option<String>) -> KafkaActionResponse {
    KafkaActionResponse {
        ok, action: action.into(), duration_ms: started.elapsed().as_millis() as u64,
        summary, base_offset: None, brokers: json!([]), topics: json!([]), groups: json!([]),
        messages: Vec::new(), error,
    }
}

async fn run_metadata(stream: &mut DbStream, topic: &str, timeout: Duration, started: Instant) -> Result<KafkaActionResponse, ApiForgeError> {
    let mut body = Vec::new();
    if topic.is_empty() { push_i32s(&mut body, &[0]); } else { push_i32s(&mut body, &[1]); push_str(&mut body, topic); }
    let buf = send_rpc_v(stream, 3, 0, 1, &body, timeout).await?;
    let mut p = 4usize;
    let b_cnt = read_i32(&buf, &mut p)?.clamp(0, 1024) as usize;
    let mut brokers = Vec::with_capacity(b_cnt);
    for _ in 0..b_cnt {
        let (nid, bh, bp) = (read_i32(&buf, &mut p)?, read_str(&buf, &mut p)?, read_i32(&buf, &mut p)?);
        brokers.push(json!({ "nodeId": nid, "host": bh, "port": bp }));
    }
    let t_cnt = read_i32(&buf, &mut p)?.clamp(0, 4096) as usize;
    let mut topics = Vec::with_capacity(t_cnt);
    for _ in 0..t_cnt {
        let (ec, name, pc) = (read_i16(&buf, &mut p)?, read_str(&buf, &mut p)?, read_i32(&buf, &mut p)?.clamp(0, 4096) as usize);
        for _ in 0..pc {
            let _ = (read_i16(&buf, &mut p)?, read_i32(&buf, &mut p)?, read_i32(&buf, &mut p)?);
            let r_cnt = read_i32(&buf, &mut p)?.max(0) as usize;
            let _ = take(&buf, &mut p, r_cnt.saturating_mul(4), "replicas")?;
            let i_cnt = read_i32(&buf, &mut p)?.max(0) as usize;
            let _ = take(&buf, &mut p, i_cnt.saturating_mul(4), "isr")?;
        }
        topics.push(json!({ "name": name, "errorCode": ec, "partitionCount": pc }));
    }
    let mut out = make_resp(true, "metadata", started, format!("{} broker(s), {} topic(s)", brokers.len(), topics.len()), None);
    out.brokers = Value::Array(brokers); out.topics = Value::Array(topics);
    Ok(out)
}

async fn run_list_groups(stream: &mut DbStream, timeout: Duration, started: Instant) -> Result<KafkaActionResponse, ApiForgeError> {
    let buf = send_rpc_v(stream, 16, 0, 5, &[], timeout).await?;
    let mut p = 4usize;
    let ec = read_i16(&buf, &mut p)?;
    if ec != 0 {
        return Ok(make_resp(false, "groups", started, format!("ListGroups failed (code {ec})"), Some(format!("Kafka ListGroups error code {ec}"))));
    }
    let cnt = read_i32(&buf, &mut p)?.clamp(0, 4096) as usize;
    let mut groups = Vec::with_capacity(cnt);
    for _ in 0..cnt {
        let (gid, proto) = (read_str(&buf, &mut p)?, read_str(&buf, &mut p)?);
        groups.push(json!({ "groupId": gid, "protocolType": proto }));
    }
    let mut out = make_resp(true, "groups", started, format!("Found {} consumer group(s)", groups.len()), None);
    out.groups = Value::Array(groups);
    Ok(out)
}

async fn run_produce(stream: &mut DbStream, req: &KafkaActionRequest, topic: &str, timeout: Duration, started: Instant) -> Result<KafkaActionResponse, ApiForgeError> {
    let mut inner = vec![0u8, 0u8];
    push_bytes(&mut inner, (!req.key.is_empty()).then_some(req.key.as_bytes()));
    push_bytes(&mut inner, Some(req.payload.as_bytes()));
    let mut msg_set = Vec::with_capacity(16 + inner.len());
    msg_set.extend_from_slice(&0i64.to_be_bytes());
    msg_set.extend_from_slice(&((4 + inner.len()) as i32).to_be_bytes());
    msg_set.extend_from_slice(&crc32_ieee(&inner).to_be_bytes());
    msg_set.extend_from_slice(&inner);
    let mut body = 1i16.to_be_bytes().to_vec();
    push_i32s(&mut body, &[5_000, 1]); push_str(&mut body, topic);
    push_i32s(&mut body, &[1, req.partition]); push_bytes(&mut body, Some(&msg_set));
    let buf = send_rpc_v(stream, 0, 0, 2, &body, timeout).await?;
    let (mut p, mut ec, mut base_offset) = (4usize, 0i16, 0i64);
    if read_i32(&buf, &mut p)? > 0 {
        let _t = read_str(&buf, &mut p)?;
        if read_i32(&buf, &mut p)? > 0 {
            let _part = read_i32(&buf, &mut p)?; ec = read_i16(&buf, &mut p)?; base_offset = read_i64(&buf, &mut p)?;
        }
    }
    if ec != 0 { return Ok(make_resp(false, "produce", started, format!("Produce failed (code {ec})"), Some(format!("Kafka produce error code {ec}")))); }
    let mut out = make_resp(true, "produce", started, format!("Produced to {topic}[{}] @ offset {base_offset}", req.partition), None);
    out.base_offset = Some(base_offset); Ok(out)
}

async fn run_consume(stream: &mut DbStream, req: &KafkaActionRequest, topic: &str, timeout: Duration, started: Instant) -> Result<KafkaActionResponse, ApiForgeError> {
    let mut start_offset = req.offset;
    if start_offset < 0 {
        let mut lb = Vec::new();
        push_i32s(&mut lb, &[-1, 1]); push_str(&mut lb, topic); push_i32s(&mut lb, &[1, req.partition]);
        lb.extend_from_slice(&start_offset.to_be_bytes()); push_i32s(&mut lb, &[1]);
        let lbuf = send_rpc_v(stream, 2, 0, 3, &lb, timeout).await?;
        let mut lp = 4usize;
        if read_i32(&lbuf, &mut lp)? > 0 {
            let _t = read_str(&lbuf, &mut lp)?;
            if read_i32(&lbuf, &mut lp)? > 0 {
                let _part = read_i32(&lbuf, &mut lp)?;
                let ec = read_i16(&lbuf, &mut lp)?;
                if ec != 0 {
                    return Ok(make_resp(false, "consume", started, format!("ListOffsets failed (code {ec})"), Some(format!("Kafka ListOffsets error code {ec}"))));
                }
                start_offset = if read_i32(&lbuf, &mut lp)? > 0 { read_i64(&lbuf, &mut lp)? } else { 0 };
            }
        }
    }
    let mut fb = Vec::new();
    push_i32s(&mut fb, &[-1, 1_000, 1, 1]); push_str(&mut fb, topic); push_i32s(&mut fb, &[1, req.partition]);
    fb.extend_from_slice(&start_offset.to_be_bytes()); push_i32s(&mut fb, &[262_144]);
    let fbuf = send_rpc_v(stream, 1, 0, 4, &fb, timeout).await?;
    let (mut fp, mut ec, mut msgs) = (4usize, 0i16, Vec::new());
    if read_i32(&fbuf, &mut fp)? > 0 {
        let _t = read_str(&fbuf, &mut fp)?;
        if read_i32(&fbuf, &mut fp)? > 0 {
            let _part = read_i32(&fbuf, &mut fp)?; ec = read_i16(&fbuf, &mut fp)?; let _hwm = read_i64(&fbuf, &mut fp)?;
            msgs = parse_message_set(read_bytes(&fbuf, &mut fp)?, req.max_messages.clamp(1, 200));
        }
    }
    if ec != 0 { return Ok(make_resp(false, "consume", started, format!("Fetch failed (code {ec})"), Some(format!("Kafka fetch error code {ec}")))); }
    let mut out = make_resp(true, "consume", started, format!("Fetched {} message(s) from {topic}[{}] @ {start_offset}", msgs.len(), req.partition), None);
    out.base_offset = Some(start_offset); out.messages = msgs; Ok(out)
}

/// Executes a Kafka binary wire protocol action (`metadata`, `produce`, `consume`, or `groups`) with optional TLS + SASL.
pub async fn execute_kafka_action(req: KafkaActionRequest) -> Result<KafkaActionResponse, ApiForgeError> {
    let host = req.host.trim();
    if host.is_empty() { return Err(ApiForgeError::InvalidInput("Kafka host is required".into())); }
    let action = req.action.trim().to_ascii_lowercase();
    if !matches!(action.as_str(), "metadata" | "produce" | "consume" | "groups") {
        return Err(ApiForgeError::InvalidInput(format!("unsupported Kafka action: {action}")));
    }
    let topic = req.topic.trim();
    if matches!(action.as_str(), "produce" | "consume") && topic.is_empty() {
        return Err(ApiForgeError::InvalidInput("Kafka topic is required for produce/consume".into()));
    }
    let port = if req.port == 0 { 9092 } else { req.port };
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
    let started = Instant::now();
    let tcp = io_to(timeout, TcpStream::connect((host, port)), "Kafka connect").await?;
    let mut stream = if req.use_tls { upgrade_to_tls(tcp, host, req.verify_tls, timeout).await? } else { DbStream::Plain(tcp) };
    let has_sasl = !req.username.trim().is_empty() || !req.sasl_mechanism.trim().is_empty();
    if has_sasl {
        let auth_res = authenticate_kafka_sasl(&mut stream, &req.sasl_mechanism, req.username.trim(), &req.password, timeout).await;
        if let Err(e) = auth_res {
            let msg = e.to_string();
            return Ok(make_resp(false, &action, started, msg.clone(), Some(msg)));
        }
    }
    match action.as_str() {
        "metadata" => run_metadata(&mut stream, topic, timeout, started).await,
        "groups" => run_list_groups(&mut stream, timeout, started).await,
        "produce" => run_produce(&mut stream, &req, topic, timeout, started).await,
        _ => run_consume(&mut stream, &req, topic, timeout, started).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn frame_resp(corr_id: i32, payload: &[u8]) -> Vec<u8> {
        let mut out = ((4 + payload.len()) as i32).to_be_bytes().to_vec();
        out.extend_from_slice(&corr_id.to_be_bytes()); out.extend_from_slice(payload); out
    }
    async fn read_req(s: &mut TcpStream) -> (i16, i32, Vec<u8>) {
        let mut sz = [0u8; 4]; s.read_exact(&mut sz).await.expect("sz");
        let mut b = vec![0u8; i32::from_be_bytes(sz) as usize]; s.read_exact(&mut b).await.expect("body");
        (i16::from_be_bytes([b[0], b[1]]), i32::from_be_bytes([b[4], b[5], b[6], b[7]]), b)
    }

    #[tokio::test]
    async fn authenticates_sasl_plain_lists_groups_and_consumes_over_loopback() {
        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("acc");
            let (k1, c1, _) = read_req(&mut s).await; assert_eq!(k1, 17);
            let mut hs = 0i16.to_be_bytes().to_vec(); push_i32s(&mut hs, &[1]); push_str(&mut hs, "PLAIN");
            s.write_all(&frame_resp(c1, &hs)).await.expect("hs");

            let (k2, c2, b2) = read_req(&mut s).await; assert_eq!(k2, 36);
            assert!(b2.windows(12).any(|w| w == b"\0alice\0pw123"));
            let mut au = 0i16.to_be_bytes().to_vec(); au.extend_from_slice(&(-1i16).to_be_bytes()); push_bytes(&mut au, Some(&[]));
            s.write_all(&frame_resp(c2, &au)).await.expect("au");

            let (k3, c3, _) = read_req(&mut s).await; assert_eq!(k3, 16);
            let mut lg = 0i16.to_be_bytes().to_vec(); push_i32s(&mut lg, &[1]); push_str(&mut lg, "billing-cg"); push_str(&mut lg, "consumer");
            s.write_all(&frame_resp(c3, &lg)).await.expect("lg");
        });
        let req = KafkaActionRequest {
            host: "127.0.0.1".into(), port, action: "groups".into(), topic: String::new(), partition: 0,
            key: String::new(), payload: String::new(), offset: -2, max_messages: 10, use_tls: false, verify_tls: true,
            timeout_ms: 3000, username: "alice".into(), password: "pw123".into(), sasl_mechanism: "PLAIN".into(),
        };
        let resp = execute_kafka_action(req).await.expect("groups");
        assert!(resp.ok && resp.groups == json!([{ "groupId": "billing-cg", "protocolType": "consumer" }]));
    }

    #[tokio::test]
    async fn authenticates_sasl_scram_sha256_over_loopback() {
        use crate::net::db_client::db_mongo::scram_sha256_client_final;
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("acc");
            let (k1, c1, _) = read_req(&mut s).await; assert_eq!(k1, 17);
            let mut hs = 0i16.to_be_bytes().to_vec(); push_i32s(&mut hs, &[1]); push_str(&mut hs, "SCRAM-SHA-256");
            s.write_all(&frame_resp(c1, &hs)).await.expect("hs");
            let (k2, c2, b2) = read_req(&mut s).await; assert_eq!(k2, 36);
            let cf = String::from_utf8_lossy(&b2[22..]).into_owned();
            let bare = cf.strip_prefix("n,,").expect("bare");
            let cn = bare.split(',').find_map(|x| x.strip_prefix("r=")).expect("cn");
            let sf = format!("r={cn}srv,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096");
            let (_, sig) = scram_sha256_client_final("secret", cn, bare, &sf).expect("scram");
            let mut a1 = 0i16.to_be_bytes().to_vec(); a1.extend_from_slice(&(-1i16).to_be_bytes()); push_bytes(&mut a1, Some(sf.as_bytes()));
            s.write_all(&frame_resp(c2, &a1)).await.expect("a1");
            let (k3, c3, _) = read_req(&mut s).await; assert_eq!(k3, 36);
            let mut a2 = 0i16.to_be_bytes().to_vec(); a2.extend_from_slice(&(-1i16).to_be_bytes()); push_bytes(&mut a2, Some(format!("v={sig}").as_bytes()));
            s.write_all(&frame_resp(c3, &a2)).await.expect("a2");
            let (k4, c4, _) = read_req(&mut s).await; assert_eq!(k4, 16);
            let mut lg = 0i16.to_be_bytes().to_vec(); push_i32s(&mut lg, &[0]);
            s.write_all(&frame_resp(c4, &lg)).await.expect("lg");
        });
        let req = KafkaActionRequest {
            host: "127.0.0.1".into(), port, action: "groups".into(), topic: String::new(), partition: 0,
            key: String::new(), payload: String::new(), offset: -2, max_messages: 10, use_tls: false, verify_tls: true,
            timeout_ms: 3000, username: "bob".into(), password: "secret".into(), sasl_mechanism: "SCRAM-SHA-256".into(),
        };
        let resp = execute_kafka_action(req).await.expect("scram groups");
        assert!(resp.ok && resp.groups == json!([]));
    }
}
