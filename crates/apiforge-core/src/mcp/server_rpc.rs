use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};
use tokio::net::TcpStream;

use crate::mcp::http_frame::{
    header_value, read_http_body, read_http_head, write_http_response, ReadBodyOutcome,
    ReadHeadOutcome, MAX_MCP_REQ_BODY_BYTES,
};
use crate::mcp::security::{
    constant_time_eq, extract_bearer_token, truncate_utf8_bytes, validate_host_header,
    validate_origin_header,
};
use crate::mcp::server::{
    create_session, push_audit, remove_session, touch_session, McpServerInner,
};
use crate::mcp::tools::{
    handle_resources_list, handle_resources_read, handle_tool_call, McpContext,
};
use crate::mcp::tools_schema::{
    build_prompt_messages, build_prompts_list, build_tools_list, MCP_PROTOCOL_VERSION,
};
use crate::models_mcp::{McpAuditEntry, McpServerConfig};

pub(crate) async fn handle_mcp_conn(
    mut stream: TcpStream,
    port: u16,
    inner: Arc<McpServerInner>,
    ctx: McpContext,
    audit_cb: Arc<dyn Fn(McpAuditEntry) + Send + Sync>,
) {
    let started = Instant::now();
    let head = match read_http_head(&mut stream).await {
        ReadHeadOutcome::Head(h) => h,
        ReadHeadOutcome::Eof => return,
        ReadHeadOutcome::BadRequest(msg) => {
            let body = json!({ "error": msg }).to_string();
            write_http_response(&mut stream, 400, &[], Some("application/json"), body.as_bytes()).await;
            return;
        }
    };
    inner.total_requests.fetch_add(1, Ordering::Relaxed);

    // 1. Host header anti-DNS-rebinding check
    let host = header_value(&head.headers, "host").unwrap_or("");
    if !validate_host_header(host, port) {
        inner.rejected_requests.fetch_add(1, Ordering::Relaxed);
        let (safe_host, _) = truncate_utf8_bytes(host, 128);
        push_audit(&inner, &audit_cb, "http/security", None, "forbidden", 0, format!("blocked invalid Host: {safe_host}"));
        write_http_response(&mut stream, 403, &[], Some("application/json"), br#"{"error":"forbidden host"}"#).await;
        return;
    }
    // 2. Origin header check
    let origin = header_value(&head.headers, "origin");
    if !validate_origin_header(origin) {
        inner.rejected_requests.fetch_add(1, Ordering::Relaxed);
        push_audit(&inner, &audit_cb, "http/security", None, "forbidden", 0, "blocked disallowed Origin".into());
        write_http_response(&mut stream, 403, &[], Some("application/json"), br#"{"error":"forbidden origin"}"#).await;
        return;
    }
    // 3. Reject OPTIONS (never emit wildcard CORS)
    if head.method == "OPTIONS" {
        write_http_response(&mut stream, 405, &[("Allow", "POST, DELETE")], Some("application/json"), br#"{"error":"method not allowed"}"#).await;
        return;
    }
    // 4. Constant-time Bearer token check
    let expected = inner.auth_token.read().map(|g| g.clone()).unwrap_or_default();
    let authed = extract_bearer_token(&head.headers)
        .map(|tok| constant_time_eq(tok.as_bytes(), expected.as_bytes()))
        .unwrap_or(false);
    if !authed {
        inner.rejected_requests.fetch_add(1, Ordering::Relaxed);
        push_audit(&inner, &audit_cb, "http/auth", None, "unauthorized", 0, "invalid or missing Bearer token".into());
        write_http_response(
            &mut stream,
            401,
            &[("WWW-Authenticate", "Bearer realm=\"ApiForge-MCP\"")],
            Some("application/json"),
            br#"{"error":"unauthorized"}"#,
        )
        .await;
        return;
    }
    // 5. Rate limiter check
    if !inner.rate_limiter.allow() {
        inner.rejected_requests.fetch_add(1, Ordering::Relaxed);
        push_audit(&inner, &audit_cb, "http/ratelimit", None, "rate_limited", 0, "rate limit exceeded".into());
        write_http_response(&mut stream, 429, &[("Retry-After", "60")], Some("application/json"), br#"{"error":"rate limit exceeded"}"#).await;
        return;
    }
    if head.path != "/mcp" {
        write_http_response(&mut stream, 404, &[], Some("application/json"), br#"{"error":"not found"}"#).await;
        return;
    }
    if head.method == "GET" {
        write_http_response(&mut stream, 405, &[("Allow", "POST, DELETE")], Some("application/json"), br#"{"error":"use POST /mcp"}"#).await;
        return;
    }
    if head.method == "DELETE" {
        if let Some(sid) = header_value(&head.headers, "mcp-session-id") {
            remove_session(&inner, sid);
        }
        push_audit(&inner, &audit_cb, "session/delete", None, "ok", started.elapsed().as_millis() as u64, "session closed".into());
        write_http_response(&mut stream, 204, &[], None, b"").await;
        return;
    }
    if head.method != "POST" {
        write_http_response(&mut stream, 405, &[("Allow", "POST, DELETE")], Some("application/json"), br#"{"error":"method not allowed"}"#).await;
        return;
    }

    let req_sid = header_value(&head.headers, "mcp-session-id").map(str::to_string);
    let body = match read_http_body(&mut stream, head, MAX_MCP_REQ_BODY_BYTES).await {
        ReadBodyOutcome::Body(b) => b,
        ReadBodyOutcome::PayloadTooLarge => {
            inner.rejected_requests.fetch_add(1, Ordering::Relaxed);
            push_audit(&inner, &audit_cb, "http/body", None, "error", 0, "payload exceeds 1 MiB limit".into());
            write_http_response(&mut stream, 413, &[], Some("application/json"), br#"{"error":"payload too large"}"#).await;
            return;
        }
        ReadBodyOutcome::BadRequest(msg) => {
            let err = json!({ "error": msg }).to_string();
            write_http_response(&mut stream, 400, &[], Some("application/json"), err.as_bytes()).await;
            return;
        }
    };

    let Ok(rpc) = serde_json::from_slice::<Value>(&body) else {
        let resp = json!({ "jsonrpc": "2.0", "id": Value::Null, "error": { "code": -32700, "message": "Parse error" } }).to_string();
        write_http_response(&mut stream, 400, &[], Some("application/json"), resp.as_bytes()).await;
        return;
    };
    let Some(method) = rpc.get("method").and_then(Value::as_str) else {
        let resp = json!({ "jsonrpc": "2.0", "id": Value::Null, "error": { "code": -32600, "message": "Invalid Request" } }).to_string();
        write_http_response(&mut stream, 400, &[], Some("application/json"), resp.as_bytes()).await;
        return;
    };
    let id = rpc.get("id").cloned();
    let params = rpc.get("params").cloned().unwrap_or_else(|| json!({}));

    let active_sid = if method == "initialize" {
        Some(create_session(&inner))
    } else if let Some(ref sid) = req_sid {
        if !touch_session(&inner, sid) {
            write_http_response(&mut stream, 404, &[], Some("application/json"), br#"{"error":"unknown MCP session"}"#).await;
            return;
        }
        Some(sid.clone())
    } else {
        None
    };

    if id.is_none() {
        push_audit(&inner, &audit_cb, method, None, "ok", started.elapsed().as_millis() as u64, "notification accepted".into());
        let hdrs: Vec<(&str, &str)> = active_sid.as_deref().map(|s| vec![("Mcp-Session-Id", s)]).unwrap_or_default();
        write_http_response(&mut stream, 202, &hdrs, None, b"").await;
        return;
    }

    let cfg = inner.config.read().map(|g| g.clone()).unwrap_or_default();
    let (tool_name, status, summary, rpc_out) = dispatch_rpc(method, &params, &cfg, &ctx).await;
    if status == "denied" {
        inner.rejected_requests.fetch_add(1, Ordering::Relaxed);
    }
    push_audit(&inner, &audit_cb, method, tool_name, status, started.elapsed().as_millis() as u64, summary);

    let payload = match rpc_out {
        Ok(res) => json!({ "jsonrpc": "2.0", "id": id.unwrap_or(Value::Null), "result": res }),
        Err((code, msg)) => json!({ "jsonrpc": "2.0", "id": id.unwrap_or(Value::Null), "error": { "code": code, "message": msg } }),
    };
    let bytes = serde_json::to_vec(&payload).unwrap_or_default();
    let hdrs: Vec<(&str, &str)> = active_sid.as_deref().map(|s| vec![("Mcp-Session-Id", s)]).unwrap_or_default();
    write_http_response(&mut stream, 200, &hdrs, Some("application/json; charset=utf-8"), &bytes).await;
}

async fn dispatch_rpc(
    method: &str,
    params: &Value,
    cfg: &McpServerConfig,
    ctx: &McpContext,
) -> (Option<String>, &'static str, String, Result<Value, (i32, String)>) {
    match method {
        "initialize" => (
            None,
            "ok",
            "MCP session initialized".into(),
            Ok(json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false },
                    "prompts": { "listChanged": false }
                },
                "serverInfo": { "name": "ApiForge", "version": env!("CARGO_PKG_VERSION") }
            })),
        ),
        "ping" => (None, "ok", "pong".into(), Ok(json!({}))),
        "tools/list" => {
            let tools = build_tools_list(cfg);
            let n = tools.len();
            (None, "ok", format!("listed {n} tool(s)"), Ok(json!({ "tools": tools })))
        }
        "tools/call" => {
            let out = handle_tool_call(params, cfg, ctx).await;
            let tname = (!out.tool_name.is_empty()).then_some(out.tool_name);
            (tname, out.audit_status, out.audit_summary, out.rpc_result)
        }
        "resources/list" => match handle_resources_list(ctx) {
            Ok(v) => (None, "ok", "listed resources".into(), Ok(v)),
            Err(e) => (None, "error", e.1.clone(), Err(e)),
        },
        "resources/read" => match handle_resources_read(params, ctx) {
            Ok(v) => (None, "ok", "read resource".into(), Ok(v)),
            Err(e) => (None, "error", e.1.clone(), Err(e)),
        },
        "prompts/list" => (None, "ok", "listed prompts".into(), Ok(json!({ "prompts": build_prompts_list() }))),
        "prompts/get" => {
            let pname = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match build_prompt_messages(pname, &args, ctx) {
                Ok(v) => (Some(pname.to_string()), "ok", format!("built prompt {pname}"), Ok(v)),
                Err(e) => (Some(pname.to_string()), "error", e.1.clone(), Err(e)),
            }
        }
        other => (None, "error", format!("unknown method: {other}"), Err((-32601, format!("Method not found: {other}")))),
    }
}
