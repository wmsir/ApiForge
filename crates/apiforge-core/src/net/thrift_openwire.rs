use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_tls::{upgrade_to_tls, DbStream};

const THRIFT_VERSION_MASK: u32 = 0xFFFF_0000;
const THRIFT_VERSION_1: u32 = 0x8001_0000;
const THRIFT_TYPE_CALL: u32 = 1;
const THRIFT_TYPE_REPLY: u32 = 2;
const THRIFT_TYPE_EXCEPTION: u32 = 3;
const OPENWIRE_MAGIC: &[u8; 8] = b"ActiveMQ";
const OPENWIRE_VERSION: u32 = 12;
const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;

fn def_thrift_port() -> u16 { 9090 }
fn def_openwire_port() -> u16 { 61616 }
fn def_openwire_action() -> String { "probe".into() }
fn def_true() -> bool { true }
fn def_timeout_ms() -> u64 { 10_000 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThriftCallRequest {
    pub host: String,
    #[serde(default = "def_thrift_port")] pub port: u16,
    pub method_name: String,
    #[serde(default = "def_true")] pub framed: bool,
    #[serde(default)] pub use_tls: bool,
    #[serde(default = "def_true")] pub verify_tls: bool,
    #[serde(default)] pub args_json: String,
    #[serde(default = "def_timeout_ms")] pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThriftCallResponse {
    pub ok: bool,
    pub duration_ms: u64,
    pub method_name: String,
    pub reply_type: String,
    pub payload: Value,
    pub raw_hex: String,
    pub summary: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWireActionRequest {
    pub host: String,
    #[serde(default = "def_openwire_port")] pub port: u16,
    #[serde(default)] pub username: String,
    #[serde(default)] pub password: String,
    #[serde(default = "def_openwire_action")] pub action: String,
    #[serde(default)] pub destination: String,
    #[serde(default)] pub payload: String,
    #[serde(default)] pub use_tls: bool,
    #[serde(default = "def_true")] pub verify_tls: bool,
    #[serde(default = "def_timeout_ms")] pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWireActionResponse {
    pub ok: bool,
    pub action: String,
    pub duration_ms: u64,
    pub broker_version: String,
    pub wire_format_version: u32,
    pub summary: String,
    pub error: Option<String>,
}

async fn connect_stream(host: &str, port: u16, use_tls: bool, verify_tls: bool, timeout: Duration) -> Result<DbStream, ApiForgeError> {
    let h = host.trim();
    if h.is_empty() { return Err(ApiForgeError::InvalidInput("host is required".into())); }
    let tcp = tokio::time::timeout(timeout, TcpStream::connect((h, port))).await
        .map_err(|_| ApiForgeError::Stream(format!("TCP connect to {h}:{port} timed out")))?
        .map_err(|e| ApiForgeError::Stream(format!("TCP connect to {h}:{port} failed: {e}")))?;
    if use_tls { upgrade_to_tls(tcp, h, verify_tls, timeout).await } else { Ok(DbStream::Plain(tcp)) }
}

fn encode_thrift_value(buf: &mut Vec<u8>, fid: i16, val: &Value) {
    match val {
        Value::Bool(b) => { buf.push(2); buf.extend_from_slice(&fid.to_be_bytes()); buf.push(u8::from(*b)); }
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                if let Ok(v32) = i32::try_from(i) {
                    buf.push(8); buf.extend_from_slice(&fid.to_be_bytes()); buf.extend_from_slice(&v32.to_be_bytes());
                } else {
                    buf.push(10); buf.extend_from_slice(&fid.to_be_bytes()); buf.extend_from_slice(&i.to_be_bytes());
                }
            } else if let Some(f) = n.as_f64() {
                buf.push(4); buf.extend_from_slice(&fid.to_be_bytes()); buf.extend_from_slice(&f.to_bits().to_be_bytes());
            }
        }
        Value::String(s) => {
            buf.push(11); buf.extend_from_slice(&fid.to_be_bytes());
            buf.extend_from_slice(&(s.len() as u32).to_be_bytes()); buf.extend_from_slice(s.as_bytes());
        }
        Value::Object(map) => { buf.push(12); buf.extend_from_slice(&fid.to_be_bytes()); encode_thrift_struct(buf, map); }
        Value::Array(items) => {
            buf.push(15); buf.extend_from_slice(&fid.to_be_bytes()); buf.push(11);
            buf.extend_from_slice(&(items.len() as u32).to_be_bytes());
            for item in items {
                let s = item.as_str().map(str::to_string).unwrap_or_else(|| item.to_string());
                buf.extend_from_slice(&(s.len() as u32).to_be_bytes()); buf.extend_from_slice(s.as_bytes());
            }
        }
        Value::Null => {}
    }
}

fn encode_thrift_struct(buf: &mut Vec<u8>, map: &Map<String, Value>) {
    for (idx, (k, v)) in map.iter().enumerate() {
        encode_thrift_value(buf, k.parse::<i16>().unwrap_or((idx + 1) as i16), v);
    }
    buf.push(0);
}

fn encode_thrift_call(method: &str, args: &Value, framed: bool) -> Vec<u8> {
    let mut msg = Vec::with_capacity(64 + method.len());
    msg.extend_from_slice(&(THRIFT_VERSION_1 | THRIFT_TYPE_CALL).to_be_bytes());
    msg.extend_from_slice(&(method.len() as u32).to_be_bytes());
    msg.extend_from_slice(method.as_bytes());
    msg.extend_from_slice(&1i32.to_be_bytes());
    match args { Value::Object(m) => encode_thrift_struct(&mut msg, m), _ => msg.push(0) }
    if framed {
        let mut out = Vec::with_capacity(4 + msg.len());
        out.extend_from_slice(&(msg.len() as u32).to_be_bytes());
        out.extend_from_slice(&msg);
        out
    } else {
        msg
    }
}

fn decode_thrift_val(d: &[u8], p: &mut usize, ft: u8, depth: u8) -> Option<Value> {
    if depth > 12 { return None; }
    match ft {
        2 => { let b = *d.get(*p)?; *p += 1; Some(Value::Bool(b != 0)) }
        3 => { let b = *d.get(*p)? as i8; *p += 1; Some(Value::from(b)) }
        4 => {
            let s = d.get(*p..*p + 8)?; *p += 8;
            Some(serde_json::Number::from_f64(f64::from_bits(u64::from_be_bytes(s.try_into().ok()?))).map(Value::Number).unwrap_or(Value::Null))
        }
        6 => { let s = d.get(*p..*p + 2)?; *p += 2; Some(Value::from(i16::from_be_bytes([s[0], s[1]]))) }
        8 => { let s = d.get(*p..*p + 4)?; *p += 4; Some(Value::from(i32::from_be_bytes(s.try_into().ok()?))) }
        10 => { let s = d.get(*p..*p + 8)?; *p += 8; Some(Value::from(i64::from_be_bytes(s.try_into().ok()?))) }
        11 => {
            let len = i32::from_be_bytes(d.get(*p..*p + 4)?.try_into().ok()?).max(0) as usize; *p += 4;
            let raw = d.get(*p..*p + len)?; *p += len;
            Some(Value::String(String::from_utf8_lossy(raw).into_owned()))
        }
        12 => decode_thrift_struct(d, p, depth + 1),
        13 => {
            let (kt, vt) = (*d.get(*p)?, *d.get(*p + 1)?); *p += 2;
            let cnt = i32::from_be_bytes(d.get(*p..*p + 4)?.try_into().ok()?).max(0) as usize; *p += 4;
            let mut m = Map::new();
            for _ in 0..cnt.min(512) {
                let (k, v) = (decode_thrift_val(d, p, kt, depth + 1)?, decode_thrift_val(d, p, vt, depth + 1)?);
                m.insert(k.as_str().map(str::to_string).unwrap_or_else(|| k.to_string()), v);
            }
            Some(Value::Object(m))
        }
        14 | 15 => {
            let et = *d.get(*p)?; *p += 1;
            let cnt = i32::from_be_bytes(d.get(*p..*p + 4)?.try_into().ok()?).max(0) as usize; *p += 4;
            let mut arr = Vec::with_capacity(cnt.min(512));
            for _ in 0..cnt.min(512) { arr.push(decode_thrift_val(d, p, et, depth + 1)?); }
            Some(Value::Array(arr))
        }
        _ => None,
    }
}

fn decode_thrift_struct(d: &[u8], p: &mut usize, depth: u8) -> Option<Value> {
    let mut map = Map::new();
    while *p < d.len() {
        let ft = d[*p]; *p += 1;
        if ft == 0 { return Some(Value::Object(map)); }
        let fid_b = d.get(*p..*p + 2)?; *p += 2;
        let fid = i16::from_be_bytes([fid_b[0], fid_b[1]]);
        map.insert(fid.to_string(), decode_thrift_val(d, p, ft, depth + 1)?);
    }
    Some(Value::Object(map))
}

fn hex_preview(bytes: &[u8]) -> String {
    bytes.iter().take(256).map(|b| format!("{b:02x}")).collect::<Vec<_>>().join("")
}

async fn write_timed(stream: &mut DbStream, data: &[u8], timeout: Duration, label: &str) -> Result<(), ApiForgeError> {
    tokio::time::timeout(timeout, stream.write_all(data)).await
        .map_err(|_| ApiForgeError::Stream(format!("{label} write timed out")))?
        .map_err(|e| ApiForgeError::Stream(format!("{label} write failed: {e}")))
}

async fn read_len_frame(stream: &mut DbStream, timeout: Duration, label: &str) -> Result<Vec<u8>, ApiForgeError> {
    let mut len_buf = [0u8; 4];
    tokio::time::timeout(timeout, stream.read_exact(&mut len_buf)).await
        .map_err(|_| ApiForgeError::Stream(format!("{label} header timed out")))?
        .map_err(|e| ApiForgeError::Stream(format!("{label} header read failed: {e}")))?;
    let frame_len = u32::from_be_bytes(len_buf) as usize;
    if frame_len == 0 || frame_len > MAX_FRAME_BYTES {
        return Err(ApiForgeError::Stream(format!("invalid {label} frame length: {frame_len}")));
    }
    let mut buf = vec![0u8; frame_len];
    tokio::time::timeout(timeout, stream.read_exact(&mut buf)).await
        .map_err(|_| ApiForgeError::Stream(format!("{label} body timed out")))?
        .map_err(|e| ApiForgeError::Stream(format!("{label} body read failed: {e}")))?;
    Ok(buf)
}

/// Executes an Apache Thrift Binary Protocol RPC call over TCP or TLS (framed or unframed).
pub async fn execute_thrift_call(req: ThriftCallRequest) -> Result<ThriftCallResponse, ApiForgeError> {
    let method = req.method_name.trim();
    if method.is_empty() { return Err(ApiForgeError::InvalidInput("Thrift methodName is required".into())); }
    let args_val: Value = if req.args_json.trim().is_empty() {
        Value::Object(Map::new())
    } else {
        serde_json::from_str(&req.args_json).map_err(|e| ApiForgeError::InvalidInput(format!("invalid argsJson: {e}")))?
    };
    let (timeout, started) = (Duration::from_millis(req.timeout_ms.clamp(500, 60_000)), Instant::now());
    let mut stream = connect_stream(&req.host, req.port, req.use_tls, req.verify_tls, timeout).await?;
    write_timed(&mut stream, &encode_thrift_call(method, &args_val, req.framed), timeout, "Thrift").await?;
    let raw = if req.framed {
        read_len_frame(&mut stream, timeout, "Thrift").await?
    } else {
        let mut buf = vec![0u8; 65_536];
        let n = tokio::time::timeout(timeout, stream.read(&mut buf)).await
            .map_err(|_| ApiForgeError::Stream("Thrift unframed read timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("Thrift unframed read failed: {e}")))?;
        buf.truncate(n);
        buf
    };
    let duration_ms = started.elapsed().as_millis() as u64;
    if raw.len() < 12 { return Err(ApiForgeError::Stream("Thrift reply truncated".into())); }
    let header = u32::from_be_bytes([raw[0], raw[1], raw[2], raw[3]]);
    if (header & THRIFT_VERSION_MASK) != THRIFT_VERSION_1 {
        return Err(ApiForgeError::Stream(format!("unexpected Thrift binary header: 0x{header:08x}")));
    }
    let msg_type = header & 0xFF;
    let reply_type = match msg_type { THRIFT_TYPE_REPLY => "REPLY", THRIFT_TYPE_EXCEPTION => "EXCEPTION", _ => "UNKNOWN" };
    let name_len = u32::from_be_bytes([raw[4], raw[5], raw[6], raw[7]]) as usize;
    let mut pos = 8 + name_len;
    let reply_method = raw.get(8..pos).map(|b| String::from_utf8_lossy(b).into_owned()).unwrap_or_else(|| method.into());
    pos = pos.saturating_add(4);
    let payload = decode_thrift_struct(&raw, &mut pos, 0).unwrap_or(Value::Null);
    let ok = msg_type == THRIFT_TYPE_REPLY;
    let error = if ok { None } else { Some(payload.get("1").and_then(Value::as_str).unwrap_or("Thrift remote exception").into()) };
    let summary = format!("{reply_type} {reply_method} ({} bytes, {duration_ms}ms)", raw.len());
    Ok(ThriftCallResponse {
        ok, duration_ms, method_name: reply_method, reply_type: reply_type.into(),
        payload, raw_hex: hex_preview(&raw), summary, error,
    })
}

fn build_openwire_wireformat_frame() -> Vec<u8> {
    let mut props = 2i32.to_be_bytes().to_vec();
    for (k, v) in [("TightEncodingEnabled", 0u8), ("CacheEnabled", 0u8)] {
        props.extend_from_slice(&(k.len() as u16).to_be_bytes());
        props.extend_from_slice(k.as_bytes());
        props.extend_from_slice(&[1, v]);
    }
    let mut body = vec![1u8];
    body.extend_from_slice(OPENWIRE_MAGIC);
    body.extend_from_slice(&OPENWIRE_VERSION.to_be_bytes());
    body.extend_from_slice(&(props.len() as u32).to_be_bytes());
    body.extend_from_slice(&props);
    let mut frame = (body.len() as u32).to_be_bytes().to_vec();
    frame.extend_from_slice(&body);
    frame
}

fn build_openwire_send_frames(username: &str, password: &str, destination: &str, payload: &str) -> Vec<u8> {
    let (mut out, mut conn, mut msg) = (Vec::new(), vec![3u8], vec![28u8]);
    for s in ["apiforge-client", username, password] {
        conn.extend_from_slice(&(s.len() as u16).to_be_bytes());
        conn.extend_from_slice(s.as_bytes());
    }
    out.extend_from_slice(&(conn.len() as u32).to_be_bytes());
    out.extend_from_slice(&conn);
    msg.extend_from_slice(&(destination.len() as u16).to_be_bytes());
    msg.extend_from_slice(destination.as_bytes());
    msg.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    msg.extend_from_slice(payload.as_bytes());
    out.extend_from_slice(&(msg.len() as u32).to_be_bytes());
    out.extend_from_slice(&msg);
    out
}

fn parse_openwire_wireformat(frame: &[u8]) -> Result<(u32, String), ApiForgeError> {
    if frame.len() < 13 || frame[0] != 1 || &frame[1..9] != OPENWIRE_MAGIC {
        return Err(ApiForgeError::Stream("invalid ActiveMQ OpenWire WIREFORMAT_INFO frame".into()));
    }
    let ver = u32::from_be_bytes([frame[9], frame[10], frame[11], frame[12]]);
    let text = String::from_utf8_lossy(&frame[13..]);
    let broker_ver = text.find("ProviderVersion")
        .and_then(|i| text[i + 15..].split(|c: char| c.is_control()).find(|s| !s.is_empty()))
        .map(str::to_string)
        .unwrap_or_else(|| format!("ActiveMQ OpenWire v{ver}"));
    Ok((ver, broker_ver))
}

/// Exchanges ActiveMQ OpenWire `WIREFORMAT_INFO` and optional `CONNECTION_INFO`/`TEXT_MESSAGE` over TCP/TLS.
pub async fn execute_openwire_action(req: OpenWireActionRequest) -> Result<OpenWireActionResponse, ApiForgeError> {
    let action = req.action.trim().to_ascii_lowercase();
    if !matches!(action.as_str(), "probe" | "send") {
        return Err(ApiForgeError::InvalidInput("OpenWire action must be 'probe' or 'send'".into()));
    }
    if action == "send" && req.destination.trim().is_empty() {
        return Err(ApiForgeError::InvalidInput("OpenWire destination is required for send".into()));
    }
    let (timeout, started) = (Duration::from_millis(req.timeout_ms.clamp(500, 60_000)), Instant::now());
    let mut stream = connect_stream(&req.host, req.port, req.use_tls, req.verify_tls, timeout).await?;
    write_timed(&mut stream, &build_openwire_wireformat_frame(), timeout, "OpenWire handshake").await?;
    let srv_frame = read_len_frame(&mut stream, timeout, "OpenWire").await?;
    let (wire_format_version, broker_version) = parse_openwire_wireformat(&srv_frame)?;
    if action == "send" {
        let send_buf = build_openwire_send_frames(&req.username, &req.password, req.destination.trim(), &req.payload);
        write_timed(&mut stream, &send_buf, timeout, "OpenWire send").await?;
    }
    let duration_ms = started.elapsed().as_millis() as u64;
    let summary = if action == "send" {
        format!("Sent OpenWire TEXT_MESSAGE ({} bytes) to {} via {broker_version}", req.payload.len(), req.destination.trim())
    } else {
        format!("Connected to {broker_version} (wire v{wire_format_version}) in {duration_ms}ms")
    };
    Ok(OpenWireActionResponse { ok: true, action, duration_ms, broker_version, wire_format_version, summary, error: None })
}

#[cfg(test)]
#[path = "thrift_openwire_tests.rs"]
mod tests;
