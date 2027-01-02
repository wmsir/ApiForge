use std::collections::VecDeque;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::models::{KeyValueItem, ProxyTrafficEntry};
use crate::models_proxy::ProxyRulesBundle;
use crate::net::proxy_breakpoint::BreakpointManager;
use crate::net::proxy_ca::ProxyCaManager;
use crate::net::proxy_ca_install::build_upstream_proxy_client;
use crate::net::proxy_dns_hosts::DnsHostManager;
use crate::net::proxy_http::{is_host_excluded, validate_connect_target, ParsedHttpRequest};
use crate::net::proxy_map_rules::ProxyMapManager;
use crate::net::proxy_script::ProxyScriptManager;
use crate::net::redact::{now_ms, redact_header_value, sanitize_header_name, sanitize_header_value};
use crate::net::tls_certs::{build_mtls_proxy_client, match_client_cert, ClientCertConfig};

const MAX_BUFFER: usize = 500;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const TUNNEL_IDLE_TIMEOUT: Duration = Duration::from_secs(300);
pub(crate) const MAX_PREVIEW_BYTES: usize = 8 * 1024;
const PROXY_BUFFERED_LIMIT: usize = 64 * 1024;

pub(crate) struct ProxyContext {
    pub client: reqwest::Client,
    pub entries: Arc<Mutex<VecDeque<ProxyTrafficEntry>>>,
    pub exclude_hosts: Arc<RwLock<Vec<String>>>,
    pub rules: Arc<RwLock<ProxyRulesBundle>>,
    pub ca: Arc<ProxyCaManager>,
    pub breakpoints: Arc<BreakpointManager>,
    pub scripts: Arc<ProxyScriptManager>,
    pub client_certs: Arc<RwLock<Vec<ClientCertConfig>>>,
    pub socks_auth: Arc<RwLock<crate::net::proxy_socks::SocksAuthConfig>>,
    pub dns_hosts: Arc<DnsHostManager>,
    pub map_rules: Arc<ProxyMapManager>,
    pub mitm_enabled: bool,
    pub callback: Arc<dyn Fn(ProxyTrafficEntry) + Send + Sync>,
}

impl ProxyContext {
    pub fn resolve_dns_dial_target(&self, host: &str, port: u16) -> Option<String> {
        let p = self.dns_hosts.resolve_override(host, port);
        let ip = p.resolved_ip?;
        Some(if ip.contains(':') { format!("[{ip}]:{}", p.resolved_port) } else { format!("{ip}:{}", p.resolved_port) })
    }
    pub fn is_excluded(&self, host: &str) -> bool {
        self.exclude_hosts.read().map(|p| is_host_excluded(host, &p)).unwrap_or(false)
    }

    pub fn snapshot_rules(&self) -> ProxyRulesBundle {
        self.rules.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn upstream_client(&self) -> reqwest::Client {
        let up = self.snapshot_rules().upstream_proxy;
        if up.enabled {
            build_upstream_proxy_client(&up).unwrap_or_else(|_| self.client.clone())
        } else {
            self.client.clone()
        }
    }

    pub fn upstream_client_for_url(&self, target_url: &str) -> reqwest::Client {
        let up = self.snapshot_rules().upstream_proxy;
        if !up.enabled {
            if let Ok(parsed) = url::Url::parse(target_url) {
                if let Some(host) = parsed.host_str() {
                    let port = parsed.port_or_known_default().unwrap_or(80);
                    let dns = self.dns_hosts.resolve_override(host, port);
                    if let Some(ip) = dns.resolved_ip.as_deref().and_then(|s| s.parse::<std::net::IpAddr>().ok()) {
                        if let Ok(c) = reqwest::Client::builder()
                            .no_proxy()
                            .timeout(Duration::from_secs(60))
                            .resolve(host, std::net::SocketAddr::new(ip, dns.resolved_port))
                            .build()
                        {
                            return c;
                        }
                    }
                    if parsed.scheme().eq_ignore_ascii_case("https") {
                        let matched = self.client_certs.read().ok()
                            .and_then(|certs| match_client_cert(&certs, host, parsed.port_or_known_default()).cloned());
                        if let Some(cert) = matched {
                            if let Ok(client) = build_mtls_proxy_client(&cert) {
                                return client;
                            }
                        }
                    }
                }
            }
        }
        self.upstream_client()
    }

    pub fn record(&self, entry: ProxyTrafficEntry) {
        if let Ok(mut q) = self.entries.lock() {
            q.push_front(entry.clone());
            while q.len() > MAX_BUFFER { q.pop_back(); }
        }
        (self.callback)(entry);
    }
}

pub(crate) async fn write_simple_response<S: AsyncWrite + Unpin>(
    stream: &mut S,
    status: u16,
    reason: &str,
    body: &str,
) {
    let safe_reason = sanitize_header_value(reason);
    let resp = format!(
        "HTTP/1.1 {status} {safe_reason}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.flush().await;
}

pub(crate) async fn write_custom_response<S: AsyncWrite + Unpin>(
    stream: &mut S,
    status: u16,
    headers: &[(String, String)],
    body: &[u8],
) {
    let reason = reqwest::StatusCode::from_u16(status)
        .ok()
        .and_then(|s| s.canonical_reason())
        .unwrap_or("OK");
    let mut wire = format!("HTTP/1.1 {status} {reason}\r\n");
    for (raw_k, raw_v) in headers {
        let k = sanitize_header_name(raw_k);
        let v = sanitize_header_value(raw_v);
        if k.is_empty() { continue; }
        let lower = k.to_ascii_lowercase();
        if matches!(lower.as_str(), "transfer-encoding" | "connection" | "content-length" | "content-encoding") {
            continue;
        }
        wire.push_str(&format!("{k}: {v}\r\n"));
    }
    wire.push_str(&format!("Content-Length: {}\r\nConnection: close\r\n\r\n", body.len()));
    let _ = stream.write_all(wire.as_bytes()).await;
    if !body.is_empty() { let _ = stream.write_all(body).await; }
    let _ = stream.flush().await;
}

pub(crate) async fn handle_connect_tunnel(
    mut stream: TcpStream,
    req: ParsedHttpRequest,
    process_name: String,
    ctx: Arc<ProxyContext>,
) {
    let Some((host, port)) = validate_connect_target(&req.target) else {
        write_simple_response(&mut stream, 400, "Bad Request", "Invalid CONNECT host:port target.").await;
        return;
    };
    let excluded = ctx.is_excluded(&host);
    let redacted_req_headers: Vec<KeyValueItem> = req.headers.iter().map(|(k, v)| KeyValueItem {
        key: sanitize_header_name(k), value: redact_header_value(k, &sanitize_header_value(v)), enabled: true,
    }).filter(|h| !h.key.is_empty()).collect();

    let started = Instant::now();
    let dial_target = ctx.resolve_dns_dial_target(&host, port).unwrap_or_else(|| req.target.clone());
    let connect_res = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(&dial_target)).await;
    let mut upstream = match connect_res {
        Ok(Ok(sock)) => sock,
        Ok(Err(err)) => {
            let msg = format!("ApiForge CONNECT Upstream Error: {err}");
            write_simple_response(&mut stream, 502, "Bad Gateway", &msg).await;
            if !excluded { record_connect_error(&ctx, req.target, host, process_name, 502, started, redacted_req_headers, msg); }
            return;
        }
        Err(_) => {
            let msg = "ApiForge CONNECT Upstream Timeout (10s).".to_string();
            write_simple_response(&mut stream, 504, "Gateway Timeout", &msg).await;
            if !excluded { record_connect_error(&ctx, req.target, host, process_name, 504, started, redacted_req_headers, msg); }
            return;
        }
    };

    if stream.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n").await.is_err() { return; }
    let _ = stream.flush().await;
    let pipelined_bytes = if !req.body.is_empty() && upstream.write_all(&req.body).await.is_ok() { req.body.len() as u64 } else { 0 };
    let (tx, rx) = copy_bidirectional_idle(&mut stream, &mut upstream, TUNNEL_IDLE_TIMEOUT).await;
    let total_tx = tx.saturating_add(pipelined_bytes);
    if !excluded {
        ctx.record(ProxyTrafficEntry {
            id: uuid::Uuid::new_v4().to_string(), timestamp_ms: now_ms(), method: "CONNECT".into(),
            url: req.target.clone(), status: 200, duration_ms: started.elapsed().as_millis() as u64,
            request_headers: redacted_req_headers,
            response_headers: vec![KeyValueItem { key: "X-Tunnel-Bytes".into(), value: format!("tx={total_tx}B, rx={rx}B"), enabled: true }],
            request_body_preview: String::new(),
            response_body_preview: format!("HTTPS CONNECT tunnel to {} (tx {total_tx} B, rx {rx} B)", req.target),
            size_bytes: total_tx.saturating_add(rx) as usize, protocol: "https-tunnel".into(), host,
            content_type: "tunnel".into(), tags: vec![], process_name, ws_frames: vec![],
        });
    }
}

#[allow(clippy::too_many_arguments)]
fn record_connect_error(
    ctx: &ProxyContext, target: String, host: String, process_name: String, status: u16,
    started: Instant, request_headers: Vec<KeyValueItem>, message: String,
) {
    ctx.record(ProxyTrafficEntry {
        id: uuid::Uuid::new_v4().to_string(), timestamp_ms: now_ms(), method: "CONNECT".into(),
        url: target, status, duration_ms: started.elapsed().as_millis() as u64,
        request_headers, response_headers: vec![], request_body_preview: String::new(),
        response_body_preview: message, size_bytes: 0, protocol: "https-tunnel".into(), host,
        content_type: "text/plain".into(), tags: vec![], process_name, ws_frames: vec![],
    });
}

pub(crate) async fn stream_upstream_response<S: AsyncWrite + Unpin>(
    stream: &mut S,
    req_method: &str,
    mut res: reqwest::Response,
) -> (u16, Vec<KeyValueItem>, Vec<u8>, usize) {
    let st = res.status();
    let status_code = st.as_u16();
    let safe_reason = sanitize_header_value(st.canonical_reason().unwrap_or("OK"));
    let mut wire = format!("HTTP/1.1 {status_code} {safe_reason}\r\n");
    let mut redacted_resp_headers = Vec::with_capacity(res.headers().len());

    for (raw_k, raw_v) in res.headers() {
        let k = sanitize_header_name(raw_k.as_str());
        let v = sanitize_header_value(raw_v.to_str().unwrap_or(""));
        if k.is_empty() {
            continue;
        }
        redacted_resp_headers.push(KeyValueItem {
            key: k.clone(),
            value: redact_header_value(&k, &v),
            enabled: true,
        });
        let lower = k.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "transfer-encoding" | "connection" | "content-length" | "content-encoding"
        ) {
            continue;
        }
        wire.push_str(&format!("{k}: {v}\r\n"));
    }

    let bodyless = req_method.eq_ignore_ascii_case("HEAD")
        || status_code == 204
        || status_code == 304
        || (100..200).contains(&status_code);
    if bodyless {
        wire.push_str("Connection: close\r\n\r\n");
        let _ = stream.write_all(wire.as_bytes()).await;
        let _ = stream.flush().await;
        return (status_code, redacted_resp_headers, Vec::new(), 0);
    }

    let mut preview_buf = Vec::new();
    let mut buffered = Vec::new();
    let mut streaming = false;
    let mut total_bytes = 0usize;

    while let Ok(Some(chunk)) = res.chunk().await {
        total_bytes = total_bytes.saturating_add(chunk.len());
        if preview_buf.len() < MAX_PREVIEW_BYTES {
            let need = MAX_PREVIEW_BYTES - preview_buf.len();
            preview_buf.extend_from_slice(&chunk[..chunk.len().min(need)]);
        }
        if !streaming {
            if buffered.len().saturating_add(chunk.len()) <= PROXY_BUFFERED_LIMIT {
                buffered.extend_from_slice(&chunk);
            } else {
                streaming = true;
                wire.push_str("Connection: close\r\n\r\n");
                if stream.write_all(wire.as_bytes()).await.is_err() {
                    break;
                }
                if !buffered.is_empty() && stream.write_all(&buffered).await.is_err() {
                    break;
                }
                buffered.clear();
                buffered.shrink_to_fit();
                if stream.write_all(&chunk).await.is_err() {
                    break;
                }
            }
        } else if stream.write_all(&chunk).await.is_err() {
            break;
        }
    }

    if !streaming {
        wire.push_str(&format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n",
            buffered.len()
        ));
        let _ = stream.write_all(wire.as_bytes()).await;
        if !buffered.is_empty() {
            let _ = stream.write_all(&buffered).await;
        }
    }
    let _ = stream.flush().await;

    (status_code, redacted_resp_headers, preview_buf, total_bytes)
}

async fn pump_with_idle<R, W>(reader: &mut R, writer: &mut W, idle: Duration) -> u64
where
    R: AsyncReadExt + Unpin,
    W: AsyncWriteExt + Unpin,
{
    let mut buf = [0u8; 16 * 1024];
    let mut total = 0u64;
    loop {
        let Ok(Ok(n)) = tokio::time::timeout(idle, reader.read(&mut buf)).await else {
            break;
        };
        if n == 0 {
            break;
        }
        if tokio::time::timeout(idle, writer.write_all(&buf[..n])).await.is_err() {
            break;
        }
        total = total.saturating_add(n as u64);
    }
    let _ = writer.shutdown().await;
    total
}

async fn copy_bidirectional_idle(
    client: &mut TcpStream,
    upstream: &mut TcpStream,
    idle: Duration,
) -> (u64, u64) {
    let (mut cr, mut cw) = client.split();
    let (mut ur, mut uw) = upstream.split();
    tokio::join!(
        pump_with_idle(&mut cr, &mut uw, idle),
        pump_with_idle(&mut ur, &mut cw, idle),
    )
}
