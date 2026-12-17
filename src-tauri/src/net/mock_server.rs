use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, MockRule, MockServerStatus};

struct RunningMock {
    port: u16,
    shutdown_tx: watch::Sender<bool>,
}

pub struct MockService {
    running: Mutex<Option<RunningMock>>,
    rules: Arc<Mutex<Vec<MockRule>>>,
}

impl Default for MockService {
    fn default() -> Self {
        Self {
            running: Mutex::new(None),
            rules: Arc::new(Mutex::new(default_mock_rules())),
        }
    }
}

pub fn default_mock_rules() -> Vec<MockRule> {
    vec![
        MockRule {
            id: "mock-health".into(),
            name: "Health Check".into(),
            method: "GET".into(),
            path: "/api/health".into(),
            match_prefix: false,
            status: 200,
            delay_ms: 0,
            headers: vec![KeyValueItem {
                key: "Content-Type".into(),
                value: "application/json".into(),
                enabled: true,
            }],
            body: r#"{"status":"ok","service":"apiforge-mock","version":"0.1.0"}"#.into(),
            enabled: true,
            hit_count: 0,
        },
        MockRule {
            id: "mock-items".into(),
            name: "Create Resource".into(),
            method: "POST".into(),
            path: "/api/items".into(),
            match_prefix: true,
            status: 201,
            delay_ms: 25,
            headers: vec![KeyValueItem {
                key: "Content-Type".into(),
                value: "application/json".into(),
                enabled: true,
            }],
            body: r#"{"created":true,"id":"item-001","engine":"apiforge"}"#.into(),
            enabled: true,
            hit_count: 0,
        },
    ]
}

impl MockService {
    pub fn status(&self) -> MockServerStatus {
        let rules = self.rules.lock().map(|r| r.clone()).unwrap_or_default();
        if let Ok(guard) = self.running.lock() {
            if let Some(r) = guard.as_ref() {
                return MockServerStatus {
                    running: true,
                    port: r.port,
                    rules,
                };
            }
        }
        MockServerStatus {
            running: false,
            port: 9099,
            rules,
        }
    }

    pub fn update_rules(&self, next: Vec<MockRule>) -> MockServerStatus {
        if let Ok(mut guard) = self.rules.lock() {
            *guard = next;
        }
        self.status()
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.running.lock() {
            if let Some(r) = guard.take() {
                let _ = r.shutdown_tx.send(true);
            }
        }
    }

    pub async fn start<F>(&self, port: u16, on_hit: F) -> Result<MockServerStatus, ApiForgeError>
    where
        F: Fn(String, u64) + Send + Sync + 'static,
    {
        self.stop();
        let listener = TcpListener::bind(("127.0.0.1", port))
            .await
            .map_err(|e| ApiForgeError::Server(format!("mock bind 127.0.0.1:{port} failed: {e}")))?;
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let rules = Arc::clone(&self.rules);
        let callback = Arc::new(on_hit);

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
                                let r = Arc::clone(&rules);
                                let cb = Arc::clone(&callback);
                                tokio::spawn(async move {
                                    let _ = handle_mock_conn(stream, r, cb).await;
                                });
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        if let Ok(mut guard) = self.running.lock() {
            *guard = Some(RunningMock {
                port: actual_port,
                shutdown_tx,
            });
        }
        Ok(self.status())
    }
}

async fn handle_mock_conn(
    mut stream: TcpStream,
    rules: Arc<Mutex<Vec<MockRule>>>,
    on_hit: Arc<dyn Fn(String, u64) + Send + Sync>,
) -> Result<(), ApiForgeError> {
    let mut buf = [0u8; 8192];
    let n = match tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buf)).await {
        Ok(Ok(n)) if n > 0 => n,
        _ => return Ok(()),
    };
    let head = String::from_utf8_lossy(&buf[..n]);
    let first_line = head.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_ascii_uppercase();
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or(raw_target);

    let matched = {
        let mut guard = rules.lock().map_err(|_| ApiForgeError::Server("rules lock".into()))?;
        let mut found: Option<(MockRule, u64)> = None;
        for rule in guard.iter_mut() {
            if !rule.enabled {
                continue;
            }
            let method_ok = rule.method.eq_ignore_ascii_case("ANY")
                || rule.method.eq_ignore_ascii_case(&method);
            let path_ok = if rule.match_prefix {
                path.starts_with(&rule.path)
            } else {
                path == rule.path
            };
            if method_ok && path_ok {
                rule.hit_count = rule.hit_count.saturating_add(1);
                found = Some((rule.clone(), rule.hit_count));
                break;
            }
        }
        found
    };

    match matched {
        Some((rule, hits)) => {
            on_hit(rule.id.clone(), hits);
            if rule.delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(rule.delay_ms.min(30_000))).await;
            }
            let reason = status_reason(rule.status);
            let body_bytes = rule.body.as_bytes();
            let mut resp = format!("HTTP/1.1 {} {reason}\r\n", rule.status);
            let mut has_ct = false;
            for h in rule.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
                if h.key.eq_ignore_ascii_case("content-type") {
                    has_ct = true;
                }
                resp.push_str(&format!("{}: {}\r\n", h.key.trim(), h.value));
            }
            if !has_ct {
                resp.push_str("Content-Type: application/json; charset=utf-8\r\n");
            }
            resp.push_str("X-Mock-Engine: ApiForge\r\n");
            resp.push_str(&format!(
                "Content-Length: {}\r\nConnection: close\r\n\r\n",
                body_bytes.len()
            ));
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.write_all(body_bytes).await;
            let _ = stream.flush().await;
        }
        None => {
            let body = format!(
                r#"{{"error":"no mock route matched","method":"{method}","path":"{path}"}}"#
            );
            let resp = format!(
                "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.flush().await;
        }
    }
    Ok(())
}

fn status_reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "OK",
    }
}
