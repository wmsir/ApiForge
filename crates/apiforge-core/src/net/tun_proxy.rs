use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};
use tokio_rustls::TlsAcceptor;

use crate::error::ApiForgeError;
use crate::net::proxy_http::{extract_request_host, is_host_excluded, read_http_request, ReadHttpOutcome};
use crate::net::proxy_pipeline::execute_http_pipeline;
use crate::net::proxy_process::lookup_client_process;
use crate::net::proxy_tunnel::{write_simple_response, ProxyContext};
use crate::net::redact::sanitize_header_value;

const MAX_TRANSPARENT_CONNS: usize = 64;
const PEEK_TIMEOUT: Duration = Duration::from_secs(5);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

fn default_tp_port() -> u16 { 18899 }
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransparentProxyConfig {
    #[serde(default = "default_tp_port")]
    pub listen_port: u16,
    #[serde(default)]
    pub include_processes: Vec<String>,
    #[serde(default)]
    pub exclude_hosts: Vec<String>,
    #[serde(default = "default_true")]
    pub mitm_enabled: bool,
}

impl Default for TransparentProxyConfig {
    fn default() -> Self { Self { listen_port: default_tp_port(), include_processes: Vec::new(), exclude_hosts: Vec::new(), mitm_enabled: true } }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransparentProxyStatus {
    pub running: bool, pub listen_port: u16, pub active_connections: u64, pub intercepted_count: u64,
    pub platform: String, pub elevated: bool, pub route_setup_script: String,
    pub route_teardown_script: String, pub include_processes: Vec<String>,
}

struct TransparentHandle {
    listen_port: u16, include_processes: Vec<String>, exclude_hosts: Vec<String>,
    active_connections: Arc<AtomicU64>, intercepted_count: Arc<AtomicU64>, shutdown_tx: watch::Sender<bool>,
}

#[derive(Default)]
pub struct TransparentProxyService { inner: Mutex<Option<TransparentHandle>> }

struct ActiveConnGuard(Arc<AtomicU64>);
impl Drop for ActiveConnGuard { fn drop(&mut self) { self.0.fetch_sub(1, Ordering::Relaxed); } }

/// Extracts the Server Name Indication (SNI, extension `0x0000`) from raw TLS ClientHello bytes.
pub fn extract_tls_sni(data: &[u8]) -> Option<String> {
    if data.len() < 9 || data[0] != 0x16 || data[1] != 0x03 { return None; }
    let rec = &data[5..data.len().min(5usize.saturating_add(usize::from(u16::from_be_bytes([data[3], data[4]]))))];
    if rec.len() < 4 || rec[0] != 0x01 { return None; }
    let hs_len = (usize::from(rec[1]) << 16) | (usize::from(rec[2]) << 8) | usize::from(rec[3]);
    let body = &rec[4..rec.len().min(4usize.saturating_add(hs_len))];
    let mut pos = 34usize.checked_add(1 + usize::from(*body.get(34)?))?;
    let cs_b = body.get(pos..pos.checked_add(2)?)?;
    pos = pos.checked_add(2 + usize::from(u16::from_be_bytes([cs_b[0], cs_b[1]])))?;
    pos = pos.checked_add(1 + usize::from(*body.get(pos)?))?;
    let ext_b = body.get(pos..pos.checked_add(2)?)?;
    pos += 2;
    let ext_end = pos.saturating_add(usize::from(u16::from_be_bytes([ext_b[0], ext_b[1]]))).min(body.len());
    while pos + 4 <= ext_end {
        let (ext_type, ext_len) = (u16::from_be_bytes([body[pos], body[pos + 1]]), usize::from(u16::from_be_bytes([body[pos + 2], body[pos + 3]])));
        pos += 4;
        if pos.saturating_add(ext_len) > ext_end { break; }
        if ext_type == 0x0000 {
            let ext = &body[pos..pos + ext_len];
            if ext.len() < 2 { return None; }
            let (end, mut p) = ((2 + usize::from(u16::from_be_bytes([ext[0], ext[1]]))).min(ext.len()), 2);
            while p + 3 <= end {
                let (nt, nl) = (ext[p], usize::from(u16::from_be_bytes([ext[p + 1], ext[p + 2]])));
                p += 3;
                if p + nl > end { break; }
                if nt == 0x00 {
                    let host = std::str::from_utf8(&ext[p..p + nl]).ok()?.trim();
                    let ok = !host.is_empty() && !host.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '/' | '\\' | '@'));
                    return ok.then(|| host.to_string());
                }
                p += nl;
            }
        }
        pos += ext_len;
    }
    None
}

fn sanitize_script_host(raw: &str) -> String {
    raw.trim().chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '*' | ':')).collect()
}

fn current_platform() -> &'static str {
    #[cfg(target_os = "windows")] { "windows" }
    #[cfg(target_os = "macos")] { "macos" }
    #[cfg(target_env = "ohos")] { "harmonyos" }
    #[cfg(target_os = "android")] { "android" }
    #[cfg(target_os = "ios")] { "ios" }
    #[cfg(all(target_os = "linux", not(target_env = "ohos")))] { "linux" }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux", target_os = "android", target_os = "ios", target_env = "ohos")))] { "unknown" }
}

fn is_elevated() -> bool {
    #[cfg(target_os = "windows")]
    {
        use std::{os::windows::process::CommandExt, process::Command, sync::OnceLock};
        static EL: OnceLock<bool> = OnceLock::new();
        *EL.get_or_init(|| Command::new("net").arg("session").creation_flags(0x0800_0000).output().map(|o| o.status.success()).unwrap_or(false))
    }
    #[cfg(all(unix, not(any(target_os = "android", target_os = "ios", target_env = "ohos"))))]
    {
        use std::{process::Command, sync::OnceLock};
        static EL: OnceLock<bool> = OnceLock::new();
        *EL.get_or_init(|| Command::new("id").arg("-u").output().map(|o| String::from_utf8_lossy(&o.stdout).trim() == "0").unwrap_or(false))
    }
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos", not(any(target_os = "windows", unix))))]
    { false }
}

fn scripts_for_platform(platform: &str, listen_port: u16, exclude_hosts: &[String]) -> (String, String) {
    let port = if listen_port == 0 { default_tp_port() } else { listen_port };
    let clean: Vec<String> = exclude_hosts.iter().map(|h| sanitize_script_host(h)).filter(|h| !h.is_empty()).collect();
    let excl = if clean.is_empty() { "none".to_string() } else { clean.join(", ") };
    match platform {
        "windows" => (
            format!("# Run in Administrator PowerShell (excluded inside proxy: {excl})\nnetsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=443 connectaddress=127.0.0.1 connectport={port}\nnetsh interface portproxy add v4tov4 listenaddress=127.0.0.1 listenport=80 connectaddress=127.0.0.1 connectport={port}\n# Optional WinTun route guide: route target subnets via WinTun adapter to 127.0.0.1:{port}\nnetsh interface portproxy show v4tov4"),
            "# Run in Administrator PowerShell\nnetsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=443\nnetsh interface portproxy delete v4tov4 listenaddress=127.0.0.1 listenport=80\nnetsh interface portproxy show v4tov4".into(),
        ),
        "macos" => (
            format!("# Run with sudo on macOS (excluded inside proxy: {excl})\ncat <<'EOF' | sudo pfctl -a com.apiforge.transparent -f -\nrdr pass on lo0 inet proto tcp from any to any port 443 -> 127.0.0.1 port {port}\nrdr pass on lo0 inet proto tcp from any to any port 80 -> 127.0.0.1 port {port}\nEOF\nsudo pfctl -e"),
            "# Flush ApiForge pfctl anchor\nsudo pfctl -a com.apiforge.transparent -F all".into(),
        ),
        "linux" => (
            format!("# Run with sudo on Linux (excluded inside proxy: {excl})\nsudo iptables -t nat -A OUTPUT -o lo -j RETURN\nsudo iptables -t nat -A OUTPUT -p tcp --dport 443 -j REDIRECT --to-ports {port}\nsudo iptables -t nat -A OUTPUT -p tcp --dport 80 -j REDIRECT --to-ports {port}"),
            format!("# Cleanup ApiForge iptables NAT rules\nsudo iptables -t nat -D OUTPUT -p tcp --dport 443 -j REDIRECT --to-ports {port}\nsudo iptables -t nat -D OUTPUT -p tcp --dport 80 -j REDIRECT --to-ports {port}\nsudo iptables -t nat -D OUTPUT -o lo -j RETURN"),
        ),
        _ => (format!("# Platform ({platform}): configure Wi-Fi HTTP proxy or PAC on port {port}."), "# Remove Wi-Fi HTTP proxy or PAC profile.".into()),
    }
}

/// Generates OS-specific transparent TCP redirection setup and teardown scripts.
pub fn build_os_transparent_scripts(listen_port: u16, exclude_hosts: &[String]) -> (String, String) {
    scripts_for_platform(current_platform(), listen_port, exclude_hosts)
}

fn process_matches_filter(process_name: &str, include_processes: &[String]) -> bool {
    let active: Vec<String> = include_processes.iter().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()).collect();
    if active.is_empty() { return true; }
    let proc_low = process_name.trim().to_ascii_lowercase();
    !proc_low.is_empty() && active.iter().any(|f| proc_low.contains(f.as_str()))
}

impl TransparentProxyService {
    #[allow(private_interfaces)]
    pub async fn start(&self, cfg: TransparentProxyConfig, ctx: Arc<ProxyContext>) -> Result<TransparentProxyStatus, ApiForgeError> {
        self.stop();
        let listener = TcpListener::bind(("127.0.0.1", cfg.listen_port)).await
            .map_err(|e| ApiForgeError::Server(format!("transparent proxy bind 127.0.0.1:{} failed: {e}", cfg.listen_port)))?;
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(cfg.listen_port);
        if cfg.mitm_enabled { let _ = ctx.ca.ca_info(actual_port); }
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let (active_connections, intercepted_count) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0)));
        let (conn_limit, cfg_arc) = (Arc::new(Semaphore::new(MAX_TRANSPARENT_CONNS)), Arc::new(cfg.clone()));
        let (act_bg, int_bg) = (Arc::clone(&active_connections), Arc::clone(&intercepted_count));
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => { if *shutdown_rx.borrow() { break; } }
                    accepted = listener.accept() => match accepted {
                        Ok((stream, peer_addr)) => {
                            let Ok(permit) = Arc::clone(&conn_limit).try_acquire_owned() else { drop(stream); continue; };
                            let (c_cfg, c_ctx, c_act, c_int) = (Arc::clone(&cfg_arc), Arc::clone(&ctx), Arc::clone(&act_bg), Arc::clone(&int_bg));
                            tokio::spawn(async move {
                                let _permit = permit;
                                c_act.fetch_add(1, Ordering::Relaxed);
                                let _guard = ActiveConnGuard(c_act);
                                handle_transparent_conn(stream, peer_addr, c_cfg, c_ctx, c_int).await;
                            });
                        }
                        Err(_) => break,
                    }
                }
            }
        });
        if let Ok(mut guard) = self.inner.lock() {
            *guard = Some(TransparentHandle { listen_port: actual_port, include_processes: cfg.include_processes, exclude_hosts: cfg.exclude_hosts, active_connections, intercepted_count, shutdown_tx });
        }
        Ok(self.status())
    }

    pub fn stop(&self) -> TransparentProxyStatus {
        if let Some(h) = self.inner.lock().ok().and_then(|mut g| g.take()) { let _ = h.shutdown_tx.send(true); }
        self.status()
    }

    pub fn status(&self) -> TransparentProxyStatus {
        let (running, listen_port, active_connections, intercepted_count, include_processes, exclude_hosts) = self
            .inner.lock().ok()
            .and_then(|g| g.as_ref().map(|h| (true, h.listen_port, h.active_connections.load(Ordering::Relaxed), h.intercepted_count.load(Ordering::Relaxed), h.include_processes.clone(), h.exclude_hosts.clone())))
            .unwrap_or_else(|| (false, default_tp_port(), 0, 0, Vec::new(), Vec::new()));
        let (route_setup_script, route_teardown_script) = build_os_transparent_scripts(listen_port, &exclude_hosts);
        TransparentProxyStatus { running, listen_port, active_connections, intercepted_count, platform: current_platform().into(), elevated: is_elevated(), route_setup_script, route_teardown_script, include_processes }
    }
}

async fn handle_transparent_conn(
    mut stream: TcpStream, peer_addr: SocketAddr, cfg: Arc<TransparentProxyConfig>,
    ctx: Arc<ProxyContext>, intercepted: Arc<AtomicU64>,
) {
    let process_name = if peer_addr.ip().is_loopback() {
        let port = peer_addr.port();
        tokio::task::spawn_blocking(move || lookup_client_process(port)).await.unwrap_or_default()
    } else { peer_addr.ip().to_string() };
    let allow_intercept = process_matches_filter(&process_name, &cfg.include_processes);
    let mut peek_buf = [0u8; 2048];
    let Ok(Ok(n)) = tokio::time::timeout(PEEK_TIMEOUT, stream.peek(&mut peek_buf)).await else { return; };
    if n == 0 { return; }

    if peek_buf[0] == 0x16 {
        let Some(sni) = extract_tls_sni(&peek_buf[..n]) else { return; };
        let excluded = ctx.is_excluded(&sni) || is_host_excluded(&sni, &cfg.exclude_hosts);
        let mitm_cfg = (allow_intercept && cfg.mitm_enabled && !excluded).then(|| ctx.ca.server_config_for_host(&sni).ok()).flatten();
        if let Some(server_cfg) = mitm_cfg {
            let Ok(mut tls_stream) = TlsAcceptor::from(server_cfg).accept(stream).await else { return; };
            intercepted.fetch_add(1, Ordering::Relaxed);
            if tls_stream.get_ref().1.alpn_protocol() == Some(b"h2") {
                crate::net::proxy_h2::serve_mitm_h2_stream(tls_stream, sni, 443, process_name, ctx).await;
                return;
            }
            dispatch_transparent_http(&mut tls_stream, "https", Some(&sni), process_name, ctx, None).await;
            return;
        }
        if matches!(sni.as_str(), "localhost" | "127.0.0.1" | "::1") { return; }
        if let Ok(Ok(mut up)) = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(format!("{sni}:443"))).await {
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut up).await;
        }
        return;
    }
    dispatch_transparent_http(&mut stream, "http", None, process_name, ctx, Some(&intercepted)).await;
}

async fn dispatch_transparent_http<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
    stream: &mut S, scheme: &str, sni_host: Option<&str>, process_name: String, ctx: Arc<ProxyContext>, counter: Option<&AtomicU64>,
) {
    match read_http_request(stream).await {
        ReadHttpOutcome::Request(req) => {
            if let Some(c) = counter { c.fetch_add(1, Ordering::Relaxed); }
            let host = sni_host.map(ToString::to_string).unwrap_or_else(|| {
                req.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("host"))
                    .map(|(_, v)| sanitize_header_value(v)).filter(|v| !v.is_empty())
                    .unwrap_or_else(|| extract_request_host(&req.target, &req.headers))
            });
            let url = if req.target.starts_with("http://") || req.target.starts_with("https://") { req.target.clone() } else { format!("{scheme}://{host}{}", req.target) };
            execute_http_pipeline(stream, req, url, "transparent-mitm", false, process_name, ctx).await;
        }
        ReadHttpOutcome::PayloadTooLarge => write_simple_response(stream, 413, "Payload Too Large", "Request payload exceeds ApiForge 4 MiB proxy limit.").await,
        ReadHttpOutcome::BadRequest(msg) => write_simple_response(stream, 400, "Bad Request", msg).await,
        ReadHttpOutcome::Eof => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn build_tls_client_hello(host: &str) -> Vec<u8> {
        let (hb, el) = (host.as_bytes(), (host.len() + 3) as u16);
        let mut ext = vec![0, 0]; ext.extend_from_slice(&(el + 2).to_be_bytes());
        ext.extend_from_slice(&el.to_be_bytes()); ext.push(0); ext.extend_from_slice(&(hb.len() as u16).to_be_bytes()); ext.extend_from_slice(hb);
        let mut body = vec![0x03, 0x03]; body.extend_from_slice(&[0xab; 32]);
        body.extend_from_slice(&[0x00, 0x00, 0x02, 0x13, 0x01, 0x01, 0x00]); body.extend_from_slice(&(ext.len() as u16).to_be_bytes()); body.extend_from_slice(&ext);
        let bl = body.len();
        let mut hs = vec![0x01, ((bl >> 16) & 0xff) as u8, ((bl >> 8) & 0xff) as u8, (bl & 0xff) as u8]; hs.extend_from_slice(&body);
        let mut rec = vec![0x16, 0x03, 0x01]; rec.extend_from_slice(&(hs.len() as u16).to_be_bytes()); rec.extend_from_slice(&hs); rec
    }

    #[test]
    fn extracts_sni_and_builds_os_scripts() {
        let rec = build_tls_client_hello("payments.example.com");
        assert_eq!((extract_tls_sni(&rec).as_deref(), extract_tls_sni(b"GET / HTTP/1.1\r\nHost: a\r\n\r\n"), extract_tls_sni(&rec[..10])), (Some("payments.example.com"), None, None));
        let excludes = vec!["*.apple.com".into(), "bad;rm -rf /".into()];
        let (win_up, win_dn) = scripts_for_platform("windows", 18899, &excludes);
        assert!(win_up.contains("netsh interface portproxy add") && !win_up.contains(';') && win_dn.contains("delete"));
        let (mac_up, mac_dn) = scripts_for_platform("macos", 18899, &excludes);
        assert!(mac_up.contains("pfctl") && mac_up.contains("18899") && mac_dn.contains("-F all"));
        let (lin_up, lin_dn) = scripts_for_platform("linux", 18899, &excludes);
        assert!(lin_up.contains("iptables -t nat -A OUTPUT -p tcp --dport 443 -j REDIRECT --to-ports 18899") && lin_dn.contains("-D OUTPUT"));
        let (c_up, c_dn) = build_os_transparent_scripts(18899, &excludes);
        assert!(!c_up.is_empty() && !c_dn.is_empty() && process_matches_filter("chrome.exe", &["Chrome".into()]));
    }
}
