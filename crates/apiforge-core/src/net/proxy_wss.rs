use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use rustls::{ClientConfig, RootCertStore};
use rustls_pki_types::ServerName;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, ProxyTrafficEntry};
use crate::net::proxy_http::ParsedHttpRequest;
use crate::net::proxy_tunnel::{write_simple_response, ProxyContext};
use crate::net::proxy_ws_capture::{relay_and_capture_websocket, CapturedWsFrame};
use crate::net::redact::{
    now_ms, redact_header_value, redact_url_query, sanitize_header_name, sanitize_header_value,
};

const WS_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const WS_HEAD_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_WS_HEAD_BYTES: usize = 64 * 1024;

struct WsUpgradeMeta {
    method: String, req_headers: Vec<KeyValueItem>, full_url: String, req_host: String,
    process_name: String, excluded: bool, started: Instant, use_tls: bool,
}

struct PrefixedStream<S> { prefix: Vec<u8>, pos: usize, inner: S }

impl<S: AsyncRead + Unpin> AsyncRead for PrefixedStream<S> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        if self.pos < self.prefix.len() {
            let take = buf.remaining().min(self.prefix.len() - self.pos);
            buf.put_slice(&self.prefix[self.pos..self.pos + take]);
            self.pos += take;
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for PrefixedStream<S> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, d: &[u8]) -> Poll<std::io::Result<usize>> { Pin::new(&mut self.inner).poll_write(cx, d) }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> { Pin::new(&mut self.inner).poll_flush(cx) }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> { Pin::new(&mut self.inner).poll_shutdown(cx) }
}

fn build_wss_tls_config() -> Result<Arc<ClientConfig>, ApiForgeError> {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut cfg = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| ApiForgeError::Stream(format!("WSS TLS setup failed: {e}")))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(Arc::new(cfg))
}

fn redact_headers(headers: &[(String, String)]) -> Vec<KeyValueItem> {
    headers.iter().filter_map(|(k, v)| {
        let key = sanitize_header_name(k);
        (!key.is_empty()).then(|| KeyValueItem { value: redact_header_value(&key, &sanitize_header_value(v)), key, enabled: true })
    }).collect()
}

fn build_upgrade_wire(req: &ParsedHttpRequest, parsed: &url::Url, req_host: &str, use_tls: bool) -> Vec<u8> {
    let path_q = match parsed.query() { Some(q) => format!("{}?{q}", parsed.path()), None => parsed.path().into() };
    let mut wire = format!("{} {path_q} HTTP/1.1\r\n", sanitize_header_value(&req.method));
    let mut has_host = false;
    for (raw_k, raw_v) in &req.headers {
        let k = sanitize_header_name(raw_k);
        if k.is_empty() || k.eq_ignore_ascii_case("proxy-connection") { continue; }
        if k.eq_ignore_ascii_case("host") { has_host = true; }
        wire.push_str(&format!("{k}: {}\r\n", sanitize_header_value(raw_v)));
    }
    if !has_host {
        let host = parsed.host_str().unwrap_or(req_host);
        let def_port = if use_tls { 443 } else { 80 };
        let auth = match parsed.port().filter(|&p| p != def_port) { Some(p) => format!("{host}:{p}"), None => host.into() };
        wire.push_str(&format!("Host: {}\r\n", sanitize_header_value(&auth)));
    }
    wire.push_str("\r\n");
    wire.into_bytes()
}

async fn read_http_response_head<U: AsyncRead + Unpin>(upstream: &mut U) -> Result<(Vec<u8>, Vec<u8>), &'static str> {
    let (mut raw, mut buf) = (Vec::with_capacity(1024), [0u8; 4096]);
    let head_end = loop {
        let Ok(Ok(n)) = tokio::time::timeout(WS_HEAD_TIMEOUT, upstream.read(&mut buf)).await else {
            return Err("Timed out reading WebSocket upgrade response");
        };
        if n == 0 { return Err("Upstream closed before completing WebSocket handshake"); }
        raw.extend_from_slice(&buf[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") { break pos; }
        if raw.len() > MAX_WS_HEAD_BYTES { return Err("WebSocket upgrade response header block too large"); }
    };
    let leftover = raw.split_off(head_end + 4);
    Ok((raw, leftover))
}

fn parse_response_head(head_bytes: &[u8]) -> (u16, Vec<KeyValueItem>) {
    let text = String::from_utf8_lossy(head_bytes);
    let mut lines = text.split("\r\n");
    let status = lines.next().and_then(|l| l.split_whitespace().nth(1)).and_then(|s| s.parse().ok()).unwrap_or(502);
    let hdrs = lines.filter_map(|line| {
        let (rk, rv) = line.split_once(':')?;
        let key = sanitize_header_name(rk);
        (!key.is_empty()).then(|| KeyValueItem { value: redact_header_value(&key, &sanitize_header_value(rv)), key, enabled: true })
    }).collect();
    (status, hdrs)
}

async fn run_ws_upgrade_over<S, U>(stream: &mut S, mut upstream: U, wire: &[u8], meta: WsUpgradeMeta, ctx: Arc<ProxyContext>)
where
    S: AsyncRead + AsyncWrite + Unpin,
    U: AsyncRead + AsyncWrite + Unpin,
{
    if upstream.write_all(wire).await.is_err() || upstream.flush().await.is_err() {
        write_simple_response(stream, 502, "Bad Gateway", "WebSocket upstream request write failed").await;
        return;
    }
    let (head_bytes, leftover) = match read_http_response_head(&mut upstream).await {
        Ok(parts) => parts,
        Err(msg) => { write_simple_response(stream, 502, "Bad Gateway", msg).await; return; }
    };
    let (status, resp_headers) = parse_response_head(&head_bytes);
    if stream.write_all(&head_bytes).await.is_err() || stream.flush().await.is_err() { return; }
    let (size_bytes, preview, ws_frames): (usize, String, Vec<CapturedWsFrame>) = if status == 101 {
        let mut prefixed = PrefixedStream { prefix: leftover, pos: 0, inner: upstream };
        let (tx, rx, frames) = relay_and_capture_websocket(stream, &mut prefixed).await;
        (tx.saturating_add(rx) as usize, format!("WebSocket session ({} frames, tx {tx} B, rx {rx} B)", frames.len()), frames)
    } else {
        if !leftover.is_empty() { let _ = stream.write_all(&leftover).await; let _ = stream.flush().await; }
        (leftover.len(), String::from_utf8_lossy(&leftover).into_owned(), Vec::new())
    };
    if !meta.excluded {
        let content_type = resp_headers.iter().find(|h| h.key.eq_ignore_ascii_case("content-type"))
            .map(|h| h.value.split(';').next().unwrap_or("").trim().to_string()).unwrap_or_default();
        ctx.record(ProxyTrafficEntry {
            id: uuid::Uuid::new_v4().to_string(), timestamp_ms: now_ms(), method: meta.method,
            url: redact_url_query(&meta.full_url), status, duration_ms: meta.started.elapsed().as_millis() as u64,
            request_headers: meta.req_headers, response_headers: resp_headers, request_body_preview: String::new(),
            response_body_preview: preview, size_bytes,
            protocol: if meta.use_tls { "wss-mitm" } else { "ws" }.to_string(),
            host: meta.req_host, content_type, tags: vec!["websocket".into()],
            process_name: meta.process_name, ws_frames,
        });
    }
}

/// Handles plaintext (`ws://`) and TLS-MITM (`wss://`) HTTP WebSocket upgrades with live frame capture.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn handle_ws_or_wss_upgrade<S>(
    stream: &mut S, req: ParsedHttpRequest, full_url: String, req_host: String,
    process_name: String, excluded: bool, started: Instant, use_tls: bool, ctx: Arc<ProxyContext>,
) where S: AsyncRead + AsyncWrite + Unpin {
    let Ok(parsed) = url::Url::parse(&full_url) else {
        write_simple_response(stream, 400, "Bad Request", "Invalid WebSocket URL").await; return;
    };
    let connect_host = parsed.host_str().unwrap_or(&req_host).trim_start_matches('[').trim_end_matches(']').to_string();
    let port = parsed.port().unwrap_or(if use_tls { 443 } else { 80 });
    let Ok(Ok(tcp)) = tokio::time::timeout(WS_CONNECT_TIMEOUT, TcpStream::connect((connect_host.as_str(), port))).await else {
        write_simple_response(stream, 502, "Bad Gateway", "WebSocket upstream connect failed").await; return;
    };
    let wire = build_upgrade_wire(&req, &parsed, &req_host, use_tls);
    let meta = WsUpgradeMeta {
        method: req.method, req_headers: redact_headers(&req.headers),
        full_url, req_host, process_name, excluded, started, use_tls,
    };
    if !use_tls { run_ws_upgrade_over(stream, tcp, &wire, meta, ctx).await; return; }
    let (Ok(tls_cfg), Ok(sni)) = (build_wss_tls_config(), ServerName::try_from(connect_host)) else {
        write_simple_response(stream, 502, "Bad Gateway", "WSS TLS configuration failed").await; return;
    };
    let Ok(Ok(tls_stream)) = tokio::time::timeout(WS_CONNECT_TIMEOUT, TlsConnector::from(tls_cfg).connect(sni, tcp)).await else {
        write_simple_response(stream, 502, "Bad Gateway", "WSS upstream TLS handshake failed").await; return;
    };
    run_ws_upgrade_over(stream, tls_stream, &wire, meta, ctx).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::{Mutex, RwLock};
    use tokio::net::TcpListener;
    use crate::models_proxy::ProxyRulesBundle;
    use crate::net::{proxy_breakpoint::BreakpointManager, proxy_ca::ProxyCaManager, proxy_script::ProxyScriptManager};

    fn ws_text(text: &str, mask: Option<[u8; 4]>) -> Vec<u8> {
        let p = text.as_bytes();
        let mut out = vec![0x81, (if mask.is_some() { 0x80 } else { 0 }) | (p.len() as u8)];
        if let Some(k) = mask { out.extend_from_slice(&k); for (i, &b) in p.iter().enumerate() { out.push(b ^ k[i % 4]); } }
        else { out.extend_from_slice(p); }
        out
    }

    #[tokio::test]
    async fn upgrades_ws_over_loopback_and_captures_bidirectional_frames() {
        assert!(build_wss_tls_config().is_ok());
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (c_frame, s_frame) = (ws_text("ping-from-client", Some([0x12, 0x34, 0x56, 0x78])), ws_text("pong-from-server", None));
        let (cf_len, s_srv) = (c_frame.len(), s_frame.clone());

        let srv = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.expect("accept");
            let mut head = [0u8; 1024];
            let n = sock.read(&mut head).await.expect("read req");
            assert!(String::from_utf8_lossy(&head[..n]).contains("GET /chat?v=1 HTTP/1.1"));
            let mut resp = b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ok=\r\n\r\n".to_vec();
            resp.extend_from_slice(&s_srv);
            sock.write_all(&resp).await.expect("write 101+frame");
            let mut recv = vec![0u8; cf_len];
            sock.read_exact(&mut recv).await.expect("read client frame");
            let _ = sock.shutdown().await;
        });

        let tmp = tempfile::tempdir().expect("tmp");
        let entries = Arc::new(Mutex::new(VecDeque::new()));
        let ctx = Arc::new(ProxyContext {
            client: reqwest::Client::new(), entries: Arc::clone(&entries),
            exclude_hosts: Arc::new(RwLock::new(Vec::new())), rules: Arc::new(RwLock::new(ProxyRulesBundle::default())),
            ca: Arc::new(ProxyCaManager::new(Some(tmp.path().to_path_buf()))),
            breakpoints: Arc::new(BreakpointManager::default()), scripts: Arc::new(ProxyScriptManager::default()),
            client_certs: Arc::new(RwLock::new(Vec::new())), socks_auth: Arc::new(RwLock::new(Default::default())),
            dns_hosts: Arc::new(Default::default()),
            map_rules: Arc::new(Default::default()),
            mitm_enabled: false, callback: Arc::new(|_| {}),
        });
        let (mut client, mut proxy_side) = tokio::io::duplex(8192);
        let req = ParsedHttpRequest {
            method: "GET".into(), target: "/chat?v=1".into(), body: Vec::new(),
            headers: vec![("Host".into(), format!("127.0.0.1:{port}")), ("Upgrade".into(), "websocket".into()), ("Connection".into(), "Upgrade".into())],
        };
        let url = format!("http://127.0.0.1:{port}/chat?v=1");
        let proxy_task = tokio::spawn(async move {
            handle_ws_or_wss_upgrade(&mut proxy_side, req, url, "127.0.0.1".into(), "test".into(), false, Instant::now(), false, ctx).await;
        });

        let (head, mut got_s) = read_http_response_head(&mut client).await.expect("client read 101");
        assert!(String::from_utf8_lossy(&head).starts_with("HTTP/1.1 101"));
        client.write_all(&c_frame).await.expect("client send frame");
        while got_s.len() < s_frame.len() {
            let mut b = [0u8; 64];
            let n = client.read(&mut b).await.expect("read server frame");
            if n == 0 { break; }
            got_s.extend_from_slice(&b[..n]);
        }
        assert_eq!(got_s, s_frame);
        drop(client);
        let _ = tokio::join!(proxy_task, srv);

        let recorded = entries.lock().expect("lock");
        assert_eq!((recorded.len(), recorded[0].protocol.as_str(), recorded[0].status), (1, "ws", 101));
        assert_eq!(recorded[0].tags, vec!["websocket".to_string()]);
        assert!(recorded[0].ws_frames.iter().any(|f| f.direction == "client" && f.payload == "ping-from-client"));
        assert!(recorded[0].ws_frames.iter().any(|f| f.direction == "server" && f.payload == "pong-from-server"));
    }
}
