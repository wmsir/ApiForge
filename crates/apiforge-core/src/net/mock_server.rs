use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, MockRule, MockServerStatus};
use crate::net::mock_expectations::{evaluate_expectations, read_mock_request};
use crate::net::redact::{sanitize_header_name, sanitize_header_value};

pub use crate::net::mock_expectations::MockExpectationRule;

#[path = "mock_smart.rs"]
mod mock_smart;
pub use mock_smart::generate_rules_from_collection;

const MAX_MOCK_CONNS: usize = 64;
const MAX_MOCK_RULES: usize = 500;
const MOCK_WRITE_TIMEOUT: Duration = Duration::from_secs(5);

type MatchedMock = (MockRule, u64, Vec<(String, String)>);

struct RunningMock {
    port: u16,
    shutdown_tx: watch::Sender<bool>,
}

pub struct MockService {
    running: Mutex<Option<RunningMock>>,
    rules: Arc<Mutex<Vec<MockRule>>>,
    expectations: Arc<Mutex<Vec<MockExpectationRule>>>,
}

impl Default for MockService {
    fn default() -> Self {
        Self {
            running: Mutex::new(None),
            rules: Arc::new(Mutex::new(default_mock_rules())),
            expectations: Arc::new(Mutex::new(Vec::new())),
        }
    }
}

pub fn default_mock_rules() -> Vec<MockRule> {
    let version = env!("CARGO_PKG_VERSION");
    vec![
        MockRule {
            id: "mock-health".into(), name: "Health Check".into(), method: "GET".into(), path: "/api/health".into(),
            match_prefix: false, status: 200, delay_ms: 0,
            headers: vec![KeyValueItem { key: "Content-Type".into(), value: "application/json".into(), enabled: true }],
            body: format!(r#"{{"status":"ok","service":"apiforge-mock","version":"{version}"}}"#),
            enabled: true, hit_count: 0,
        },
        MockRule {
            id: "mock-items".into(), name: "Create Resource".into(), method: "POST".into(), path: "/api/items".into(),
            match_prefix: true, status: 201, delay_ms: 25,
            headers: vec![KeyValueItem { key: "Content-Type".into(), value: "application/json".into(), enabled: true }],
            body: r#"{"created":true,"id":"item-001","engine":"apiforge"}"#.into(),
            enabled: true, hit_count: 0,
        },
    ]
}

impl MockService {
    pub fn status(&self) -> MockServerStatus {
        let rules = self.rules.lock().map(|r| r.clone()).unwrap_or_default();
        if let Ok(guard) = self.running.lock() {
            if let Some(r) = guard.as_ref() { return MockServerStatus { running: true, port: r.port, rules }; }
        }
        MockServerStatus { running: false, port: 9099, rules }
    }

    pub fn update_rules(&self, mut next: Vec<MockRule>) -> MockServerStatus {
        next.truncate(MAX_MOCK_RULES);
        if let Ok(mut guard) = self.rules.lock() { *guard = next; }
        self.status()
    }

    pub fn set_expectations(&self, mut next: Vec<MockExpectationRule>) -> usize {
        next.truncate(MAX_MOCK_RULES);
        let len = next.len();
        if let Ok(mut guard) = self.expectations.lock() { *guard = next; }
        len
    }

    pub fn get_expectations(&self) -> Vec<MockExpectationRule> {
        self.expectations.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn merge_rules(&self, incoming: Vec<MockRule>) -> MockServerStatus {
        if let Ok(mut guard) = self.rules.lock() {
            for rule in incoming {
                if let Some(existing) = guard.iter_mut().find(|r| {
                    r.id == rule.id || (r.method.eq_ignore_ascii_case(&rule.method) && r.path == rule.path)
                }) {
                    let hits = existing.hit_count;
                    *existing = rule;
                    existing.hit_count = hits;
                } else if guard.len() < MAX_MOCK_RULES {
                    guard.push(rule);
                }
            }
        }
        self.status()
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.running.lock() {
            if let Some(r) = guard.take() { let _ = r.shutdown_tx.send(true); }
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
        let expectations = Arc::clone(&self.expectations);
        let callback = Arc::new(on_hit);
        let conn_limit = Arc::new(Semaphore::new(MAX_MOCK_CONNS));

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => { if *shutdown_rx.borrow() { break; } }
                    accepted = listener.accept() => match accepted {
                        Ok((stream, _)) => {
                            let Ok(permit) = Arc::clone(&conn_limit).try_acquire_owned() else { drop(stream); continue; };
                            let (r, e, cb) = (Arc::clone(&rules), Arc::clone(&expectations), Arc::clone(&callback));
                            tokio::spawn(async move { let _permit = permit; let _ = handle_mock_conn(stream, r, e, cb).await; });
                        }
                        Err(_) => break,
                    }
                }
            }
        });

        if let Ok(mut guard) = self.running.lock() { *guard = Some(RunningMock { port: actual_port, shutdown_tx }); }
        Ok(self.status())
    }
}

async fn write_mock_response(stream: &mut TcpStream, status: u16, delay_ms: u64, headers: &[KeyValueItem], body: &str) {
    if delay_ms > 0 { tokio::time::sleep(Duration::from_millis(delay_ms.min(30_000))).await; }
    let status = status.clamp(100, 599);
    let body_bytes = body.as_bytes();
    let mut resp = format!("HTTP/1.1 {status} {}\r\n", status_reason(status));
    let (mut has_ct, mut has_acao) = (false, false);
    for h in headers.iter().filter(|h| h.enabled) {
        let key = sanitize_header_name(&h.key);
        if key.is_empty() || key.eq_ignore_ascii_case("content-length") { continue; }
        let val = sanitize_header_value(&h.value);
        if key.eq_ignore_ascii_case("content-type") { has_ct = true; }
        if key.eq_ignore_ascii_case("access-control-allow-origin") { has_acao = true; }
        resp.push_str(&format!("{key}: {val}\r\n"));
    }
    if !has_ct { resp.push_str("Content-Type: application/json; charset=utf-8\r\n"); }
    if !has_acao { resp.push_str("Access-Control-Allow-Origin: *\r\n"); }
    resp.push_str(&format!("X-Mock-Engine: ApiForge\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body_bytes.len()));
    let _ = write_timed(stream, resp.as_bytes(), body_bytes).await;
}

async fn handle_mock_conn(
    mut stream: TcpStream,
    rules: Arc<Mutex<Vec<MockRule>>>,
    expectations: Arc<Mutex<Vec<MockExpectationRule>>>,
    on_hit: Arc<dyn Fn(String, u64) + Send + Sync>,
) -> Result<(), ApiForgeError> {
    let Some(incoming) = read_mock_request(&mut stream).await else { return Ok(()); };
    let exp_hit = expectations.lock().ok().and_then(|g| evaluate_expectations(&g, &incoming));
    if let Some(exp) = exp_hit {
        on_hit(exp.id, 1);
        write_mock_response(&mut stream, exp.status, exp.delay_ms, &exp.headers, &exp.body).await;
        return Ok(());
    }

    let is_options = incoming.method == "OPTIONS";
    let matched = {
        let mut guard = rules.lock().map_err(|_| ApiForgeError::Server("rules lock".into()))?;
        let mut found: Option<MatchedMock> = None;
        for rule in guard.iter_mut() {
            if !rule.enabled { continue; }
            let Some(path_params) = mock_smart::match_route_and_extract(rule, &incoming.path) else { continue };
            let method_ok = if is_options {
                rule.method.eq_ignore_ascii_case("OPTIONS")
            } else {
                rule.method.eq_ignore_ascii_case("ANY") || rule.method.eq_ignore_ascii_case(&incoming.method)
            };
            if method_ok {
                rule.hit_count = rule.hit_count.saturating_add(1);
                found = Some((rule.clone(), rule.hit_count, path_params));
                break;
            }
        }
        found
    };

    if is_options && matched.is_none() {
        let preflight = concat!(
            "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\n",
            "Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS\r\n",
            "Access-Control-Allow-Headers: *\r\nX-Mock-Engine: ApiForge\r\n",
            "Content-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let _ = write_timed(&mut stream, preflight.as_bytes(), &[]).await;
        return Ok(());
    }

    match matched {
        Some((rule, hits, path_params)) => {
            on_hit(rule.id.clone(), hits);
            let q = if incoming.query_params.is_empty() { mock_smart::parse_query_params(&incoming.path) } else { incoming.query_params };
            let rendered_body = mock_smart::render_mock_body(&rule.body, &path_params, &q);
            write_mock_response(&mut stream, rule.status, rule.delay_ms, &rule.headers, &rendered_body).await;
        }
        None => {
            let body = serde_json::json!({ "error": "no mock route matched", "method": incoming.method, "path": incoming.path }).to_string();
            let resp = format!("HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = write_timed(&mut stream, resp.as_bytes(), &[]).await;
        }
    }
    Ok(())
}

async fn write_timed(stream: &mut TcpStream, head: &[u8], body: &[u8]) -> Result<(), ()> {
    tokio::time::timeout(MOCK_WRITE_TIMEOUT, async {
        stream.write_all(head).await.map_err(|_| ())?;
        if !body.is_empty() { stream.write_all(body).await.map_err(|_| ())?; }
        stream.flush().await.map_err(|_| ())
    })
    .await.map_err(|_| ())?
}

fn status_reason(code: u16) -> &'static str {
    match code {
        200 => "OK", 201 => "Created", 202 => "Accepted", 204 => "No Content",
        400 => "Bad Request", 401 => "Unauthorized", 403 => "Forbidden", 404 => "Not Found",
        429 => "Too Many Requests", 500 => "Internal Server Error", 502 => "Bad Gateway", 503 => "Service Unavailable",
        _ => "OK",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[tokio::test]
    async fn expectations_take_precedence_over_static_rules() {
        let svc = MockService::default();
        assert_eq!(svc.set_expectations(vec![MockExpectationRule {
            id: "exp-1".into(), name: "Health Override".into(), enabled: true, priority: 50,
            method: "GET".into(), path: "/api/health".into(), match_prefix: false,
            query_matchers: vec![KeyValueItem { key: "mode".into(), value: "canary".into(), enabled: true }],
            header_matchers: vec![], body_json_path: String::new(), body_expected: String::new(),
            status: 202, delay_ms: 0, headers: vec![], response_template: r#"{"canary":"{{req.query.mode}}"}"#.into(),
        }]), 1);
        let st = svc.start(0, |_, _| {}).await.expect("start");
        let mut s = TcpStream::connect(("127.0.0.1", st.port)).await.expect("conn");
        s.write_all(b"GET /api/health?mode=canary HTTP/1.1\r\nHost: localhost\r\n\r\n").await.expect("req");
        let mut resp = String::new();
        let _ = s.read_to_string(&mut resp).await;
        assert!(resp.contains("202 Accepted") && resp.contains(r#"{"canary":"canary"}"#));
        svc.stop();
    }
}
