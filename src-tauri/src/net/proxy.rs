use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, ProxyStatus, ProxyTrafficEntry};
use crate::net::redact::{now_ms, redact_header_value};

const MAX_BUFFER: usize = 500;
const MAX_PREVIEW_BYTES: usize = 8 * 1024;
const MAX_REQ_BYTES: usize = 4 * 1024 * 1024;

struct RunningProxy {
    port: u16,
    shutdown_tx: watch::Sender<bool>,
}

#[derive(Default)]
pub struct ProxyService {
    running: Mutex<Option<RunningProxy>>,
    entries: Arc<Mutex<VecDeque<ProxyTrafficEntry>>>,
}

impl ProxyService {
    pub fn status(&self) -> ProxyStatus {
        let count = self.entries.lock().map(|q| q.len()).unwrap_or(0);
        if let Ok(guard) = self.running.lock() {
            if let Some(r) = guard.as_ref() {
                return ProxyStatus {
                    running: true,
                    port: r.port,
                    captured_count: count,
                };
            }
        }
        ProxyStatus {
            running: false,
            port: 8899,
            captured_count: count,
        }
    }

    pub fn list_entries(&self) -> Vec<ProxyTrafficEntry> {
        self.entries
            .lock()
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn clear_entries(&self) {
        if let Ok(mut q) = self.entries.lock() {
            q.clear();
        }
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.running.lock() {
            if let Some(r) = guard.take() {
                let _ = r.shutdown_tx.send(true);
            }
        }
    }

    pub async fn start<F>(&self, port: u16, on_entry: F) -> Result<ProxyStatus, ApiForgeError>
    where
        F: Fn(ProxyTrafficEntry) + Send + Sync + 'static,
    {
        self.stop();
        let listener = TcpListener::bind(("127.0.0.1", port))
            .await
            .map_err(|e| ApiForgeError::Server(format!("proxy bind 127.0.0.1:{port} failed: {e}")))?;
        let actual_port = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(port);

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .no_proxy()
            .build()
            .map_err(|e| ApiForgeError::Server(e.to_string()))?;

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let entries = Arc::clone(&self.entries);
        let callback = Arc::new(on_entry);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((stream, _)) => {
                                let c = client.clone();
                                let buf = Arc::clone(&entries);
                                let cb = Arc::clone(&callback);
                                tokio::spawn(async move {
                                    let _ = handle_proxy_conn(stream, c, buf, cb).await;
                                });
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        if let Ok(mut guard) = self.running.lock() {
            *guard = Some(RunningProxy {
                port: actual_port,
                shutdown_tx,
            });
        }
        Ok(self.status())
    }
}

async fn read_http_request(stream: &mut TcpStream) -> Option<(String, String, Vec<(String, String)>, Vec<u8>)> {
    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut chunk))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            return None;
        }
        raw.extend_from_slice(&chunk[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if raw.len() > 64 * 1024 {
            return None;
        }
    };

    let head_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let mut lines = head_str.split("\r\n");
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();

    let mut headers = Vec::new();
    let mut content_length: usize = 0;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_string();
            let val = v.trim().to_string();
            if key.eq_ignore_ascii_case("content-length") {
                content_length = val.parse::<usize>().unwrap_or(0).min(MAX_REQ_BYTES);
            }
            headers.push((key, val));
        }
    }

    let mut body = raw[header_end + 4..].to_vec();
    while body.len() < content_length {
        let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut chunk))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_length);
    Some((method, target, headers, body))
}

async fn handle_proxy_conn(
    mut stream: TcpStream,
    client: reqwest::Client,
    entries: Arc<Mutex<VecDeque<ProxyTrafficEntry>>>,
    callback: Arc<dyn Fn(ProxyTrafficEntry) + Send + Sync>,
) -> Result<(), ApiForgeError> {
    let Some((method_str, target, req_headers, req_body)) = read_http_request(&mut stream).await else {
        return Ok(());
    };

    if method_str.eq_ignore_ascii_case("CONNECT") {
        let resp = b"HTTP/1.1 501 Not Implemented\r\nContent-Length: 39\r\nConnection: close\r\n\r\nHTTPS CONNECT tunneling is not enabled.";
        let _ = stream.write_all(resp).await;
        return Ok(());
    }

    let full_url = if target.starts_with("http://") || target.starts_with("https://") {
        target.clone()
    } else {
        let host = req_headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("host"))
            .map(|(_, v)| v.as_str())
            .unwrap_or("127.0.0.1");
        format!("http://{host}{target}")
    };

    let method = reqwest::Method::from_bytes(method_str.as_bytes()).unwrap_or(reqwest::Method::GET);
    let mut forward_headers = HeaderMap::new();
    let mut redacted_req_headers = Vec::new();
    for (k, v) in &req_headers {
        redacted_req_headers.push(KeyValueItem {
            key: k.clone(),
            value: redact_header_value(k, v),
            enabled: true,
        });
        let lower = k.to_ascii_lowercase();
        if matches!(lower.as_str(), "host" | "proxy-connection" | "connection" | "content-length") {
            continue;
        }
        if let (Ok(name), Ok(val)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
            forward_headers.append(name, val);
        }
    }

    let started = Instant::now();
    let upstream = client
        .request(method, &full_url)
        .headers(forward_headers)
        .body(req_body.clone())
        .send()
        .await;

    let (status_code, status_reason, resp_headers_raw, resp_body) = match upstream {
        Ok(res) => {
            let st = res.status();
            let hdrs: Vec<(String, String)> = res
                .headers()
                .iter()
                .map(|(k, v)| (k.as_str().to_string(), v.to_str().unwrap_or("").to_string()))
                .collect();
            let body_bytes = res.bytes().await.unwrap_or_default().to_vec();
            (st.as_u16(), st.canonical_reason().unwrap_or("OK").to_string(), hdrs, body_bytes)
        }
        Err(err) => {
            let msg = format!("ApiForge Proxy Upstream Error: {err}").into_bytes();
            (502, "Bad Gateway".to_string(), vec![("content-type".into(), "text/plain".into())], msg)
        }
    };

    let duration_ms = started.elapsed().as_millis() as u64;
    let mut wire = format!("HTTP/1.1 {status_code} {status_reason}\r\n");
    let mut redacted_resp_headers = Vec::new();
    for (k, v) in &resp_headers_raw {
        redacted_resp_headers.push(KeyValueItem {
            key: k.clone(),
            value: redact_header_value(k, v),
            enabled: true,
        });
        let lower = k.to_ascii_lowercase();
        if matches!(lower.as_str(), "transfer-encoding" | "connection" | "content-length" | "content-encoding") {
            continue;
        }
        wire.push_str(&format!("{k}: {v}\r\n"));
    }
    wire.push_str(&format!("Content-Length: {}\r\nConnection: close\r\n\r\n", resp_body.len()));
    let _ = stream.write_all(wire.as_bytes()).await;
    let _ = stream.write_all(&resp_body).await;
    let _ = stream.flush().await;

    let req_preview = preview_bytes(&req_body);
    let resp_preview = preview_bytes(&resp_body);
    let entry = ProxyTrafficEntry {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        method: method_str,
        url: full_url,
        status: status_code,
        duration_ms,
        request_headers: redacted_req_headers,
        response_headers: redacted_resp_headers,
        request_body_preview: req_preview,
        response_body_preview: resp_preview,
        size_bytes: resp_body.len(),
    };

    if let Ok(mut q) = entries.lock() {
        q.push_front(entry.clone());
        while q.len() > MAX_BUFFER {
            q.pop_back();
        }
    }
    callback(entry);
    Ok(())
}

fn preview_bytes(bytes: &[u8]) -> String {
    let slice = &bytes[..bytes.len().min(MAX_PREVIEW_BYTES)];
    String::from_utf8_lossy(slice).to_string()
}
