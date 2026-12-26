use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio_rustls::TlsAcceptor;

use crate::models::{KeyValueItem, ProxyTrafficEntry};
use crate::net::proxy_http::{
    read_http_request, validate_connect_target, ParsedHttpRequest, ReadHttpOutcome,
};
use crate::net::proxy_pipeline::execute_http_pipeline;
use crate::net::proxy_rules::{evaluate_gateway, gateway_is_block};
use crate::net::proxy_socks::handshake_socks;
use crate::net::proxy_tunnel::{
    handle_connect_tunnel, write_custom_response, write_simple_response, ProxyContext,
};
use crate::net::redact::now_ms;

pub(crate) async fn try_serve_ca_download(
    stream: &mut TcpStream,
    req: &ParsedHttpRequest,
    ctx: &ProxyContext,
) -> bool {
    if !req.method.eq_ignore_ascii_case("GET") && !req.method.eq_ignore_ascii_case("POST") { return false; }
    let lower = req.target.to_ascii_lowercase();
    if lower == "/mobile/api/ping" || lower.ends_with("/mobile/api/ping") {
        let body = format!("{{\"ok\":true,\"mitm\":{},\"timestampMs\":{}}}", ctx.mitm_enabled, now_ms());
        let hdrs = vec![("Content-Type".into(), "application/json; charset=utf-8".into()), ("Cache-Control".into(), "no-store".into())];
        write_custom_response(stream, 200, &hdrs, body.as_bytes()).await;
        return true;
    }
    if !req.method.eq_ignore_ascii_case("GET") { return false; }
    if lower == "/mobile" || lower == "/mobile/" || lower.ends_with("/mobile") {
        let local_port = stream.local_addr().map(|a| a.port()).unwrap_or(8899);
        let host = req.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("host"))
            .map(|(_, v)| v.split(':').next().unwrap_or("127.0.0.1").trim().to_string())
            .filter(|h| !h.is_empty()).unwrap_or_else(|| "127.0.0.1".to_string());
        let html = crate::net::proxy_mobile_companion::render_mobile_companion_html(&host, local_port);
        let hdrs = vec![("Content-Type".into(), "text/html; charset=utf-8".into()), ("Cache-Control".into(), "no-store".into())];
        write_custom_response(stream, 200, &hdrs, html.as_bytes()).await;
        return true;
    }
    if lower == "/mobile/api/entries" || lower.ends_with("/mobile/api/entries") {
        let snapshot: Vec<ProxyTrafficEntry> = ctx.entries.lock().map(|q| q.iter().cloned().collect()).unwrap_or_default();
        let json = crate::net::proxy_mobile_companion::render_mobile_entries_json(&snapshot);
        let hdrs = vec![("Content-Type".into(), "application/json; charset=utf-8".into()), ("Cache-Control".into(), "no-store".into())];
        write_custom_response(stream, 200, &hdrs, json.as_bytes()).await;
        return true;
    }
    if lower == "/proxy.pac" || lower.ends_with("/proxy.pac") {
        let local_port = stream.local_addr().map(|a| a.port()).unwrap_or(8899);
        let req_host = req.headers.iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("host"))
            .map(|(_, v)| v.split(':').next().unwrap_or("127.0.0.1").trim().to_string())
            .filter(|h| !h.is_empty())
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let excludes = ctx.exclude_hosts.read().map(|g| g.clone()).unwrap_or_default();
        let pac = crate::net::proxy_pac_launch::build_pac_script(&req_host, local_port, &excludes);
        let hdrs = vec![
            ("Content-Type".into(), "application/x-ns-proxy-autoconfig; charset=utf-8".into()),
            ("Cache-Control".into(), "no-store".into()),
        ];
        write_custom_response(stream, 200, &hdrs, pac.as_bytes()).await;
        return true;
    }
    let is_ca_path = lower == "/apiforge-ca.crt"
        || lower == "/apiforge-ca.pem"
        || lower == "/ca.crt"
        || lower.ends_with("/apiforge-ca.crt")
        || lower.starts_with("http://apiforge.ca/");
    if !is_ca_path { return false; }
    match ctx.ca.ca_pem() {
        Ok(pem) => {
            let hdrs = vec![
                ("Content-Type".into(), "application/x-x509-ca-cert".into()),
                ("Content-Disposition".into(), "attachment; filename=\"ApiForge-Root-CA.crt\"".into()),
            ];
            write_custom_response(stream, 200, &hdrs, pem.as_bytes()).await;
        }
        Err(err) => write_simple_response(stream, 500, "Internal Server Error", &err.to_string()).await,
    }
    true
}

pub(crate) async fn handle_connect_with_mitm(
    mut stream: TcpStream,
    req: ParsedHttpRequest,
    process_name: String,
    ctx: Arc<ProxyContext>,
) {
    let Some((host, port)) = validate_connect_target(&req.target) else {
        write_simple_response(&mut stream, 400, "Bad Request", "Invalid CONNECT host:port target.").await;
        return;
    };

    let rules = ctx.snapshot_rules();
    let connect_url = format!("https://{host}:{port}");
    if let Some(gw) = evaluate_gateway(&rules.gateway_rules, "CONNECT", &connect_url, &host) {
        if gateway_is_block(gw) {
            let st = if gw.block_status == 0 { 403 } else { gw.block_status };
            let body = if gw.block_body.is_empty() {
                format!("Blocked HTTPS host by ApiForge Gateway: {}", gw.name)
            } else {
                gw.block_body.clone()
            };
            write_simple_response(&mut stream, st, "Blocked", &body).await;
            return;
        }
    }

    if !ctx.mitm_enabled || ctx.is_excluded(&host) || (!req.body.is_empty() && req.body[0] != 0x16) {
        handle_connect_tunnel(stream, req, process_name, ctx).await;
        return;
    }

    let Ok(server_cfg) = ctx.ca.server_config_for_host(&host) else {
        handle_connect_tunnel(stream, req, process_name, ctx).await;
        return;
    };

    if stream.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await.is_err() { return; }
    let _ = stream.flush().await;

    let mut first = [0u8; 1];
    let is_tls = matches!(
        tokio::time::timeout(Duration::from_secs(5), stream.peek(&mut first)).await,
        Ok(Ok(1)) if first[0] == 0x16
    );
    if !is_tls {
        if let Ok(Ok(mut upstream)) = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect(&req.target)).await {
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut upstream).await;
        }
        return;
    }

    run_mitm_tls_session(stream, server_cfg, host, port, process_name, ctx).await;
}

pub(crate) async fn handle_socks_connection(
    mut stream: TcpStream,
    process_name: String,
    ctx: Arc<ProxyContext>,
) {
    let auth_cfg = ctx.socks_auth.read().map(|g| g.clone()).unwrap_or_default();
    let Ok(target) = handshake_socks(&mut stream, auth_cfg.as_pair()).await else { return; };
    if target.protocol == "socks5-udp" {
        crate::net::proxy_socks_udp::handle_socks5_udp_associate(stream, process_name, ctx).await;
        return;
    }
    let rules = ctx.snapshot_rules();
    let dest = format!("{}:{}", target.host, target.port);
    let url_hint = format!("{}://{dest}", target.protocol);
    if let Some(gw) = evaluate_gateway(&rules.gateway_rules, "CONNECT", &url_hint, &target.host) {
        if gateway_is_block(gw) { return; }
    }

    let mut first = [0u8; 1];
    let peeked = matches!(
        tokio::time::timeout(Duration::from_secs(5), stream.peek(&mut first)).await,
        Ok(Ok(1))
    );
    if peeked && first[0] == 0x16 && ctx.mitm_enabled && !ctx.is_excluded(&target.host) {
        if let Ok(server_cfg) = ctx.ca.server_config_for_host(&target.host) {
            run_mitm_tls_session(stream, server_cfg, target.host, target.port, process_name, ctx).await;
            return;
        }
    }

    let started = Instant::now();
    let Ok(Ok(mut upstream)) = tokio::time::timeout(Duration::from_secs(10), TcpStream::connect(&dest)).await else { return; };
    let (tx, rx) = tokio::io::copy_bidirectional(&mut stream, &mut upstream).await.unwrap_or((0, 0));
    if !ctx.is_excluded(&target.host) {
        ctx.record(ProxyTrafficEntry {
            id: uuid::Uuid::new_v4().to_string(),
            timestamp_ms: now_ms(),
            method: "SOCKS".into(),
            url: url_hint,
            status: 200,
            duration_ms: started.elapsed().as_millis() as u64,
            request_headers: vec![],
            response_headers: vec![KeyValueItem { key: "X-Tunnel-Bytes".into(), value: format!("tx={tx}B, rx={rx}B"), enabled: true }],
            request_body_preview: String::new(),
            response_body_preview: format!("{} tunnel to {dest} (tx {tx} B, rx {rx} B)", target.protocol),
            size_bytes: tx.saturating_add(rx) as usize,
            protocol: target.protocol.to_string(),
            host: target.host,
            content_type: "tunnel".into(),
            tags: vec![target.protocol.to_string()],
            process_name,
            ws_frames: vec![],
        });
    }
}

async fn run_mitm_tls_session(
    stream: TcpStream,
    server_cfg: Arc<rustls::ServerConfig>,
    host: String,
    port: u16,
    process_name: String,
    ctx: Arc<ProxyContext>,
) {
    let acceptor = TlsAcceptor::from(server_cfg);
    let mut tls_stream = match acceptor.accept(stream).await {
        Ok(s) => s,
        Err(err) => {
            if !ctx.is_excluded(&host) {
                let msg = format!("Client rejected MITM certificate (possible SSL Pinning or untrusted CA): {err}");
                ctx.record(ProxyTrafficEntry {
                    id: uuid::Uuid::new_v4().to_string(), timestamp_ms: now_ms(), method: "CONNECT".into(),
                    url: format!("https://{host}:{port}"), status: 495, duration_ms: 0, request_headers: vec![],
                    response_headers: vec![KeyValueItem { key: "X-ApiForge-TLS-Alert".into(), value: err.to_string(), enabled: true }],
                    request_body_preview: String::new(), response_body_preview: msg, size_bytes: 0,
                    protocol: "https-mitm".into(), host, content_type: "text/plain".into(),
                    tags: vec!["mitm".into(), "ssl-pinning-suspected".into()], process_name, ws_frames: vec![],
                });
            }
            return;
        }
    };
    if tls_stream.get_ref().1.alpn_protocol() == Some(b"h2") {
        crate::net::proxy_h2::serve_mitm_h2_stream(tls_stream, host, port, process_name, ctx).await;
        return;
    }
    let inner_req = match read_http_request(&mut tls_stream).await {
        ReadHttpOutcome::Eof => return,
        ReadHttpOutcome::PayloadTooLarge => {
            write_simple_response(&mut tls_stream, 413, "Payload Too Large", "Request payload exceeds ApiForge 4 MiB proxy limit.").await;
            return;
        }
        ReadHttpOutcome::BadRequest(msg) => {
            write_simple_response(&mut tls_stream, 400, "Bad Request", msg).await;
            return;
        }
        ReadHttpOutcome::Request(r) => r,
    };

    let authority = if port == 443 { host.clone() } else { format!("{host}:{port}") };
    let full_url = if inner_req.target.starts_with("http://") || inner_req.target.starts_with("https://") {
        inner_req.target.clone()
    } else {
        format!("https://{authority}{}", inner_req.target)
    };
    execute_http_pipeline(&mut tls_stream, inner_req, full_url, "https-mitm", false, process_name, ctx).await;
}
