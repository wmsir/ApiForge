use std::sync::Arc;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::models::{KeyValueItem, ProxyTrafficEntry};
use crate::models_proxy::{BreakpointPauseEvent, GatewayAction, ProxyRulesBundle, ProxyScriptEvalEvent};
use crate::net::proxy_breakpoint::BreakpointManager;
use crate::net::proxy_http::{extract_request_host, ParsedHttpRequest};
use crate::net::proxy_rules::{
    apply_mirror, apply_request_rewrites, apply_response_rewrites, evaluate_gateway,
    should_drop_packet, sleep_throttle,
};
use crate::net::proxy_script::ProxyScriptManager;
use crate::net::proxy_tunnel::{
    stream_upstream_response, write_custom_response, write_simple_response, ProxyContext,
    MAX_PREVIEW_BYTES,
};
use crate::net::proxy_ws_capture::{relay_and_capture_websocket, CapturedWsFrame};
use crate::net::redact::{
    now_ms, redact_header_value, redact_url_query, sanitize_header_name, sanitize_header_value,
};

const PROXY_UPSTREAM_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_BUFFERED_REWRITE_BODY: usize = 4 * 1024 * 1024;

#[allow(clippy::too_many_arguments)]
pub(crate) async fn execute_http_pipeline<S>(
    stream: &mut S, req: ParsedHttpRequest, full_url: String, protocol: &str,
    extra_cors: bool, process_name: String, ctx: Arc<ProxyContext>,
) where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let rules: ProxyRulesBundle = ctx.snapshot_rules();
    let req_host = extract_request_host(&full_url, &req.headers);
    let excluded = ctx.is_excluded(&req_host);
    let started = Instant::now();
    let mut tags: Vec<String> = Vec::new();
    if protocol == "https-mitm" { tags.push("mitm".into()); }
    else if protocol == "reverse-proxy" { tags.push("reverse-proxy".into()); }

    if let Some(gw) = evaluate_gateway(&rules.gateway_rules, &req.method, &full_url, &req_host) {
        match gw.action {
            GatewayAction::Allow => {}
            GatewayAction::Block => {
                tags.push("blocked".into());
                let st = if gw.block_status == 0 { 403 } else { gw.block_status };
                let body = if gw.block_body.is_empty() { format!("Blocked by ApiForge Gateway rule: {}", gw.name) } else { gw.block_body.clone() };
                write_simple_response(stream, st, "Blocked", &body).await;
                if !excluded { record_entry(&ctx, protocol, req.method, full_url, req_host, process_name, st, started, redact_headers(&req.headers), vec![], preview_bytes(&req.body), body.clone(), body.len(), tags, vec![]); }
                return;
            }
            GatewayAction::Suspend => {
                tags.push("suspended".into());
                let wait = gw.suspend_ms.min(30_000);
                if wait > 0 { tokio::time::sleep(Duration::from_millis(wait)).await; }
            }
        }
    }

    // Intercept HTTP WebSocket upgrade (`Upgrade: websocket`) for live WS frame capture
    if protocol == "http" && req.headers.iter().any(|(k, v)| k.eq_ignore_ascii_case("upgrade") && v.eq_ignore_ascii_case("websocket")) {
        handle_http_ws_upgrade(stream, req, full_url, req_host, process_name, excluded, started, ctx).await;
        return;
    }

    if rules.throttle.enabled {
        tags.push("throttled".into());
        if should_drop_packet(&rules.throttle) {
            let msg = "Simulated network packet drop by ApiForge Throttle";
            write_simple_response(stream, 504, "Gateway Timeout", msg).await;
            if !excluded { record_entry(&ctx, protocol, req.method, full_url, req_host, process_name, 504, started, redact_headers(&req.headers), vec![], preview_bytes(&req.body), msg.into(), msg.len(), tags, vec![]); }
            return;
        }
        sleep_throttle(&rules.throttle, req.body.len(), true).await;
    }

    let mut cur_method = req.method;
    let mut cur_url = full_url;
    if let Some((mirrored, _)) = apply_mirror(&rules.mirror_rules, &cur_url) {
        cur_url = mirrored;
        tags.push("mirrored".into());
    }

    let rw = apply_request_rewrites(&rules.rewrite_rules, &cur_method, cur_url, req.headers, req.body);
    cur_url = rw.url;
    let mut cur_headers = rw.headers;
    let mut cur_body = rw.body;
    if rw.rewritten { tags.push("rewritten".into()); }
    if let Some(sc) = rw.short_circuit {
        let mut resp_hdrs = sc.headers;
        if extra_cors { ensure_cors_headers(&mut resp_hdrs); }
        write_custom_response(stream, sc.status, &resp_hdrs, &sc.body).await;
        if !excluded { record_entry(&ctx, protocol, cur_method, cur_url, req_host, process_name, sc.status, started, redact_headers(&cur_headers), redact_headers(&resp_hdrs), preview_bytes(&cur_body), preview_bytes(&sc.body), sc.body.len(), tags, vec![]); }
        return;
    }

    // Automated Request Proxy Scripts (onRequest — supports JavaScript + local Python)
    for rule in ProxyScriptManager::find_matching_rules(&rules.script_rules, "request", &cur_method, &cur_url) {
        let is_py = rule.language.eq_ignore_ascii_case("python");
        if !is_py && !ctx.scripts.has_listener() { continue; }
        let evt = ProxyScriptEvalEvent {
            id: uuid::Uuid::new_v4().to_string(), rule_id: rule.id.clone(), phase: "request".into(),
            code: rule.code.clone(), method: cur_method.clone(), url: cur_url.clone(), status: None,
            headers: cur_headers.iter().map(|(k, v)| KeyValueItem { key: k.clone(), value: v.clone(), enabled: true }).collect(),
            body: String::from_utf8_lossy(&cur_body).to_string(),
        };
        let res = if is_py { crate::net::proxy_python::execute_python_proxy_script(&evt).await } else { ctx.scripts.eval_and_wait(evt).await };
        if res.abort {
            let msg = "Aborted by ApiForge Proxy Script";
            tags.push("scripted".into());
            write_simple_response(stream, 403, "Forbidden", msg).await;
            if !excluded { record_entry(&ctx, protocol, cur_method, cur_url, req_host, process_name, 403, started, redact_headers(&cur_headers), vec![], preview_bytes(&cur_body), msg.into(), msg.len(), tags, vec![]); }
            return;
        }
        if res.modified {
            if !tags.iter().any(|t| t == "scripted") { tags.push("scripted".into()); }
            if let Some(m) = res.method { cur_method = m; }
            if let Some(u) = res.url { cur_url = u; }
            if let Some(h) = res.headers { cur_headers = h.into_iter().filter(|i| i.enabled && !i.key.trim().is_empty()).map(|i| (i.key, i.value)).collect(); }
            if let Some(b) = res.body { cur_body = b.into_bytes(); }
        }
    }

    if BreakpointManager::matches_rule(&rules.breakpoint_rules, "request", &cur_method, &cur_url) && ctx.breakpoints.has_listener() {
        tags.push("breakpoint".into());
        let evt = BreakpointPauseEvent {
            id: uuid::Uuid::new_v4().to_string(), phase: "request".into(), method: cur_method.clone(),
            url: cur_url.clone(), status: None,
            headers: cur_headers.iter().map(|(k, v)| KeyValueItem { key: k.clone(), value: v.clone(), enabled: true }).collect(),
            body: String::from_utf8_lossy(&cur_body).to_string(), created_at_ms: now_ms(),
        };
        let dec = ctx.breakpoints.pause_and_wait(evt).await;
        if dec.action == "abort" {
            let msg = "Aborted at ApiForge Breakpoint";
            write_simple_response(stream, 502, "Bad Gateway", msg).await;
            if !excluded { record_entry(&ctx, protocol, cur_method, cur_url, req_host, process_name, 502, started, redact_headers(&cur_headers), vec![], preview_bytes(&cur_body), msg.into(), msg.len(), tags, vec![]); }
            return;
        }
        if dec.action == "resume" {
            if let Some(m) = dec.method { cur_method = m; }
            if let Some(u) = dec.url { cur_url = u; }
            if let Some(hdrs) = dec.headers { cur_headers = hdrs.into_iter().filter(|h| h.enabled && !h.key.trim().is_empty()).map(|h| (h.key, h.value)).collect(); }
            if let Some(b) = dec.body { cur_body = b.into_bytes(); }
        }
    }

    let method = reqwest::Method::from_bytes(cur_method.as_bytes()).unwrap_or(reqwest::Method::GET);
    let mut forward_headers = HeaderMap::new();
    let redacted_req_headers = redact_headers(&cur_headers);
    for (raw_k, raw_v) in &cur_headers {
        let (k, v) = (sanitize_header_name(raw_k), sanitize_header_value(raw_v));
        if k.is_empty() || matches!(k.to_ascii_lowercase().as_str(), "host" | "proxy-connection" | "connection" | "content-length" | "transfer-encoding") { continue; }
        if let (Ok(name), Ok(val)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(&v)) { forward_headers.append(name, val); }
    }

    let req_body_preview = preview_bytes(&cur_body);
    let resp_scripts: Vec<_> = ProxyScriptManager::find_matching_rules(&rules.script_rules, "response", &cur_method, &cur_url)
        .into_iter()
        .filter(|r| r.language.eq_ignore_ascii_case("python") || ctx.scripts.has_listener())
        .collect();
    let need_resp_buffer = rules.rewrite_rules.iter().any(|r| r.enabled && r.mode == crate::models_proxy::RewriteMode::ModifyResponse)
        || !resp_scripts.is_empty()
        || (BreakpointManager::matches_rule(&rules.breakpoint_rules, "response", &cur_method, &cur_url) && ctx.breakpoints.has_listener())
        || extra_cors || rules.throttle.enabled;

    let http_client = ctx.upstream_client();
    let upstream = http_client.request(method, &cur_url).timeout(PROXY_UPSTREAM_TIMEOUT).headers(forward_headers).body(cur_body).send().await;

    let (status_code, redacted_resp_headers, preview_buf, size_bytes) = match upstream {
        Ok(res) if !need_resp_buffer => stream_upstream_response(stream, &cur_method, res).await,
        Ok(res) => {
            let mut st = res.status().as_u16();
            let mut raw_hdrs: Vec<(String, String)> = res.headers().iter().filter_map(|(k, v)| {
                let name = sanitize_header_name(k.as_str());
                if name.is_empty() { None } else { Some((name, sanitize_header_value(v.to_str().unwrap_or("")))) }
            }).collect();
            let mut body_bytes = read_capped_body(res, MAX_BUFFERED_REWRITE_BODY).await;
            if rules.throttle.enabled { sleep_throttle(&rules.throttle, body_bytes.len(), false).await; }
            let (rw_st, rw_hdrs, rw_body, resp_rw) = apply_response_rewrites(&rules.rewrite_rules, &cur_method, &cur_url, st, raw_hdrs, body_bytes);
            st = rw_st; raw_hdrs = rw_hdrs; body_bytes = rw_body;
            if resp_rw && !tags.iter().any(|t| t == "rewritten") { tags.push("rewritten".into()); }
            for rule in &resp_scripts {
                let evt = ProxyScriptEvalEvent {
                    id: uuid::Uuid::new_v4().to_string(), rule_id: rule.id.clone(), phase: "response".into(),
                    code: rule.code.clone(), method: cur_method.clone(), url: cur_url.clone(), status: Some(st),
                    headers: raw_hdrs.iter().map(|(k, v)| KeyValueItem { key: k.clone(), value: v.clone(), enabled: true }).collect(),
                    body: String::from_utf8_lossy(&body_bytes).to_string(),
                };
                let res = if rule.language.eq_ignore_ascii_case("python") {
                    crate::net::proxy_python::execute_python_proxy_script(&evt).await
                } else {
                    ctx.scripts.eval_and_wait(evt).await
                };
                if res.modified {
                    if !tags.iter().any(|t| t == "scripted") { tags.push("scripted".into()); }
                    if let Some(s) = res.status { st = s; }
                    if let Some(h) = res.headers { raw_hdrs = h.into_iter().filter(|i| i.enabled && !i.key.trim().is_empty()).map(|i| (i.key, i.value)).collect(); }
                    if let Some(b) = res.body { body_bytes = b.into_bytes(); }
                }
            }
            if BreakpointManager::matches_rule(&rules.breakpoint_rules, "response", &cur_method, &cur_url) && ctx.breakpoints.has_listener() {
                if !tags.iter().any(|t| t == "breakpoint") { tags.push("breakpoint".into()); }
                let evt = BreakpointPauseEvent {
                    id: uuid::Uuid::new_v4().to_string(), phase: "response".into(), method: cur_method.clone(),
                    url: cur_url.clone(), status: Some(st),
                    headers: raw_hdrs.iter().map(|(k, v)| KeyValueItem { key: k.clone(), value: v.clone(), enabled: true }).collect(),
                    body: String::from_utf8_lossy(&body_bytes).to_string(), created_at_ms: now_ms(),
                };
                let dec = ctx.breakpoints.pause_and_wait(evt).await;
                if dec.action == "abort" {
                    let msg = "Response aborted at ApiForge Breakpoint";
                    write_simple_response(stream, 502, "Bad Gateway", msg).await;
                    if !excluded { record_entry(&ctx, protocol, cur_method, cur_url, req_host, process_name, 502, started, redacted_req_headers, vec![], req_body_preview, msg.into(), msg.len(), tags, vec![]); }
                    return;
                }
                if dec.action == "resume" {
                    if let Some(s) = dec.status { st = s; }
                    if let Some(h) = dec.headers { raw_hdrs = h.into_iter().filter(|i| i.enabled && !i.key.trim().is_empty()).map(|i| (i.key, i.value)).collect(); }
                    if let Some(b) = dec.body { body_bytes = b.into_bytes(); }
                }
            }
            if extra_cors { ensure_cors_headers(&mut raw_hdrs); }
            write_custom_response(stream, st, &raw_hdrs, &body_bytes).await;
            let len = body_bytes.len();
            (st, redact_headers(&raw_hdrs), body_bytes[..len.min(MAX_PREVIEW_BYTES)].to_vec(), len)
        }
        Err(err) => {
            let msg = format!("ApiForge Proxy Upstream Error: {err}").into_bytes();
            let hdrs = vec![KeyValueItem { key: "content-type".into(), value: "text/plain".into(), enabled: true }];
            let wire = format!("HTTP/1.1 502 Bad Gateway\r\ncontent-type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", msg.len());
            let _ = stream.write_all(wire.as_bytes()).await;
            let _ = stream.write_all(&msg).await;
            let _ = stream.flush().await;
            let len = msg.len();
            (502, hdrs, msg, len)
        }
    };

    if !excluded {
        record_entry(&ctx, protocol, cur_method, cur_url, req_host, process_name, status_code, started, redacted_req_headers, redacted_resp_headers, req_body_preview, preview_bytes(&preview_buf), size_bytes, tags, vec![]);
    }
}

#[allow(clippy::too_many_arguments)]
async fn handle_http_ws_upgrade<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S, req: ParsedHttpRequest, full_url: String, req_host: String,
    process_name: String, excluded: bool, started: Instant, ctx: Arc<ProxyContext>,
) {
    let Ok(parsed) = url::Url::parse(&full_url) else {
        write_simple_response(stream, 400, "Bad Request", "Invalid WebSocket URL").await;
        return;
    };
    let port = parsed.port_or_known_default().unwrap_or(80);
    let dest = format!("{}:{port}", parsed.host_str().unwrap_or(&req_host));
    let Ok(Ok(mut upstream)) = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect(&dest)).await else {
        write_simple_response(stream, 502, "Bad Gateway", "WebSocket upstream connect failed").await;
        return;
    };
    let path_q = match parsed.query() { Some(q) => format!("{}?{q}", parsed.path()), None => parsed.path().to_string() };
    let mut wire = format!("{} {path_q} HTTP/1.1\r\n", req.method);
    for (k, v) in &req.headers {
        if !k.eq_ignore_ascii_case("proxy-connection") { wire.push_str(&format!("{k}: {v}\r\n")); }
    }
    wire.push_str("\r\n");
    if upstream.write_all(wire.as_bytes()).await.is_err() { return; }
    let (tx, rx, frames) = relay_and_capture_websocket(stream, &mut upstream).await;
    if !excluded {
        let summary = format!("WebSocket session ({} frames, tx {tx} B, rx {rx} B)", frames.len());
        record_entry(&ctx, "websocket", req.method, full_url, req_host, process_name, 101, started, redact_headers(&req.headers), vec![], String::new(), summary, tx.saturating_add(rx) as usize, vec!["websocket".into()], frames);
    }
}

async fn read_capped_body(mut res: reqwest::Response, max_bytes: usize) -> Vec<u8> {
    let mut out = Vec::new();
    while let Ok(Some(chunk)) = res.chunk().await {
        let rem = max_bytes.saturating_sub(out.len());
        if rem == 0 { break; }
        out.extend_from_slice(&chunk[..chunk.len().min(rem)]);
    }
    out
}

fn ensure_cors_headers(headers: &mut Vec<(String, String)>) {
    if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("access-control-allow-origin")) {
        headers.push(("Access-Control-Allow-Origin".into(), "*".into()));
    }
}

fn redact_headers(headers: &[(String, String)]) -> Vec<KeyValueItem> {
    headers.iter().filter_map(|(k, v)| {
        let key = sanitize_header_name(k);
        if key.is_empty() { return None; }
        Some(KeyValueItem { value: redact_header_value(&key, &sanitize_header_value(v)), key, enabled: true })
    }).collect()
}

#[allow(clippy::too_many_arguments)]
fn record_entry(
    ctx: &ProxyContext, protocol: &str, method: String, url: String, host: String,
    process_name: String, status: u16, started: Instant, request_headers: Vec<KeyValueItem>,
    response_headers: Vec<KeyValueItem>, request_body_preview: String,
    response_body_preview: String, size_bytes: usize, tags: Vec<String>, ws_frames: Vec<CapturedWsFrame>,
) {
    let content_type = response_headers.iter().find(|h| h.key.eq_ignore_ascii_case("content-type"))
        .map(|h| h.value.split(';').next().unwrap_or("").trim().to_string()).unwrap_or_default();
    ctx.record(ProxyTrafficEntry {
        id: uuid::Uuid::new_v4().to_string(), timestamp_ms: now_ms(), method,
        url: redact_url_query(&url), status, duration_ms: started.elapsed().as_millis() as u64,
        request_headers, response_headers, request_body_preview, response_body_preview, size_bytes,
        protocol: protocol.to_string(), host, content_type, tags, process_name, ws_frames,
    });
}

pub(crate) fn preview_bytes(bytes: &[u8]) -> String {
    let slice = &bytes[..bytes.len().min(MAX_PREVIEW_BYTES)];
    String::from_utf8_lossy(slice).to_string()
}
