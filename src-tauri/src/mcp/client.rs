use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use reqwest::header::CONTENT_TYPE;
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::mcp::client_rpc::{
    build_headers, extract_rpc_result, next_rpc_id, parse_prompts, parse_resources, parse_tools,
    send_rpc, McpClientSession,
};
use crate::mcp::security::truncate_utf8_bytes;
use crate::mcp::tools_schema::MCP_PROTOCOL_VERSION;
use crate::models::KeyValueItem;
use crate::models_mcp::{
    McpClientCallResult, McpClientConnectRequest, McpClientLogEntry, McpClientSessionInfo,
};
use crate::net::http_client::shared_client_with_tls;
use crate::net::redact::now_ms;
use crate::workspace::env::interpolate_text;

const MAX_CLIENT_SESSIONS: usize = 16;
const MAX_RESULT_RAW_BYTES: usize = 512 * 1024;

#[derive(Default)]
pub struct McpClientManager {
    sessions: Mutex<HashMap<String, McpClientSession>>,
}

impl McpClientManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn connect<F>(
        &self,
        req: McpClientConnectRequest,
        on_log: F,
    ) -> Result<McpClientSessionInfo, ApiForgeError>
    where
        F: Fn(McpClientLogEntry) + Send + Sync,
    {
        let resolved_url = interpolate_text(req.url.trim(), &req.env_variables);
        let parsed = url::Url::parse(&resolved_url)
            .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid MCP endpoint URL: {e}")))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(ApiForgeError::InvalidUrl("MCP endpoint must use http:// or https://".into()));
        }

        let resolved_headers: Vec<KeyValueItem> = req
            .headers
            .iter()
            .filter(|h| h.enabled && !h.key.trim().is_empty())
            .map(|h| KeyValueItem {
                key: h.key.trim().to_string(),
                value: interpolate_text(&h.value, &req.env_variables),
                enabled: true,
            })
            .collect();

        let mut session = McpClientSession {
            url: resolved_url.clone(),
            remote_session_id: None,
            protocol_version: MCP_PROTOCOL_VERSION.to_string(),
            headers: resolved_headers,
            env_variables: req.env_variables,
            timeout_ms: req.timeout_ms.clamp(1_000, 60_000),
            verify_tls: req.verify_tls,
            next_rpc_id: 1,
            created_at_ms: now_ms(),
        };

        let init_params = json!({
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": { "name": "ApiForge", "version": env!("CARGO_PKG_VERSION") }
        });
        let init_id = next_rpc_id(&mut session);
        let (init_val, _, _) = send_rpc(&mut session, "initialize", Some(init_params), Some(init_id), &on_log).await?;
        let init_res = extract_rpc_result(&init_val, &session)?;
        let server_info = init_res.get("serverInfo").cloned().unwrap_or_else(|| json!({}));
        let server_name = server_info.get("name").and_then(Value::as_str).unwrap_or("MCP Server").to_string();
        let server_version = server_info.get("version").and_then(Value::as_str).unwrap_or("").to_string();
        let protocol_version = init_res
            .get("protocolVersion")
            .and_then(Value::as_str)
            .unwrap_or(MCP_PROTOCOL_VERSION)
            .to_string();
        session.protocol_version = protocol_version.clone();
        let capabilities = init_res.get("capabilities").cloned().unwrap_or_else(|| json!({}));

        let _ = send_rpc(&mut session, "notifications/initialized", None, None, &on_log).await;

        let t_id = next_rpc_id(&mut session);
        let tools = match send_rpc(&mut session, "tools/list", Some(json!({})), Some(t_id), &on_log).await {
            Ok((v, _, _)) => parse_tools(extract_rpc_result(&v, &session).ok()),
            Err(_) => Vec::new(),
        };
        let r_id = next_rpc_id(&mut session);
        let resources = match send_rpc(&mut session, "resources/list", Some(json!({})), Some(r_id), &on_log).await {
            Ok((v, _, _)) => parse_resources(extract_rpc_result(&v, &session).ok()),
            Err(_) => Vec::new(),
        };
        let p_id = next_rpc_id(&mut session);
        let prompts = match send_rpc(&mut session, "prompts/list", Some(json!({})), Some(p_id), &on_log).await {
            Ok((v, _, _)) => parse_prompts(extract_rpc_result(&v, &session).ok()),
            Err(_) => Vec::new(),
        };

        let session_id = uuid::Uuid::new_v4().to_string();
        if let Ok(mut map) = self.sessions.lock() {
            while map.len() >= MAX_CLIENT_SESSIONS {
                if let Some(oldest) = map
                    .iter()
                    .min_by_key(|(_, s)| s.created_at_ms)
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest);
                } else {
                    break;
                }
            }
            map.insert(session_id.clone(), session);
        }

        Ok(McpClientSessionInfo {
            session_id,
            url: resolved_url,
            server_name,
            server_version,
            protocol_version,
            capabilities,
            tools,
            resources,
            prompts,
        })
    }

    pub fn disconnect(&self, session_id: &str) -> bool {
        let removed = self.sessions.lock().ok().and_then(|mut m| m.remove(session_id));
        if let Some(sess) = removed {
            if let Some(remote_sid) = sess.remote_session_id.clone() {
                if let Ok(handle) = tokio::runtime::Handle::try_current() {
                    handle.spawn(async move {
                        if let Ok(client) = shared_client_with_tls(true, sess.verify_tls) {
                            let mut hdrs = build_headers(&sess, Some(&remote_sid));
                            hdrs.remove(CONTENT_TYPE);
                            let _ = client
                                .delete(&sess.url)
                                .headers(hdrs)
                                .timeout(Duration::from_secs(3))
                                .send()
                                .await;
                        }
                    });
                }
            }
            return true;
        }
        false
    }

    pub fn disconnect_all(&self) {
        if let Ok(mut map) = self.sessions.lock() {
            map.clear();
        }
    }

    pub async fn call_tool<F>(
        &self,
        session_id: &str,
        name: &str,
        args: Value,
        on_log: F,
    ) -> Result<McpClientCallResult, ApiForgeError>
    where
        F: Fn(McpClientLogEntry) + Send + Sync,
    {
        self.invoke_session(session_id, "tools/call", json!({ "name": name, "arguments": args }), &on_log)
            .await
    }

    pub async fn read_resource<F>(
        &self,
        session_id: &str,
        uri: &str,
        on_log: F,
    ) -> Result<McpClientCallResult, ApiForgeError>
    where
        F: Fn(McpClientLogEntry) + Send + Sync,
    {
        self.invoke_session(session_id, "resources/read", json!({ "uri": uri }), &on_log)
            .await
    }

    pub async fn get_prompt<F>(
        &self,
        session_id: &str,
        name: &str,
        args: Value,
        on_log: F,
    ) -> Result<McpClientCallResult, ApiForgeError>
    where
        F: Fn(McpClientLogEntry) + Send + Sync,
    {
        self.invoke_session(session_id, "prompts/get", json!({ "name": name, "arguments": args }), &on_log)
            .await
    }

    async fn invoke_session<F>(
        &self,
        session_id: &str,
        method: &str,
        params: Value,
        on_log: &F,
    ) -> Result<McpClientCallResult, ApiForgeError>
    where
        F: Fn(McpClientLogEntry) + Send + Sync,
    {
        let (mut sess, rpc_id) = self
            .sessions
            .lock()
            .ok()
            .and_then(|mut m| {
                let s = m.get_mut(session_id)?;
                let id = next_rpc_id(s);
                Some((s.clone(), id))
            })
            .ok_or_else(|| ApiForgeError::InvalidInput(format!("MCP session not found: {session_id}")))?;

        let (val, duration_ms, body_cut) =
            send_rpc(&mut sess, method, Some(params), Some(rpc_id), on_log).await?;
        if let Ok(mut m) = self.sessions.lock() {
            if let Some(existing) = m.get_mut(session_id) {
                existing.remote_session_id = sess.remote_session_id;
            }
        }
        let raw_pretty = serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string());
        let (raw_json, raw_cut) = truncate_utf8_bytes(&raw_pretty, MAX_RESULT_RAW_BYTES);
        if let Some(err) = val.get("error") {
            let msg = err.get("message").and_then(Value::as_str).unwrap_or("MCP JSON-RPC error").to_string();
            return Ok(McpClientCallResult {
                ok: false,
                duration_ms,
                content: err.clone(),
                raw_json,
                error: Some(msg),
                truncated: body_cut || raw_cut,
            });
        }
        let result = val.get("result").cloned().unwrap_or(Value::Null);
        let is_err = result.get("isError").and_then(Value::as_bool).unwrap_or(false);
        let error = is_err.then(|| {
            result
                .get("content")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(|c| c.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("MCP tool returned error")
                .to_string()
        });
        Ok(McpClientCallResult {
            ok: !is_err,
            duration_ms,
            content: result,
            raw_json,
            error,
            truncated: body_cut || raw_cut,
        })
    }
}
