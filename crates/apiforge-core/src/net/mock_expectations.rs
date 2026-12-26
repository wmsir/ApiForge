use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;

use crate::models::KeyValueItem;
use crate::net::extractors::query_json_path;
use crate::workspace::env::resolve_dynamic_var;

const READ_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_HEAD_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 1024 * 1024;
const MAX_RENDERED_BYTES: usize = 2 * 1024 * 1024;

fn default_true() -> bool { true }
fn default_status() -> u16 { 200 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockExpectationRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")] pub enabled: bool,
    #[serde(default)] pub priority: i32,
    pub method: String,
    pub path: String,
    #[serde(default)] pub match_prefix: bool,
    #[serde(default)] pub query_matchers: Vec<KeyValueItem>,
    #[serde(default)] pub header_matchers: Vec<KeyValueItem>,
    #[serde(default)] pub body_json_path: String,
    #[serde(default)] pub body_expected: String,
    #[serde(default = "default_status")] pub status: u16,
    #[serde(default)] pub delay_ms: u64,
    #[serde(default)] pub headers: Vec<KeyValueItem>,
    #[serde(default)] pub response_template: String,
}

#[derive(Debug, Clone)]
pub struct MockIncomingRequest {
    pub method: String,
    pub path: String,
    pub query_params: Vec<(String, String)>,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

#[derive(Debug, Clone)]
pub struct RenderedExpectation {
    pub id: String,
    pub status: u16,
    pub delay_ms: u64,
    pub headers: Vec<KeyValueItem>,
    pub body: String,
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|p| p + 4)
}

/// Reads an HTTP/1.x request line, headers, and optional `Content-Length` body from a mock connection.
pub(crate) async fn read_mock_request(stream: &mut TcpStream) -> Option<MockIncomingRequest> {
    let (mut buf, mut chunk) = (Vec::with_capacity(2048), [0u8; 4096]);
    let head_end = loop {
        if let Some(end) = find_header_end(&buf) { break end; }
        if buf.len() >= MAX_HEAD_BYTES { return None; }
        match tokio::time::timeout(READ_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) => return if buf.is_empty() { None } else { Some(parse_raw_request(&buf, buf.len())) },
            Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
            _ => return None,
        }
    };
    let head_str = String::from_utf8_lossy(&buf[..head_end]);
    let content_len = head_str.lines().skip(1).find_map(|l| {
        let (k, v) = l.split_once(':')?;
        k.trim().eq_ignore_ascii_case("content-length").then(|| v.trim().parse::<usize>().ok()).flatten()
    }).unwrap_or(0).min(MAX_BODY_BYTES);
    let target_len = head_end.saturating_add(content_len);
    while buf.len() < target_len {
        match tokio::time::timeout(READ_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    Some(parse_raw_request(&buf[..buf.len().min(target_len)], head_end))
}

fn parse_raw_request(raw: &[u8], head_end: usize) -> MockIncomingRequest {
    let head = String::from_utf8_lossy(&raw[..head_end.min(raw.len())]);
    let mut lines = head.lines();
    let first = lines.next().unwrap_or("");
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_ascii_uppercase();
    let raw_target = parts.next().unwrap_or("/");
    let path = raw_target.split('?').next().unwrap_or(raw_target).to_string();
    let query_params = raw_target.split_once('?').map(|(_, q)| {
        url::form_urlencoded::parse(q.as_bytes()).map(|(k, v)| (k.into_owned(), v.into_owned())).collect()
    }).unwrap_or_default();
    let mut headers = Vec::new();
    for line in lines {
        if line.trim().is_empty() { break; }
        if let Some((k, v)) = line.split_once(':') { headers.push((k.trim().to_string(), v.trim().to_string())); }
    }
    let body = if head_end < raw.len() { String::from_utf8_lossy(&raw[head_end..]).into_owned() } else { String::new() };
    MockIncomingRequest { method, path, query_params, headers, body }
}

fn trim_slash(p: &str) -> &str { let t = p.trim().trim_end_matches('/'); if t.is_empty() && p.trim().starts_with('/') { "/" } else { t } }
fn param_name(seg: &str) -> Option<&str> {
    seg.strip_prefix(':').filter(|s| !s.is_empty()).or_else(|| {
        seg.strip_prefix('{').and_then(|s| s.strip_suffix('}')).map(str::trim).filter(|s| !s.is_empty() && !s.contains(['{', '}']))
    })
}

fn match_path(rule_path: &str, match_prefix: bool, req_path: &str) -> Option<Vec<(String, String)>> {
    let (nr, np) = (trim_slash(rule_path), trim_slash(req_path));
    if !nr.split('/').any(|s| param_name(s).is_some()) {
        let ok = if match_prefix { nr == "/" || np == nr || (np.starts_with(nr) && np.as_bytes().get(nr.len()) == Some(&b'/')) } else { np == nr };
        return ok.then(Vec::new);
    }
    let (rs, ps): (Vec<_>, Vec<_>) = (nr.split('/').filter(|s| !s.is_empty()).collect(), np.split('/').filter(|s| !s.is_empty()).collect());
    if (match_prefix && ps.len() < rs.len()) || (!match_prefix && ps.len() != rs.len()) { return None; }
    let mut out = Vec::new();
    for (r, p) in rs.iter().zip(ps.iter()) {
        if let Some(n) = param_name(r) { out.push((n.into(), (*p).into())); } else if r != p { return None; }
    }
    Some(out)
}

fn matcher_val_ok(actual: &str, expected: &str) -> bool {
    let exp = expected.trim();
    if exp.is_empty() || exp == "*" { return true; }
    if let Some(mid) = exp.strip_prefix('*').and_then(|s| s.strip_suffix('*')) { return actual.contains(mid); }
    actual.trim() == exp
}

fn json_val_text(v: &Value) -> String {
    match v { Value::String(s) => s.clone(), Value::Number(n) => n.to_string(), Value::Bool(b) => b.to_string(), Value::Null => "null".into(), o => o.to_string() }
}

/// Evaluates enabled expectations sorted by `priority` DESC; first match wins and renders its template.
pub fn evaluate_expectations(rules: &[MockExpectationRule], req: &MockIncomingRequest) -> Option<RenderedExpectation> {
    let mut order: Vec<usize> = (0..rules.len()).filter(|&i| rules[i].enabled).collect();
    order.sort_by(|&a, &b| rules[b].priority.cmp(&rules[a].priority));
    let parsed_body: Option<Value> = (!req.body.trim().is_empty()).then(|| serde_json::from_str(&req.body).ok()).flatten();
    let is_options = req.method.eq_ignore_ascii_case("OPTIONS");

    for idx in order {
        let rule = &rules[idx];
        let method_ok = if is_options {
            rule.method.eq_ignore_ascii_case("OPTIONS")
        } else {
            let m = rule.method.trim();
            m.is_empty() || m == "*" || m.eq_ignore_ascii_case("ANY") || m.eq_ignore_ascii_case(&req.method)
        };
        if !method_ok { continue; }
        let Some(path_params) = match_path(&rule.path, rule.match_prefix, &req.path) else { continue };
        let q_ok = rule.query_matchers.iter().filter(|m| m.enabled && !m.key.trim().is_empty()).all(|m| {
            req.query_params.iter().any(|(k, v)| k == m.key.trim() && matcher_val_ok(v, &m.value))
        });
        if !q_ok { continue; }
        let h_ok = rule.header_matchers.iter().filter(|m| m.enabled && !m.key.trim().is_empty()).all(|m| {
            req.headers.iter().any(|(k, v)| k.eq_ignore_ascii_case(m.key.trim()) && matcher_val_ok(v, &m.value))
        });
        if !h_ok { continue; }
        if !rule.body_json_path.trim().is_empty() {
            let Some(root) = parsed_body.as_ref() else { continue };
            let Ok(hits) = query_json_path(root, &rule.body_json_path) else { continue };
            if hits.is_empty() { continue; }
            if !rule.body_expected.trim().is_empty() && !hits.iter().any(|v| matcher_val_ok(&json_val_text(v), &rule.body_expected)) {
                continue;
            }
        }
        let body = render_expectation_template(&rule.response_template, req, &path_params, parsed_body.as_ref());
        return Some(RenderedExpectation {
            id: rule.id.clone(), status: rule.status.clamp(100, 599), delay_ms: rule.delay_ms,
            headers: rule.headers.clone(), body,
        });
    }
    None
}

/// Interpolates `{{$uuid}}`, `{{$timestamp}}`, `{{req.method}}`, `{{req.path}}`, `{{req.query.k}}`,
/// `{{req.header.k}}`, `{{req.body.dot.path}}`, and `{{path.k}}`.
pub fn render_expectation_template(
    template: &str, req: &MockIncomingRequest, path_params: &[(String, String)], body_json: Option<&Value>,
) -> String {
    if !template.contains("{{") {
        let mut s = template.to_string();
        if s.len() > MAX_RENDERED_BYTES {
            let mut cut = MAX_RENDERED_BYTES;
            while cut > 0 && !s.is_char_boundary(cut) { cut -= 1; }
            s.truncate(cut);
        }
        return s;
    }
    let (mut out, mut rest) = (String::with_capacity(template.len()), template);
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else { out.push_str(&rest[start..]); rest = ""; break; };
        let token = after[..end].trim();
        let repl = if let Some(dyn_val) = resolve_dynamic_var(token) {
            Some(dyn_val)
        } else if token == "req.method" {
            Some(req.method.clone())
        } else if token == "req.path" {
            Some(req.path.clone())
        } else if let Some(k) = token.strip_prefix("req.query.").or_else(|| token.strip_prefix("query.")) {
            Some(req.query_params.iter().find(|(qk, _)| qk == k).map(|(_, v)| v.clone()).unwrap_or_default())
        } else if let Some(k) = token.strip_prefix("req.header.") {
            Some(req.headers.iter().find(|(hk, _)| hk.eq_ignore_ascii_case(k)).map(|(_, v)| v.clone()).unwrap_or_default())
        } else if let Some(dp) = token.strip_prefix("req.body.") {
            Some(body_json.and_then(|root| query_json_path(root, dp).ok())
                .and_then(|m| m.first().map(|v| json_val_text(v))).unwrap_or_default())
        } else {
            token.strip_prefix("path.").map(|pk| {
                path_params.iter().find(|(k, _)| k == pk).map(|(_, v)| v.clone()).unwrap_or_default()
            })
        };
        match repl { Some(val) => out.push_str(&val), None => out.push_str(&rest[start..start + 2 + end + 2]) }
        rest = &after[end + 2..];
        if out.len() >= MAX_RENDERED_BYTES { break; }
    }
    out.push_str(rest);
    if out.len() > MAX_RENDERED_BYTES {
        let mut cut = MAX_RENDERED_BYTES;
        while cut > 0 && !out.is_char_boundary(cut) { cut -= 1; }
        out.truncate(cut);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_exp(id: &str, priority: i32, tpl: &str) -> MockExpectationRule {
        MockExpectationRule {
            id: id.into(), name: id.into(), enabled: true, priority, method: "POST".into(), path: "/api/orders/:id".into(),
            match_prefix: false, query_matchers: vec![KeyValueItem { key: "env".into(), value: "prod".into(), enabled: true }],
            header_matchers: vec![KeyValueItem { key: "x-tenant".into(), value: "acme".into(), enabled: true }],
            body_json_path: "$.user.role".into(), body_expected: "admin".into(), status: 201, delay_ms: 0,
            headers: vec![], response_template: tpl.into(),
        }
    }

    #[test]
    fn evaluates_priority_matchers_and_interpolates_template_variables() {
        let low = mk_exp("low", 1, r#"{"tier":"low"}"#);
        let high = mk_exp("high", 10, r#"{"id":"{{$uuid}}","ts":"{{$timestamp}}","m":"{{req.method}}","p":"{{req.path}}","q":"{{req.query.env}}","h":"{{req.header.x-tenant}}","name":"{{req.body.user.name}}","oid":"{{path.id}}"}"#);
        let req = MockIncomingRequest {
            method: "POST".into(), path: "/api/orders/99".into(),
            query_params: vec![("env".into(), "prod".into())],
            headers: vec![("X-Tenant".into(), "acme".into())],
            body: r#"{"user":{"role":"admin","name":"Lin"}}"#.into(),
        };
        let hit = evaluate_expectations(&[low, high], &req).expect("matched");
        assert_eq!((hit.id.as_str(), hit.status), ("high", 201));
        let v: Value = serde_json::from_str(&hit.body).expect("json");
        assert_eq!((&v["m"], &v["p"], &v["q"], &v["h"], &v["name"], &v["oid"]), (&serde_json::json!("POST"), &serde_json::json!("/api/orders/99"), &serde_json::json!("prod"), &serde_json::json!("acme"), &serde_json::json!("Lin"), &serde_json::json!("99")));
        assert_eq!(v["id"].as_str().unwrap_or("").len(), 36);
        let mut wrong = req; wrong.body = r#"{"user":{"role":"guest"}}"#.into();
        assert!(evaluate_expectations(&[mk_exp("h", 5, "{}")], &wrong).is_none());
    }
}
