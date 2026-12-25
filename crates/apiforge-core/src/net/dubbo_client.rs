use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;

const DUBBO_MAGIC: [u8; 2] = [0xda, 0xbb];
const DUBBO_REQ_FASTJSON: u8 = 0xc6; // 0x80 (req) | 0x40 (2way) | 6 (FastJSON)
const DUBBO_STATUS_OK: u8 = 20;
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
static NEXT_REQ_ID: AtomicI64 = AtomicI64::new(1);

fn default_dubbo_port() -> u16 { 20_880 }
fn default_timeout_ms() -> u64 { 10_000 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DubboInvokeRequest {
    pub host: String,
    #[serde(default = "default_dubbo_port")]
    pub port: u16,
    pub service: String,
    #[serde(default)]
    pub version: String,
    pub method: String,
    #[serde(default)]
    pub param_types: String,
    #[serde(default)]
    pub args_json: String,
    #[serde(default)]
    pub attachments_json: String,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DubboInvokeResponse {
    pub ok: bool,
    pub status_code: u8,
    pub duration_ms: u64,
    pub result: Value,
    pub raw_text: String,
    #[serde(default)]
    pub error: Option<String>,
}

/// Builds a complete Apache Dubbo2 binary frame (16-byte header + newline-delimited FastJSON body).
pub fn encode_dubbo_request(req: &DubboInvokeRequest, req_id: i64) -> Result<Vec<u8>, ApiForgeError> {
    let service = req.service.trim();
    let method = req.method.trim();
    if service.is_empty() || method.is_empty() {
        return Err(ApiForgeError::InvalidInput("Dubbo service and method are required".into()));
    }
    let version = req.version.trim();
    let param_types = req.param_types.trim();

    let mut body = String::new();
    for field in ["2.0.2", service, version, method, param_types] {
        body.push_str(&serde_json::to_string(field)?);
        body.push('\n');
    }

    if !req.args_json.trim().is_empty() {
        let parsed: Value = serde_json::from_str(req.args_json.trim())
            .map_err(|e| ApiForgeError::InvalidInput(format!("invalid Dubbo argsJson: {e}")))?;
        let Some(items) = parsed.as_array() else {
            return Err(ApiForgeError::InvalidInput("Dubbo argsJson must be a JSON array".into()));
        };
        for item in items {
            body.push_str(&serde_json::to_string(item)?);
            body.push('\n');
        }
    }

    let mut attachments = Map::new();
    if !req.attachments_json.trim().is_empty() {
        let parsed: Value = serde_json::from_str(req.attachments_json.trim())
            .map_err(|e| ApiForgeError::InvalidInput(format!("invalid Dubbo attachmentsJson: {e}")))?;
        let Some(obj) = parsed.as_object() else {
            return Err(ApiForgeError::InvalidInput("Dubbo attachmentsJson must be a JSON object".into()));
        };
        for (k, v) in obj {
            attachments.insert(k.clone(), v.clone());
        }
    }
    attachments.entry("path".to_string()).or_insert_with(|| Value::String(service.to_string()));
    attachments.entry("interface".to_string()).or_insert_with(|| Value::String(service.to_string()));
    attachments.entry("version".to_string()).or_insert_with(|| Value::String(version.to_string()));
    body.push_str(&serde_json::to_string(&Value::Object(attachments))?);
    body.push('\n');

    let body_bytes = body.as_bytes();
    if body_bytes.len() > MAX_BODY_BYTES {
        return Err(ApiForgeError::InvalidInput("Dubbo request body exceeds 4 MiB limit".into()));
    }

    let mut frame = Vec::with_capacity(16 + body_bytes.len());
    frame.extend_from_slice(&DUBBO_MAGIC);
    frame.push(DUBBO_REQ_FASTJSON);
    frame.push(0x00);
    frame.extend_from_slice(&req_id.to_be_bytes());
    frame.extend_from_slice(&(body_bytes.len() as u32).to_be_bytes());
    frame.extend_from_slice(body_bytes);
    Ok(frame)
}

fn parse_json_or_text(line: &str) -> Value {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(trimmed).unwrap_or_else(|_| Value::String(trimmed.to_string()))
    }
}

/// Parses a Dubbo2 FastJSON response body into `(ok, result, error)`.
pub fn parse_dubbo_response(status_code: u8, raw_text: &str) -> (bool, Value, Option<String>) {
    if status_code != DUBBO_STATUS_OK {
        let msg = match parse_json_or_text(raw_text) {
            Value::String(s) if !s.is_empty() => s,
            Value::Null => format!("Dubbo status error {status_code}"),
            other => other.to_string(),
        };
        return (false, json!({ "statusCode": status_code, "message": msg }), Some(msg));
    }

    let lines: Vec<&str> = raw_text.lines().collect();
    let code = lines.first().and_then(|s| s.trim().parse::<i32>().ok());
    let line1 = lines.get(1).copied().unwrap_or("");
    let line2 = lines.get(2).copied().unwrap_or("");

    match code {
        Some(1) => (true, parse_json_or_text(line1), None),
        Some(2) => (true, Value::Null, None),
        Some(0) => {
            let exc = parse_json_or_text(line1);
            let msg = exc.as_str().map_or_else(|| exc.to_string(), str::to_string);
            (false, json!({ "exception": exc }), Some(msg))
        }
        Some(3) => {
            let exc = parse_json_or_text(line1);
            let att = parse_json_or_text(line2);
            let msg = exc.as_str().map_or_else(|| exc.to_string(), str::to_string);
            (false, json!({ "exception": exc, "attachments": att }), Some(msg))
        }
        Some(4) => {
            let val = parse_json_or_text(line1);
            let att = parse_json_or_text(line2);
            let res = if att.is_null() { val } else { json!({ "value": val, "attachments": att }) };
            (true, res, None)
        }
        Some(5) => {
            let att = parse_json_or_text(line1);
            let res = if att.is_null() { Value::Null } else { json!({ "value": null, "attachments": att }) };
            (true, res, None)
        }
        _ => (true, parse_json_or_text(raw_text), None),
    }
}

/// Invokes an Apache Dubbo2 RPC service using the binary protocol with FastJSON serialization.
pub async fn execute_dubbo_invoke(req: DubboInvokeRequest) -> Result<DubboInvokeResponse, ApiForgeError> {
    let host = req.host.trim();
    if host.is_empty() {
        return Err(ApiForgeError::InvalidInput("Dubbo host is required".into()));
    }
    let port = if req.port == 0 { default_dubbo_port() } else { req.port };
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
    let started = Instant::now();
    let req_id = NEXT_REQ_ID.fetch_add(1, Ordering::Relaxed);
    let frame = encode_dubbo_request(&req, req_id)?;

    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host, port)))
        .await
        .map_err(|_| ApiForgeError::Stream("Dubbo TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Dubbo TCP connect failed: {e}")))?;

    tokio::time::timeout(timeout, stream.write_all(&frame))
        .await
        .map_err(|_| ApiForgeError::Stream("Dubbo write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Dubbo write failed: {e}")))?;

    let mut hdr = [0u8; 16];
    tokio::time::timeout(timeout, stream.read_exact(&mut hdr))
        .await
        .map_err(|_| ApiForgeError::Stream("Dubbo response header timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Dubbo response header read failed: {e}")))?;

    if hdr[0..2] != DUBBO_MAGIC {
        return Err(ApiForgeError::Stream(format!(
            "invalid Dubbo response magic: 0x{:02x}{:02x}",
            hdr[0], hdr[1]
        )));
    }
    let status_code = hdr[3];
    let body_len = u32::from_be_bytes([hdr[12], hdr[13], hdr[14], hdr[15]]) as usize;
    if body_len > MAX_BODY_BYTES {
        return Err(ApiForgeError::Stream(format!("Dubbo response too large: {body_len} bytes")));
    }

    let mut body = vec![0u8; body_len];
    if body_len > 0 {
        tokio::time::timeout(timeout, stream.read_exact(&mut body))
            .await
            .map_err(|_| ApiForgeError::Stream("Dubbo response body timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("Dubbo response body read failed: {e}")))?;
    }

    let raw_text = String::from_utf8_lossy(&body).into_owned();
    let (ok, result, error) = parse_dubbo_response(status_code, &raw_text);
    Ok(DubboInvokeResponse {
        ok,
        status_code,
        duration_ms: started.elapsed().as_millis() as u64,
        result,
        raw_text,
        error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn parses_dubbo_fastjson_response_codes() {
        let (ok1, v1, e1) = parse_dubbo_response(20, "1\n{\"id\":7}\n");
        assert!(ok1 && v1 == json!({"id": 7}) && e1.is_none());

        let (ok2, v2, e2) = parse_dubbo_response(20, "2\n");
        assert!(ok2 && v2.is_null() && e2.is_none());

        let (ok0, _, e0) = parse_dubbo_response(20, "0\n\"NullPointerException\"\n");
        assert!(!ok0 && e0.as_deref() == Some("NullPointerException"));

        let (ok4, v4, _) = parse_dubbo_response(20, "4\n\"pong\"\n{\"traceId\":\"abc\"}\n");
        assert!(ok4 && v4["value"] == json!("pong") && v4["attachments"]["traceId"] == json!("abc"));

        let (ok_err, _, err_msg) = parse_dubbo_response(70, "\"Service not found\"");
        assert!(!ok_err && err_msg.as_deref() == Some("Service not found"));
    }

    #[tokio::test]
    async fn invokes_dubbo_service_over_loopback() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("accept");
            let mut hdr = [0u8; 16];
            s.read_exact(&mut hdr).await.expect("hdr");
            assert_eq!(&hdr[..3], &[0xda, 0xbb, 0xc6]);
            let len = u32::from_be_bytes([hdr[12], hdr[13], hdr[14], hdr[15]]) as usize;
            let mut body = vec![0u8; len];
            s.read_exact(&mut body).await.expect("body");
            let text = String::from_utf8_lossy(&body);
            let lines: Vec<&str> = text.lines().collect();
            assert_eq!(lines[0], "\"2.0.2\"");
            assert_eq!(lines[1], "\"com.demo.UserService\"");
            assert_eq!(lines[3], "\"getUser\"");
            assert_eq!(lines[5], "42");
            let att: Value = serde_json::from_str(lines[6]).expect("att");
            assert_eq!(att["interface"], json!("com.demo.UserService"));

            let reply = b"1\n{\"name\":\"Alice\",\"active\":true}\n";
            let mut resp_hdr = [0u8; 16];
            resp_hdr[..2].copy_from_slice(&DUBBO_MAGIC);
            resp_hdr[2] = 0x06;
            resp_hdr[3] = DUBBO_STATUS_OK;
            resp_hdr[4..12].copy_from_slice(&hdr[4..12]);
            resp_hdr[12..16].copy_from_slice(&(reply.len() as u32).to_be_bytes());
            s.write_all(&resp_hdr).await.expect("rhdr");
            s.write_all(reply).await.expect("rbody");
        });

        let req = DubboInvokeRequest {
            host: "127.0.0.1".into(),
            port,
            service: "com.demo.UserService".into(),
            version: "1.0.0".into(),
            method: "getUser".into(),
            param_types: "Ljava/lang/Long;".into(),
            args_json: "[42]".into(),
            attachments_json: r#"{"group":"prod"}"#.into(),
            timeout_ms: 3000,
        };
        let resp = execute_dubbo_invoke(req).await.expect("dubbo");
        assert!(resp.ok && resp.status_code == 20);
        assert_eq!(resp.result, json!({"name": "Alice", "active": true}));
    }
}
