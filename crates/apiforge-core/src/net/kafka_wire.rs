use std::future::Future;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_tls::{upgrade_to_tls, DbStream};

const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;
const CLIENT_ID: &[u8] = b"apiforge";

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

async fn io_to<T, E: std::fmt::Display>(t: Duration, f: impl Future<Output = Result<T, E>>, ctx: &str) -> Result<T, ApiForgeError> {
    tokio::time::timeout(t, f).await
        .map_err(|_| ApiForgeError::Stream(format!("{ctx} timed out")))?
        .map_err(|e| ApiForgeError::Stream(format!("{ctx} failed: {e}")))
}

fn push_i32s(out: &mut Vec<u8>, vals: &[i32]) {
    for &n in vals { out.extend_from_slice(&n.to_be_bytes()); }
}
fn push_str(out: &mut Vec<u8>, s: &str) {
    let b = &s.as_bytes()[..s.len().min(i16::MAX as usize)];
    out.extend_from_slice(&(b.len() as i16).to_be_bytes()); out.extend_from_slice(b);
}
fn push_bytes(out: &mut Vec<u8>, bytes: Option<&[u8]>) {
    match bytes {
        None => out.extend_from_slice(&(-1i32).to_be_bytes()),
        Some(b) => { out.extend_from_slice(&(b.len() as i32).to_be_bytes()); out.extend_from_slice(b); }
    }
}
fn take<'a>(b: &'a [u8], p: &mut usize, n: usize, label: &str) -> Result<&'a [u8], ApiForgeError> {
    let end = p.checked_add(n).filter(|&e| e <= b.len())
        .ok_or_else(|| ApiForgeError::Stream(format!("truncated Kafka {label}")))?;
    let s = &b[*p..end]; *p = end; Ok(s)
}
fn read_i16(b: &[u8], p: &mut usize) -> Result<i16, ApiForgeError> { let s = take(b, p, 2, "i16")?; Ok(i16::from_be_bytes([s[0], s[1]])) }
fn read_i32(b: &[u8], p: &mut usize) -> Result<i32, ApiForgeError> { let s = take(b, p, 4, "i32")?; Ok(i32::from_be_bytes([s[0], s[1], s[2], s[3]])) }
fn read_i64(b: &[u8], p: &mut usize) -> Result<i64, ApiForgeError> {
    let s = take(b, p, 8, "i64")?;
    Ok(i64::from_be_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
}
fn read_str(b: &[u8], p: &mut usize) -> Result<String, ApiForgeError> {
    let len = read_i16(b, p)?;
    if len < 0 { return Ok(String::new()); }
    Ok(String::from_utf8_lossy(take(b, p, len as usize, "string")?).into_owned())
}
fn read_bytes<'a>(b: &'a [u8], p: &mut usize) -> Result<&'a [u8], ApiForgeError> {
    let len = read_i32(b, p)?;
    if len < 0 { return Ok(&[]); }
    take(b, p, len as usize, "bytes")
}

async fn send_rpc(stream: &mut DbStream, api_key: i16, corr_id: i32, body: &[u8], timeout: Duration) -> Result<Vec<u8>, ApiForgeError> {
    let total = 10 + CLIENT_ID.len() + body.len();
    let mut frame = Vec::with_capacity(4 + total);
    push_i32s(&mut frame, &[total as i32]);
    frame.extend_from_slice(&api_key.to_be_bytes()); frame.extend_from_slice(&0i16.to_be_bytes());
    push_i32s(&mut frame, &[corr_id]);
    frame.extend_from_slice(&(CLIENT_ID.len() as i16).to_be_bytes()); frame.extend_from_slice(CLIENT_ID);
    frame.extend_from_slice(body);
    io_to(timeout, stream.write_all(&frame), "Kafka write").await?;
    let mut lb = [0u8; 4]; io_to(timeout, stream.read_exact(&mut lb), "Kafka size").await?;
    let resp_len = usize::try_from(i32::from_be_bytes(lb)).unwrap_or(0);
    if !(4..=MAX_FRAME_BYTES).contains(&resp_len) { return Err(ApiForgeError::Stream(format!("invalid Kafka frame size: {resp_len}"))); }
    let mut resp = vec![0u8; resp_len]; io_to(timeout, stream.read_exact(&mut resp), "Kafka body").await?;
    let mut p = 0usize;
    if read_i32(&resp, &mut p)? != corr_id { return Err(ApiForgeError::Stream("Kafka correlation ID mismatch".into())); }
    Ok(resp)
}

fn parse_message_set(raw: &[u8], max_msgs: usize) -> Vec<KafkaMessageItem> {
    let (mut p, mut items) = (0usize, Vec::new());
    while items.len() < max_msgs && p.saturating_add(12) <= raw.len() {
        let Ok(offset) = read_i64(raw, &mut p) else { break };
        let Ok(msg_size) = read_i32(raw, &mut p) else { break };
        if msg_size < 14 { break; }
        let Ok(msg) = take(raw, &mut p, msg_size as usize, "message") else { break };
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
        summary, base_offset: None, brokers: json!([]), topics: json!([]), messages: Vec::new(), error,
    }
}

async fn run_metadata(stream: &mut DbStream, topic: &str, timeout: Duration, started: Instant) -> Result<KafkaActionResponse, ApiForgeError> {
    let mut body = Vec::new();
    if topic.is_empty() { push_i32s(&mut body, &[0]); } else { push_i32s(&mut body, &[1]); push_str(&mut body, topic); }
    let buf = send_rpc(stream, 3, 1, &body, timeout).await?;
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
    let buf = send_rpc(stream, 0, 2, &body, timeout).await?;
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
        let lbuf = send_rpc(stream, 2, 3, &lb, timeout).await?;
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
    let fbuf = send_rpc(stream, 1, 4, &fb, timeout).await?;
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

/// Executes a Kafka binary wire protocol v0 action (`metadata`, `produce`, or `consume`).
pub async fn execute_kafka_action(req: KafkaActionRequest) -> Result<KafkaActionResponse, ApiForgeError> {
    let host = req.host.trim();
    if host.is_empty() { return Err(ApiForgeError::InvalidInput("Kafka host is required".into())); }
    let action = req.action.trim().to_ascii_lowercase();
    if !matches!(action.as_str(), "metadata" | "produce" | "consume") {
        return Err(ApiForgeError::InvalidInput(format!("unsupported Kafka action: {action}")));
    }
    let topic = req.topic.trim();
    if action != "metadata" && topic.is_empty() {
        return Err(ApiForgeError::InvalidInput("Kafka topic is required for produce/consume".into()));
    }
    let port = if req.port == 0 { 9092 } else { req.port };
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
    let started = Instant::now();
    let tcp = io_to(timeout, TcpStream::connect((host, port)), "Kafka connect").await?;
    let mut stream = if req.use_tls { upgrade_to_tls(tcp, host, req.verify_tls, timeout).await? } else { DbStream::Plain(tcp) };
    match action.as_str() {
        "metadata" => run_metadata(&mut stream, topic, timeout, started).await,
        "produce" => run_produce(&mut stream, &req, topic, timeout, started).await,
        _ => run_consume(&mut stream, &req, topic, timeout, started).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn frame_resp(corr_id: i32, payload: &[u8]) -> Vec<u8> {
        let mut out = ((4 + payload.len()) as i32).to_be_bytes().to_vec();
        out.extend_from_slice(&corr_id.to_be_bytes()); out.extend_from_slice(payload); out
    }
    async fn read_req(s: &mut TcpStream) -> (i16, i32) {
        let mut sz = [0u8; 4]; s.read_exact(&mut sz).await.expect("sz");
        let mut b = vec![0u8; i32::from_be_bytes(sz) as usize]; s.read_exact(&mut b).await.expect("body");
        (i16::from_be_bytes([b[0], b[1]]), i32::from_be_bytes([b[4], b[5], b[6], b[7]]))
    }

    #[tokio::test]
    async fn produces_and_consumes_over_loopback() {
        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s1, _) = srv.accept().await.expect("acc1");
            let (k1, c1) = read_req(&mut s1).await; assert_eq!(k1, 0);
            let mut p = Vec::new(); push_i32s(&mut p, &[1]); push_str(&mut p, "orders");
            push_i32s(&mut p, &[1, 0]); p.extend_from_slice(&0i16.to_be_bytes()); p.extend_from_slice(&42i64.to_be_bytes());
            s1.write_all(&frame_resp(c1, &p)).await.expect("w1");

            let (mut s2, _) = srv.accept().await.expect("acc2");
            let (k2, c2) = read_req(&mut s2).await; assert_eq!(k2, 2);
            let mut lo = Vec::new(); push_i32s(&mut lo, &[1]); push_str(&mut lo, "orders");
            push_i32s(&mut lo, &[1, 0]); lo.extend_from_slice(&0i16.to_be_bytes());
            push_i32s(&mut lo, &[1]); lo.extend_from_slice(&10i64.to_be_bytes());
            s2.write_all(&frame_resp(c2, &lo)).await.expect("w2");

            let (k3, c3) = read_req(&mut s2).await; assert_eq!(k3, 1);
            let mut m0 = vec![0u8; 6]; push_bytes(&mut m0, Some(b"k1")); push_bytes(&mut m0, Some(b"hello"));
            let mut m1 = vec![0u8; 14]; m1[4] = 1; push_bytes(&mut m1, Some(b"k2")); push_bytes(&mut m1, Some(b"world"));
            let mut rset = Vec::new();
            for (off, m) in [(10i64, m0), (11i64, m1)] {
                rset.extend_from_slice(&off.to_be_bytes()); push_i32s(&mut rset, &[m.len() as i32]); rset.extend_from_slice(&m);
            }
            let mut f = Vec::new(); push_i32s(&mut f, &[1]); push_str(&mut f, "orders");
            push_i32s(&mut f, &[1, 0]); f.extend_from_slice(&0i16.to_be_bytes());
            f.extend_from_slice(&12i64.to_be_bytes()); push_bytes(&mut f, Some(&rset));
            s2.write_all(&frame_resp(c3, &f)).await.expect("w3");
        });

        let base = KafkaActionRequest {
            host: "127.0.0.1".into(), port, action: "produce".into(), topic: "orders".into(),
            partition: 0, key: "k1".into(), payload: "hello".into(), offset: -2,
            max_messages: 10, use_tls: false, verify_tls: true, timeout_ms: 3000,
        };
        let pr = execute_kafka_action(base.clone()).await.expect("produce");
        assert!(pr.ok && pr.base_offset == Some(42));
        let mut cr_req = base; cr_req.action = "consume".into();
        let cr = execute_kafka_action(cr_req).await.expect("consume");
        assert!(cr.ok && cr.messages.len() == 2 && cr.messages[0].value == "hello" && cr.messages[1].value == "world");
    }
}
