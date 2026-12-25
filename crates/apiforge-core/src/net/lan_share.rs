use std::net::{IpAddr, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Semaphore};
use tokio::task::JoinHandle;

use crate::error::ApiForgeError;

const MAX_LAN_CONNS: usize = 64;
const MAX_REQ_BYTES: usize = 16 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanShareStatus {
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub local_url: String,
    pub title: String,
    pub hits: u64,
}

struct LanShareState {
    html: Vec<u8>,
    collection_json: Vec<u8>,
    hits: Arc<AtomicU64>,
}

struct LanShareHandle {
    port: u16,
    url: String,
    local_url: String,
    title: String,
    hits: Arc<AtomicU64>,
    shutdown_tx: Option<oneshot::Sender<()>>,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct LanShareService {
    inner: Mutex<Option<LanShareHandle>>,
}

fn stopped_status() -> LanShareStatus {
    LanShareStatus { running: false, port: 0, url: String::new(), local_url: String::new(), title: String::new(), hits: 0 }
}

fn detect_lan_ipv4() -> String {
    let ip = UdpSocket::bind("0.0.0.0:0")
        .ok()
        .and_then(|s| s.connect("8.8.8.8:80").ok().and_then(|()| s.local_addr().ok()))
        .map(|a| a.ip());
    match ip {
        Some(IpAddr::V4(v4)) if !v4.is_loopback() && !v4.is_unspecified() => v4.to_string(),
        _ => "127.0.0.1".to_string(),
    }
}

async fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    extra_headers: &str,
    body: &[u8],
    head_only: bool,
) {
    let header = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n{extra_headers}Connection: close\r\n\r\n",
        body.len()
    );
    if tokio::time::timeout(IO_TIMEOUT, stream.write_all(header.as_bytes())).await.is_err() {
        return;
    }
    if !head_only && !body.is_empty() {
        let _ = tokio::time::timeout(IO_TIMEOUT, stream.write_all(body)).await;
    }
    let _ = tokio::time::timeout(IO_TIMEOUT, stream.flush()).await;
    let _ = stream.shutdown().await;
}

async fn handle_conn(mut stream: TcpStream, state: Arc<LanShareState>) {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while buf.len() < MAX_REQ_BYTES {
        match tokio::time::timeout(IO_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(n)) => {
                let remain = MAX_REQ_BYTES - buf.len();
                buf.extend_from_slice(&chunk[..n.min(remain)]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") { break; }
            }
        }
    }
    if buf.is_empty() { return; }
    let req_text = String::from_utf8_lossy(&buf);
    let mut parts = req_text.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/").split('?').next().unwrap_or("/");
    if method != "GET" && method != "HEAD" {
        write_response(&mut stream, "405 Method Not Allowed", "text/plain; charset=utf-8", "", b"Method Not Allowed", false).await;
        return;
    }
    let head = method == "HEAD";
    match path {
        "/" | "/index.html" => {
            if !head { state.hits.fetch_add(1, Ordering::Relaxed); }
            write_response(&mut stream, "200 OK", "text/html; charset=utf-8", "", &state.html, head).await;
        }
        "/collection.json" => {
            write_response(&mut stream, "200 OK", "application/json; charset=utf-8", "Access-Control-Allow-Origin: *\r\n", &state.collection_json, head).await;
        }
        "/health" => {
            write_response(&mut stream, "200 OK", "application/json; charset=utf-8", "", br#"{"ok":true,"service":"apiforge-lan-docs"}"#, head).await;
        }
        _ => {
            write_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", "", b"Not Found", head).await;
        }
    }
}

impl LanShareService {
    fn take_handle(&self) -> Option<LanShareHandle> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    fn store_handle(&self, handle: LanShareHandle) {
        *self.inner.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);
    }

    /// Starts the lightweight LAN documentation and collection HTTP server on `0.0.0.0:<port>`.
    pub async fn start(
        &self,
        port: u16,
        title: String,
        html: String,
        collection_json: String,
    ) -> Result<LanShareStatus, ApiForgeError> {
        if let Some(mut prev) = self.take_handle() {
            if let Some(tx) = prev.shutdown_tx.take() { let _ = tx.send(()); }
            let _ = tokio::time::timeout(Duration::from_secs(1), prev.task).await;
        }
        let listener = TcpListener::bind(("0.0.0.0", port))
            .await
            .map_err(|e| ApiForgeError::Server(format!("failed to bind LAN share port {port}: {e}")))?;
        let actual_port = listener
            .local_addr()
            .map_err(|e| ApiForgeError::Server(format!("failed to inspect LAN share port: {e}")))?
            .port();
        let url = format!("http://{}:{actual_port}", detect_lan_ipv4());
        let local_url = format!("http://127.0.0.1:{actual_port}");
        let hits = Arc::new(AtomicU64::new(0));
        let shared = Arc::new(LanShareState { html: html.into_bytes(), collection_json: collection_json.into_bytes(), hits: Arc::clone(&hits) });
        let sem = Arc::new(Semaphore::new(MAX_LAN_CONNS));
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();

        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = &mut shutdown_rx => break,
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { continue; };
                        let Ok(permit) = Arc::clone(&sem).try_acquire_owned() else { continue; };
                        let st = Arc::clone(&shared);
                        tokio::spawn(async move { let _permit = permit; handle_conn(stream, st).await; });
                    }
                }
            }
        });

        let status = LanShareStatus { running: true, port: actual_port, url: url.clone(), local_url: local_url.clone(), title: title.clone(), hits: 0 };
        self.store_handle(LanShareHandle { port: actual_port, url, local_url, title, hits, shutdown_tx: Some(shutdown_tx), task });
        Ok(status)
    }

    /// Stops the LAN documentation server immediately and returns the stopped status.
    pub fn stop(&self) -> LanShareStatus {
        if let Some(tx) = self.take_handle().and_then(|mut h| h.shutdown_tx.take()) {
            let _ = tx.send(());
        }
        stopped_status()
    }

    /// Returns the current LAN documentation server status and hit count.
    pub fn status(&self) -> LanShareStatus {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_ref() {
            Some(h) => LanShareStatus {
                running: true,
                port: h.port,
                url: h.url.clone(),
                local_url: h.local_url.clone(),
                title: h.title.clone(),
                hits: h.hits.load(Ordering::Relaxed),
            },
            None => stopped_status(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn http_get(port: u16, path: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
        let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
        s.write_all(req.as_bytes()).await.expect("write");
        let mut out = Vec::new();
        s.read_to_end(&mut out).await.expect("read");
        String::from_utf8_lossy(&out).into_owned()
    }

    #[tokio::test]
    async fn serves_html_collection_health_and_stops_cleanly() {
        let svc = LanShareService::default();
        assert!(!svc.status().running);
        let st = svc.start(0, "Demo Docs".into(), "<h1>ApiForge Docs</h1>".into(), r#"{"name":"Demo"}"#.into()).await.expect("start");
        assert!(st.running && st.port > 0 && st.hits == 0);
        assert_eq!(st.local_url, format!("http://127.0.0.1:{}", st.port));

        let html_res = http_get(st.port, "/").await;
        assert!(html_res.starts_with("HTTP/1.1 200 OK\r\n") && html_res.contains("<h1>ApiForge Docs</h1>"));
        assert_eq!(svc.status().hits, 1);

        let json_res = http_get(st.port, "/collection.json").await;
        assert!(json_res.contains("Access-Control-Allow-Origin: *") && json_res.contains(r#"{"name":"Demo"}"#));
        assert!(http_get(st.port, "/health").await.contains(r#"{"ok":true,"service":"apiforge-lan-docs"}"#));
        assert!(http_get(st.port, "/unknown").await.starts_with("HTTP/1.1 404 Not Found\r\n"));

        let stopped = svc.stop();
        assert!(!stopped.running && !svc.status().running);
    }
}
