use std::collections::VecDeque;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;

use crate::models::{KeyValueItem, ProxyTrafficEntry};
use crate::net::proxy_http::{is_host_excluded, validate_connect_target, ParsedHttpRequest};
use crate::net::redact::{now_ms, redact_header_value, sanitize_header_name, sanitize_header_value};

const MAX_BUFFER: usize = 500;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

pub(crate) struct ProxyContext {
    pub client: reqwest::Client,
    pub entries: Arc<Mutex<VecDeque<ProxyTrafficEntry>>>,
    pub exclude_hosts: Arc<RwLock<Vec<String>>>,
    pub callback: Arc<dyn Fn(ProxyTrafficEntry) + Send + Sync>,
}

impl ProxyContext {
    pub fn is_excluded(&self, host: &str) -> bool {
        self.exclude_hosts
            .read()
            .map(|patterns| is_host_excluded(host, &patterns))
            .unwrap_or(false)
    }

    pub fn record(&self, entry: ProxyTrafficEntry) {
        if let Ok(mut q) = self.entries.lock() {
            q.push_front(entry.clone());
            while q.len() > MAX_BUFFER {
                q.pop_back();
            }
        }
        (self.callback)(entry);
    }
}

pub(crate) async fn write_simple_response(
    stream: &mut TcpStream,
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

pub(crate) async fn handle_connect_tunnel(
    mut stream: TcpStream,
    req: ParsedHttpRequest,
    ctx: Arc<ProxyContext>,
) {
    let Some((host, _port)) = validate_connect_target(&req.target) else {
        write_simple_response(
            &mut stream,
            400,
            "Bad Request",
            "Invalid CONNECT host:port target.",
        )
        .await;
        return;
    };

    let excluded = ctx.is_excluded(&host);
    let redacted_req_headers: Vec<KeyValueItem> = req
        .headers
        .iter()
        .map(|(k, v)| KeyValueItem {
            key: sanitize_header_name(k),
            value: redact_header_value(k, &sanitize_header_value(v)),
            enabled: true,
        })
        .filter(|h| !h.key.is_empty())
        .collect();

    let started = Instant::now();
    let connect_res = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(&req.target)).await;
    let mut upstream = match connect_res {
        Ok(Ok(sock)) => sock,
        Ok(Err(err)) => {
            let msg = format!("ApiForge CONNECT Upstream Error: {err}");
            write_simple_response(&mut stream, 502, "Bad Gateway", &msg).await;
            if !excluded {
                record_connect_error(&ctx, req.target, 502, started, redacted_req_headers, msg);
            }
            return;
        }
        Err(_) => {
            let msg = "ApiForge CONNECT Upstream Timeout (10s).".to_string();
            write_simple_response(&mut stream, 504, "Gateway Timeout", &msg).await;
            if !excluded {
                record_connect_error(&ctx, req.target, 504, started, redacted_req_headers, msg);
            }
            return;
        }
    };

    if stream
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        .await
        .is_err()
    {
        return;
    }
    let _ = stream.flush().await;

    let pipelined_bytes = if !req.body.is_empty() && upstream.write_all(&req.body).await.is_ok() {
        req.body.len() as u64
    } else {
        0
    };

    let (tx, rx) = tokio::io::copy_bidirectional(&mut stream, &mut upstream)
        .await
        .unwrap_or((0, 0));
    let total_tx = tx.saturating_add(pipelined_bytes);
    let total_bytes = total_tx.saturating_add(rx) as usize;
    let duration_ms = started.elapsed().as_millis() as u64;

    if !excluded {
        ctx.record(ProxyTrafficEntry {
            id: uuid::Uuid::new_v4().to_string(),
            timestamp_ms: now_ms(),
            method: "CONNECT".to_string(),
            url: req.target.clone(),
            status: 200,
            duration_ms,
            request_headers: redacted_req_headers,
            response_headers: vec![KeyValueItem {
                key: "X-Tunnel-Bytes".into(),
                value: format!("tx={total_tx}B, rx={rx}B"),
                enabled: true,
            }],
            request_body_preview: String::new(),
            response_body_preview: format!(
                "HTTPS CONNECT tunnel to {} (tx {} B, rx {} B)",
                req.target, total_tx, rx
            ),
            size_bytes: total_bytes,
        });
    }
}

fn record_connect_error(
    ctx: &ProxyContext,
    target: String,
    status: u16,
    started: Instant,
    request_headers: Vec<KeyValueItem>,
    message: String,
) {
    ctx.record(ProxyTrafficEntry {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        method: "CONNECT".to_string(),
        url: target,
        status,
        duration_ms: started.elapsed().as_millis() as u64,
        request_headers,
        response_headers: vec![],
        request_body_preview: String::new(),
        response_body_preview: message,
        size_bytes: 0,
    });
}
