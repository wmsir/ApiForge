use std::collections::VecDeque;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, ProxyStatus, ProxyTrafficEntry};
use crate::net::proxy_http::{
    extract_request_host, read_http_request, ParsedHttpRequest, ReadHttpOutcome,
};
use crate::net::proxy_tunnel::{handle_connect_tunnel, write_simple_response, ProxyContext};
use crate::net::redact::{
    now_ms, redact_header_value, sanitize_header_name, sanitize_header_value,
};
use crate::settings::default_proxy_exclude_hosts;

const MAX_PREVIEW_BYTES: usize = 8 * 1024;

struct RunningProxy {
    port: u16,
    shutdown_tx: watch::Sender<bool>,
}

pub struct ProxyService {
    running: Mutex<Option<RunningProxy>>,
    entries: Arc<Mutex<VecDeque<ProxyTrafficEntry>>>,
    exclude_hosts: Arc<RwLock<Vec<String>>>,
}

impl Default for ProxyService {
    fn default() -> Self {
        Self {
            running: Mutex::new(None),
            entries: Arc::new(Mutex::new(VecDeque::new())),
            exclude_hosts: Arc::new(RwLock::new(default_proxy_exclude_hosts())),
        }
    }
}

impl ProxyService {
    pub fn set_exclude_hosts(&self, hosts: Vec<String>) {
        if let Ok(mut guard) = self.exclude_hosts.write() {
            *guard = hosts;
        }
    }

    pub fn exclude_hosts(&self) -> Vec<String> {
        self.exclude_hosts
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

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
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);

        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .no_proxy()
            .build()
            .map_err(|e| ApiForgeError::Server(e.to_string()))?;

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let ctx = Arc::new(ProxyContext {
            client,
            entries: Arc::clone(&self.entries),
            exclude_hosts: Arc::clone(&self.exclude_hosts),
            callback: Arc::new(on_entry),
        });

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
                                let conn_ctx = Arc::clone(&ctx);
                                tokio::spawn(async move {
                                    let _ = handle_proxy_conn(stream, conn_ctx).await;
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

async fn handle_proxy_conn(
    mut stream: TcpStream,
    ctx: Arc<ProxyContext>,
) -> Result<(), ApiForgeError> {
    let req = match read_http_request(&mut stream).await {
        ReadHttpOutcome::Eof => return Ok(()),
        ReadHttpOutcome::PayloadTooLarge => {
            write_simple_response(
                &mut stream,
                413,
                "Payload Too Large",
                "Request payload exceeds ApiForge 4 MiB proxy limit.",
            )
            .await;
            return Ok(());
        }
        ReadHttpOutcome::BadRequest(msg) => {
            write_simple_response(&mut stream, 400, "Bad Request", msg).await;
            return Ok(());
        }
        ReadHttpOutcome::Request(req) => req,
    };

    if req.method.eq_ignore_ascii_case("CONNECT") {
        handle_connect_tunnel(stream, req, ctx).await;
        return Ok(());
    }

    handle_http_forward(stream, req, ctx).await;
    Ok(())
}

async fn handle_http_forward(
    mut stream: TcpStream,
    req: ParsedHttpRequest,
    ctx: Arc<ProxyContext>,
) {
    let full_url = if req.target.starts_with("http://") || req.target.starts_with("https://") {
        req.target.clone()
    } else {
        let host = req
            .headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("host"))
            .map(|(_, v)| sanitize_header_value(v))
            .unwrap_or_else(|| "127.0.0.1".to_string());
        format!("http://{host}{}", req.target)
    };

    let req_host = extract_request_host(&full_url, &req.headers);
    let excluded = ctx.is_excluded(&req_host);

    let method = reqwest::Method::from_bytes(req.method.as_bytes()).unwrap_or(reqwest::Method::GET);
    let mut forward_headers = HeaderMap::new();
    let mut redacted_req_headers = Vec::new();
    for (raw_k, raw_v) in &req.headers {
        let k = sanitize_header_name(raw_k);
        let v = sanitize_header_value(raw_v);
        if k.is_empty() {
            continue;
        }
        redacted_req_headers.push(KeyValueItem {
            key: k.clone(),
            value: redact_header_value(&k, &v),
            enabled: true,
        });
        let lower = k.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "host" | "proxy-connection" | "connection" | "content-length" | "transfer-encoding"
        ) {
            continue;
        }
        if let (Ok(name), Ok(val)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(&v)) {
            forward_headers.append(name, val);
        }
    }

    let started = Instant::now();
    let upstream = ctx
        .client
        .request(method, &full_url)
        .headers(forward_headers)
        .body(req.body.clone())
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
    let safe_reason = sanitize_header_value(&status_reason);
    let mut wire = format!("HTTP/1.1 {status_code} {safe_reason}\r\n");
    let mut redacted_resp_headers = Vec::new();
    for (raw_k, raw_v) in &resp_headers_raw {
        let k = sanitize_header_name(raw_k);
        let v = sanitize_header_value(raw_v);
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
    wire.push_str(&format!("Content-Length: {}\r\nConnection: close\r\n\r\n", resp_body.len()));
    let _ = stream.write_all(wire.as_bytes()).await;
    let _ = stream.write_all(&resp_body).await;
    let _ = stream.flush().await;

    if !excluded {
        ctx.record(ProxyTrafficEntry {
            id: uuid::Uuid::new_v4().to_string(),
            timestamp_ms: now_ms(),
            method: req.method,
            url: full_url,
            status: status_code,
            duration_ms,
            request_headers: redacted_req_headers,
            response_headers: redacted_resp_headers,
            request_body_preview: preview_bytes(&req.body),
            response_body_preview: preview_bytes(&resp_body),
            size_bytes: resp_body.len(),
        });
    }
}

fn preview_bytes(bytes: &[u8]) -> String {
    let slice = &bytes[..bytes.len().min(MAX_PREVIEW_BYTES)];
    String::from_utf8_lossy(slice).to_string()
}
