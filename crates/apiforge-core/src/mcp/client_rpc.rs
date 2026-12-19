use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, CONTENT_TYPE};
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::mcp::security::{scrub_all_env_secrets, truncate_utf8_bytes};
use crate::models::{EnvVariable, KeyValueItem};
use crate::models_mcp::{McpClientLogEntry, McpPromptInfo, McpResourceInfo, McpToolInfo};
use crate::net::http_client::{read_response_body_capped, shared_client_with_tls};
use crate::net::redact::{is_sensitive_header, now_ms, REDACTED_VALUE};

const MAX_CLIENT_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const MAX_CLIENT_LOG_BYTES: usize = 16 * 1024;

#[derive(Clone)]
pub(crate) struct McpClientSession {
    pub(crate) url: String,
    pub(crate) remote_session_id: Option<String>,
    pub(crate) protocol_version: String,
    pub(crate) headers: Vec<KeyValueItem>,
    pub(crate) env_variables: Vec<EnvVariable>,
    pub(crate) timeout_ms: u64,
    pub(crate) verify_tls: bool,
    pub(crate) next_rpc_id: u64,
    pub(crate) created_at_ms: u64,
}

pub(crate) fn next_rpc_id(sess: &mut McpClientSession) -> u64 {
    let id = sess.next_rpc_id;
    sess.next_rpc_id = sess.next_rpc_id.saturating_add(1);
    id
}

pub(crate) fn build_headers(sess: &McpClientSession, remote_sid: Option<&str>) -> HeaderMap {
    let mut map = HeaderMap::new();
    map.insert(ACCEPT, HeaderValue::from_static("application/json, text/event-stream"));
    map.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    if let Ok(v) = HeaderValue::from_str(&sess.protocol_version) {
        map.insert(HeaderName::from_static("mcp-protocol-version"), v);
    }
    if let Some(sid) = remote_sid {
        if let Ok(v) = HeaderValue::from_str(sid) {
            map.insert(HeaderName::from_static("mcp-session-id"), v);
        }
    }
    for h in &sess.headers {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(h.key.as_bytes()),
            HeaderValue::from_str(&h.value),
        ) {
            map.insert(name, val);
        }
    }
    map
}

pub(crate) fn redact_log_payload(raw: &str, sess: &McpClientSession) -> String {
    let mut out = scrub_all_env_secrets(raw, &sess.env_variables);
    for h in &sess.headers {
        if is_sensitive_header(&h.key) {
            let trimmed = h.value.trim();
            if !trimmed.is_empty() {
                out = out.replace(trimmed, REDACTED_VALUE);
                if let Some((_, secret_part)) = trimmed.split_once(' ') {
                    let tok = secret_part.trim();
                    if tok.len() >= 6 {
                        out = out.replace(tok, REDACTED_VALUE);
                    }
                }
            }
        }
    }
    let (clean, _) = truncate_utf8_bytes(&out, MAX_CLIENT_LOG_BYTES);
    clean
}

pub(crate) async fn send_rpc<F>(
    sess: &mut McpClientSession,
    method: &str,
    params: Option<Value>,
    rpc_id: Option<u64>,
    on_log: &F,
) -> Result<(Value, u64, bool), ApiForgeError>
where
    F: Fn(McpClientLogEntry) + Send + Sync,
{
    let is_notification = rpc_id.is_none();
    let mut body = json!({ "jsonrpc": "2.0", "method": method });
    if let Some(id) = rpc_id {
        body["id"] = json!(id);
    }
    if let Some(p) = params {
        body["params"] = p;
    }
    let out_str = serde_json::to_string(&body)?;
    on_log(McpClientLogEntry {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        direction: "out".into(),
        method: method.to_string(),
        duration_ms: None,
        payload: redact_log_payload(&out_str, sess),
    });

    let client = shared_client_with_tls(true, sess.verify_tls)?;
    let headers = build_headers(sess, sess.remote_session_id.as_deref());
    let started = Instant::now();
    let resp = client
        .post(&sess.url)
        .headers(headers)
        .timeout(Duration::from_millis(sess.timeout_ms))
        .body(out_str)
        .send()
        .await
        .map_err(|e| {
            let msg = redact_log_payload(&e.to_string(), sess);
            on_log(McpClientLogEntry {
                id: uuid::Uuid::new_v4().to_string(),
                timestamp_ms: now_ms(),
                direction: "err".into(),
                method: method.to_string(),
                duration_ms: Some(started.elapsed().as_millis() as u64),
                payload: msg.clone(),
            });
            ApiForgeError::Http(msg)
        })?;

    if let Some(sid) = resp.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()) {
        if !sid.trim().is_empty() {
            sess.remote_session_id = Some(sid.trim().to_string());
        }
    }
    let status = resp.status();
    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (bytes, truncated) = read_response_body_capped(resp, MAX_CLIENT_RESPONSE_BYTES)
        .await
        .map_err(|e| ApiForgeError::Http(redact_log_payload(&e.to_string(), sess)))?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let text = String::from_utf8_lossy(&bytes).into_owned();

    if !status.is_success() {
        let msg = redact_log_payload(&format!("HTTP {}: {}", status.as_u16(), text.trim()), sess);
        on_log(McpClientLogEntry {
            id: uuid::Uuid::new_v4().to_string(),
            timestamp_ms: now_ms(),
            direction: "err".into(),
            method: method.to_string(),
            duration_ms: Some(duration_ms),
            payload: msg.clone(),
        });
        return Err(ApiForgeError::Http(msg));
    }

    if is_notification || text.trim().is_empty() {
        on_log(McpClientLogEntry {
            id: uuid::Uuid::new_v4().to_string(),
            timestamp_ms: now_ms(),
            direction: "in".into(),
            method: method.to_string(),
            duration_ms: Some(duration_ms),
            payload: format!("HTTP {}", status.as_u16()),
        });
        return Ok((json!({}), duration_ms, truncated));
    }

    let parsed = if content_type.contains("text/event-stream") {
        parse_sse_json_rpc(&text, rpc_id)
            .map_err(|e| ApiForgeError::Http(redact_log_payload(&e.to_string(), sess)))?
    } else {
        serde_json::from_str::<Value>(&text).map_err(|e| {
            ApiForgeError::Http(redact_log_payload(&format!("invalid JSON-RPC response: {e}"), sess))
        })?
    };

    let dir = if parsed.get("error").is_some() { "err" } else { "in" };
    on_log(McpClientLogEntry {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        direction: dir.into(),
        method: method.to_string(),
        duration_ms: Some(duration_ms),
        payload: redact_log_payload(&parsed.to_string(), sess),
    });
    Ok((parsed, duration_ms, truncated))
}

pub(crate) fn parse_sse_json_rpc(raw: &str, expected_id: Option<u64>) -> Result<Value, ApiForgeError> {
    let mut last_valid: Option<Value> = None;
    let mut data_buf = Vec::new();
    for line in raw.lines().chain(std::iter::once("")) {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            if !data_buf.is_empty() {
                let joined = data_buf.join("\n");
                data_buf.clear();
                if let Ok(val) = serde_json::from_str::<Value>(&joined) {
                    if let Some(exp) = expected_id {
                        if val.get("id").and_then(Value::as_u64) == Some(exp) {
                            return Ok(val);
                        }
                    }
                    if val.get("result").is_some() || val.get("error").is_some() {
                        last_valid = Some(val);
                    }
                }
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("data:") {
            data_buf.push(rest.trim_start().to_string());
        }
    }
    last_valid.ok_or_else(|| ApiForgeError::Http("no JSON-RPC payload found in SSE stream".into()))
}

pub(crate) fn extract_rpc_result(val: &Value, sess: &McpClientSession) -> Result<Value, ApiForgeError> {
    if let Some(err) = val.get("error") {
        let msg = err.get("message").and_then(Value::as_str).unwrap_or("MCP RPC error");
        return Err(ApiForgeError::Server(redact_log_payload(msg, sess)));
    }
    Ok(val.get("result").cloned().unwrap_or(Value::Null))
}

pub(crate) fn parse_tools(res: Option<Value>) -> Vec<McpToolInfo> {
    res.and_then(|v| v.get("tools").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|t| {
            let name = t.get("name")?.as_str()?.to_string();
            Some(McpToolInfo {
                name,
                description: t.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
                input_schema: t.get("inputSchema").cloned().unwrap_or_else(|| json!({})),
            })
        })
        .collect()
}

pub(crate) fn parse_resources(res: Option<Value>) -> Vec<McpResourceInfo> {
    res.and_then(|v| v.get("resources").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|r| {
            let uri = r.get("uri")?.as_str()?.to_string();
            Some(McpResourceInfo {
                uri,
                name: r.get("name").and_then(Value::as_str).unwrap_or("").to_string(),
                description: r.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
                mime_type: r.get("mimeType").and_then(Value::as_str).unwrap_or("").to_string(),
            })
        })
        .collect()
}

pub(crate) fn parse_prompts(res: Option<Value>) -> Vec<McpPromptInfo> {
    res.and_then(|v| v.get("prompts").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|p| {
            let name = p.get("name")?.as_str()?.to_string();
            Some(McpPromptInfo {
                name,
                description: p.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
                arguments: p.get("arguments").and_then(Value::as_array).cloned().unwrap_or_default(),
            })
        })
        .collect()
}
