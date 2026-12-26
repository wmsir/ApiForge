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
    #[serde(default)] pub group_id: String,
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

async fn run_offset_fetch(
    stream: &mut DbStream, req: &KafkaActionRequest, topic: &str, timeout: Duration, started: Instant,
) -> Result<KafkaActionResponse, ApiForgeError> {
    let gid = req.group_id.trim();
    if gid.is_empty() || topic.is_empty() {
        return Err(ApiForgeError::InvalidInput("groupId and topic are required for offset_fetch".into()));
    }
    let mut body = Vec::new();
    push_str(&mut body, gid);
    push_i32s(&mut body, &[1]); push_str(&mut body, topic); push_i32s(&mut body, &[1, req.partition]);
    let buf = send_rpc_v(stream, 9, 1, 6, &body, timeout).await?;
    let (mut p, mut committed, mut meta, mut ec) = (4usize, -1i64, String::new(), 0i16);
    if read_i32(&buf, &mut p)? > 0 {
        let _t = read_str(&buf, &mut p)?;
        if read_i32(&buf, &mut p)? > 0 {
            let _part = read_i32(&buf, &mut p)?;
            committed = read_i64(&buf, &mut p)?;
            meta = read_str(&buf, &mut p)?;
            ec = read_i16(&buf, &mut p)?;
        }
    }
    if ec != 0 {
        return Ok(make_resp(false, "offset_fetch", started, format!("OffsetFetch failed (code {ec})"), Some(format!("Kafka OffsetFetch error code {ec}"))));
    }
    let mut out = make_resp(true, "offset_fetch", started, format!("Group {gid} @ {topic}[{}] offset {committed}", req.partition), None);
    out.base_offset = Some(committed);
    out.groups = json!([{ "groupId": gid, "topic": topic, "partition": req.partition, "offset": committed, "metadata": meta }]);
    Ok(out)
}

async fn run_offset_commit(
    stream: &mut DbStream, req: &KafkaActionRequest, topic: &str, timeout: Duration, started: Instant,
) -> Result<KafkaActionResponse, ApiForgeError> {
    let gid = req.group_id.trim();
    if gid.is_empty() || topic.is_empty() {
        return Err(ApiForgeError::InvalidInput("groupId and topic are required for offset_commit".into()));
    }
    let mut body = Vec::new();
    push_str(&mut body, gid);
    push_i32s(&mut body, &[1]); push_str(&mut body, topic); push_i32s(&mut body, &[1, req.partition]);
    body.extend_from_slice(&req.offset.to_be_bytes());
    push_str(&mut body, &req.payload);
    let buf = send_rpc_v(stream, 8, 0, 7, &body, timeout).await?;
    let (mut p, mut ec) = (4usize, 0i16);
    if read_i32(&buf, &mut p)? > 0 {
        let _t = read_str(&buf, &mut p)?;
        if read_i32(&buf, &mut p)? > 0 {
            let _part = read_i32(&buf, &mut p)?;
            ec = read_i16(&buf, &mut p)?;
        }
    }
    if ec != 0 {
        return Ok(make_resp(false, "offset_commit", started, format!("OffsetCommit failed (code {ec})"), Some(format!("Kafka OffsetCommit error code {ec}"))));
    }
    let mut out = make_resp(true, "offset_commit", started, format!("Committed group {gid} @ {topic}[{}] = {}", req.partition, req.offset), None);
    out.base_offset = Some(req.offset);
    out.groups = json!([{ "groupId": gid, "topic": topic, "partition": req.partition, "committedOffset": req.offset }]);
    Ok(out)
}

/// Fetches a schema subject version from a Confluent-compatible Kafka Schema Registry.
pub async fn fetch_kafka_schema_registry(base_url: &str, subject: &str, version: &str) -> Result<Value, ApiForgeError> {
    let base = base_url.trim().trim_end_matches('/');
    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err(ApiForgeError::InvalidUrl("Schema Registry base URL must use http:// or https://".into()));
    }
    let subj = subject.trim();
    if subj.is_empty() {
        return Err(ApiForgeError::InvalidInput("Schema Registry subject is required".into()));
    }
    let ver = if version.trim().is_empty() { "latest" } else { version.trim() };
    let mut url = url::Url::parse(base).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid Schema Registry URL: {e}")))?;
    url.path_segments_mut()
        .map_err(|_| ApiForgeError::InvalidUrl("Schema Registry URL cannot be a base".into()))?
        .extend(["subjects", subj, "versions", ver]);
    let resp = crate::net::http_client::shared_client(false)?
        .get(url)
        .header("Accept", "application/vnd.schemaregistry.v1+json, application/json")
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| ApiForgeError::Stream(format!("Schema Registry request failed: {e}")))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| ApiForgeError::Stream(format!("Schema Registry read failed: {e}")))?;
    if !status.is_success() {
        return Err(ApiForgeError::Stream(format!("Schema Registry HTTP {}: {}", status.as_u16(), text.trim())));
    }
    serde_json::from_str(&text).map_err(|e| ApiForgeError::Stream(format!("invalid Schema Registry JSON: {e}")))
}

/// Executes a Kafka binary wire protocol action (`metadata`, `produce`, `consume`, `groups`, `offset_fetch`, `offset_commit`) with optional TLS + SASL.
pub async fn execute_kafka_action(req: KafkaActionRequest) -> Result<KafkaActionResponse, ApiForgeError> {
    let host = req.host.trim();
    if host.is_empty() { return Err(ApiForgeError::InvalidInput("Kafka host is required".into())); }
    let action = req.action.trim().to_ascii_lowercase();
    if !matches!(action.as_str(), "metadata" | "produce" | "consume" | "groups" | "offset_fetch" | "offset_commit") {
        return Err(ApiForgeError::InvalidInput(format!("unsupported Kafka action: {action}")));
    }
    let topic = req.topic.trim();
    if matches!(action.as_str(), "produce" | "consume" | "offset_fetch" | "offset_commit") && topic.is_empty() {
        return Err(ApiForgeError::InvalidInput("Kafka topic is required for this action".into()));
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
        "offset_fetch" => run_offset_fetch(&mut stream, &req, topic, timeout, started).await,
        "offset_commit" => run_offset_commit(&mut stream, &req, topic, timeout, started).await,
        "produce" => run_produce(&mut stream, &req, topic, timeout, started).await,
        _ => run_consume(&mut stream, &req, topic, timeout, started).await,
    }
}

#[cfg(test)]
#[path = "kafka_wire_tests.rs"]
mod tests;
