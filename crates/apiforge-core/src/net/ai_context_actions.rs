use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::net::http_client::{read_response_body_capped, shared_client};

const AI_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_AI_RESP_BYTES: usize = 2 * 1024 * 1024;
fn default_offline() -> String { "offline".into() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiContextActionRequest {
    pub action: String,
    #[serde(default)] pub prompt: String,
    #[serde(default)] pub request_json: String,
    #[serde(default)] pub response_json: String,
    #[serde(default)] pub traffic_json: String,
    #[serde(default = "default_offline")] pub provider: String,
    #[serde(default)] pub base_url: String,
    #[serde(default)] pub api_key: String,
    #[serde(default)] pub model: String,
    #[serde(default)] pub language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiContextActionResponse {
    pub ok: bool,
    pub action: String,
    pub mode: String,
    pub title: String,
    pub summary: String,
    pub markdown: String,
    #[serde(default)] pub patch_json: Option<String>,
    #[serde(default)] pub cases_json: Option<String>,
    #[serde(default)] pub rule_json: Option<String>,
    #[serde(default)] pub anomalies_json: Option<String>,
    #[serde(default)] pub error: Option<String>,
}

fn ok_response(action: &str, title: impl Into<String>, summary: impl Into<String>, markdown: String) -> AiContextActionResponse {
    AiContextActionResponse {
        ok: true, action: action.into(), mode: "offline".into(), title: title.into(),
        summary: summary.into(), markdown, patch_json: None, cases_json: None,
        rule_json: None, anomalies_json: None, error: None,
    }
}

fn extract_json_block(md: &str) -> Option<String> {
    let mut rest = md;
    while let Some(pos) = rest.find("```") {
        let after = &rest[pos + 3..];
        let nl = after.find('\n')?;
        let tag = after[..nl].trim().to_ascii_lowercase();
        let body = &after[nl + 1..];
        let end = body.find("```")?;
        if tag.is_empty() || tag == "json" {
            let trimmed = body[..end].trim();
            if serde_json::from_str::<Value>(trimmed).is_ok() { return Some(trimmed.to_string()); }
        }
        rest = &body[end + 3..];
    }
    None
}

fn parse_resp_meta(raw: &str) -> (Option<u16>, String, HashMap<String, String>) {
    let mut headers = HashMap::new();
    if let Ok(v) = serde_json::from_str::<Value>(raw.trim()) {
        let status = v.get("status").and_then(Value::as_u64).map(|n| n as u16);
        let body = v.get("body").and_then(Value::as_str).unwrap_or(raw).to_string();
        if let Some(arr) = v.get("headers").and_then(Value::as_array) {
            for item in arr {
                if let (Some(k), Some(val)) = (item.get("key").and_then(Value::as_str), item.get("value").and_then(Value::as_str)) {
                    headers.insert(k.to_ascii_lowercase(), val.to_string());
                }
            }
        }
        return (status, body, headers);
    }
    (None, raw.to_string(), headers)
}

fn offline_diagnose_error(req: &AiContextActionRequest) -> AiContextActionResponse {
    let (status_opt, body_text, resp_hdrs) = parse_resp_meta(&req.response_json);
    let combined = format!("{} {}", req.prompt, body_text).to_ascii_lowercase();
    let allow_hdr = resp_hdrs.get("allow").cloned().unwrap_or_else(|| "GET".into());
    let retry_after = resp_hdrs.get("retry-after").cloned().unwrap_or_else(|| "5".into());

    let (title, summary, patch, checks): (&str, &str, Value, &[&str]) = match status_opt {
        Some(401) => ("401 Unauthorized", "Missing, malformed, or expired authentication credentials.",
            json!({ "auth": { "type": "bearer", "token": "{{token}}" }, "headers": [{ "key": "Authorization", "value": "Bearer {{token}}", "enabled": true }] }),
            &["Ensure `Authorization` uses the expected scheme (`Bearer` / `Basic`).", "Refresh expired tokens in your active environment."]),
        Some(403) => ("403 Forbidden", "Authenticated caller lacks permission or was blocked by CORS/WAF.",
            json!({ "headers": [{ "key": "Origin", "value": "https://app.example.com", "enabled": true }, { "key": "Accept", "value": "application/json", "enabled": true }] }),
            &["Verify account scopes/roles for this endpoint.", "Check `Origin`, API key allowlists, and CSRF headers."]),
        Some(404) => ("404 Not Found", "Route path, version prefix, or resource identifier does not exist.",
            json!({ "url": "{{baseUrl}}/v1/resources", "note": "Verify version prefix and path parameters" }),
            &["Confirm base URL prefix (`/api`, `/v1`) and trailing slash.", "Check path parameter IDs and HTTP verb."]),
        Some(405) => ("405 Method Not Allowed", "HTTP method is not permitted on this route.",
            json!({ "method": allow_hdr.split(',').next().unwrap_or("GET").trim() }),
            &["Switch HTTP method to one listed in the `Allow` response header."]),
        Some(415) => ("415 Unsupported Media Type", "Request `Content-Type` header does not match server expectations.",
            json!({ "headers": [{ "key": "Content-Type", "value": "application/json", "enabled": true }] }),
            &["Set `Content-Type: application/json` (or expected MIME type) to match body encoding."]),
        Some(422) => ("422 Unprocessable Entity", "Payload syntax is valid JSON, but schema or domain validation failed.",
            json!({ "body": { "mode": "json", "content": "{\n  \"id\": \"sample-001\"\n}" }, "note": "Fix field types/required properties reported by server" }),
            &["Inspect validation error details in the response body.", "Verify required fields, enum values, and numeric ranges."]),
        Some(429) => ("429 Too Many Requests", "Rate limit exceeded by client or API key.",
            json!({ "timeoutMs": 30000, "retryPolicy": { "maxRetries": 3, "retryAfterSec": retry_after } }),
            &["Honor `Retry-After` and apply exponential backoff.", "Reduce concurrency or batch requests."]),
        Some(500) => ("500 Internal Server Error", "Unhandled exception on the upstream server.",
            json!({ "headers": [{ "key": "X-Debug-Trace", "value": "{{$uuid}}", "enabled": true }] }),
            &["Correlate server logs with request/trace ID headers.", "Test with minimal required payload to isolate bad input."]),
        Some(502) => ("502 Bad Gateway", "Reverse proxy or gateway received an invalid response from upstream.",
            json!({ "timeoutMs": 20000, "followRedirects": true }),
            &["Check upstream service health and port binding.", "Verify gateway upstream target URL and TLS settings."]),
        Some(503) => ("503 Service Unavailable", "Upstream service is overloaded or in maintenance.",
            json!({ "timeoutMs": 30000, "retryPolicy": { "maxRetries": 3, "backoffMs": 1000 } }),
            &["Retry with exponential backoff after checking service readiness."]),
        Some(504) => ("504 Gateway Timeout", "Gateway timed out waiting for upstream response.",
            json!({ "timeoutMs": 30000 }),
            &["Increase client and gateway timeouts for heavy queries.", "Paginate or filter large responses."]),
        _ if combined.contains("cors") => ("CORS Policy Block", "Response lacks matching `Access-Control-Allow-Origin` headers.",
            json!({ "proxyRule": { "mode": "modify_response", "setHeaders": [{ "key": "Access-Control-Allow-Origin", "value": "*", "enabled": true }] } }),
            &["Ensure server handles `OPTIONS` preflight with CORS allow headers.", "Or attach a local response rewrite rule during development."]),
        _ if combined.contains("tls") || combined.contains("ssl") || combined.contains("cert") => ("TLS Verification Failure", "Certificate chain untrusted, expired, or hostname mismatch.",
            json!({ "verifyTls": false, "note": "Disable TLS verification only in local/dev environments" }),
            &["Confirm certificate SAN matches host.", "Install custom CA certificate for internal environments."]),
        _ if combined.contains("timeout") || combined.contains("timed out") => ("Request Timeout", "Remote endpoint did not respond before deadline.",
            json!({ "timeoutMs": 30000 }),
            &["Check DNS/network reachability and proxy settings.", "Raise `timeoutMs` or narrow query parameters."]),
        _ => ("Request Diagnostic", "No specific HTTP error code detected; review request configuration.",
            json!({ "headers": [{ "key": "Accept", "value": "application/json", "enabled": true }] }),
            &["Verify URL, method, headers, and payload schema.", "Inspect live traffic in the capture proxy."]),
    };

    let patch_json = serde_json::to_string_pretty(&patch).unwrap_or_else(|_| "{}".into());
    let bullets = checks.iter().map(|c| format!("- {c}")).collect::<Vec<_>>().join("\n");
    let md = format!("### {title}\n{summary}\n\n#### Recommended Fixes\n{bullets}\n\n```json\n{patch_json}\n```");
    let mut out = ok_response("diagnose_error", title, summary, md);
    out.patch_json = Some(patch_json);
    out
}

fn offline_generate_edge_cases(req: &AiContextActionRequest) -> AiContextActionResponse {
    let rq: Value = serde_json::from_str(req.request_json.trim()).unwrap_or_else(|_| json!({}));
    let method = rq.get("method").and_then(Value::as_str).unwrap_or("POST").to_ascii_uppercase();
    let url = rq.get("url").and_then(Value::as_str).unwrap_or("https://api.example.com/v1/items");
    let cases = json!([
        { "name": "Missing Authorization Header", "category": "auth", "method": method, "url": url, "headers": [], "expectedStatus": 401 },
        { "name": "Expired / Malformed Bearer Token", "category": "auth", "method": method, "url": url, "headers": [{ "key": "Authorization", "value": "Bearer invalid.jwt.token", "enabled": true }], "expectedStatus": 401 },
        { "name": "Empty JSON Body", "category": "boundary", "method": method, "url": url, "body": "{}", "expectedStatus": 400 },
        { "name": "Oversized Field & Negative Boundary", "category": "boundary", "method": method, "url": url, "body": json!({ "name": "A".repeat(512), "limit": -1, "page": 0 }).to_string(), "expectedStatus": 422 },
        { "name": "SQL Injection Probe", "category": "security", "method": method, "url": format!("{url}?q=' OR '1'='1"), "expectedStatus": 400 },
        { "name": "XSS Payload Sanitization", "category": "security", "method": method, "url": url, "body": r#"{"input":"<script>alert(1)</script>"}"#, "expectedStatus": 400 },
        { "name": "Unsupported Content-Type", "category": "protocol", "method": method, "url": url, "headers": [{ "key": "Content-Type", "value": "text/plain", "enabled": true }], "body": "plain-text", "expectedStatus": 415 }
    ]);
    let cases_json = serde_json::to_string_pretty(&cases).unwrap_or_else(|_| "[]".into());
    let md = format!("### Generated Edge Cases ({method} `{url}`)\nGenerated 7 auth, boundary, security, and protocol test cases.\n\n```json\n{cases_json}\n```");
    let mut out = ok_response("generate_edge_cases", "Edge Case Suite", "7 boundary, auth, and security cases generated.", md);
    out.cases_json = Some(cases_json);
    out
}

fn offline_generate_proxy_rule(req: &AiContextActionRequest) -> AiContextActionResponse {
    let prompt = req.prompt.trim();
    let low = prompt.to_ascii_lowercase();
    let url_pattern = regex::Regex::new(r#"https?://[^\s"'`<>)]+|/[A-Za-z0-9_.*:/{}-]+"#).ok()
        .and_then(|re| re.find(prompt).map(|m| m.as_str().trim_end_matches([',', '.', ';']).to_string()))
        .unwrap_or_else(|| "*/api/*".into());
    let status_code = regex::Regex::new(r"\b([45]\d{2}|20[014])\b").ok()
        .and_then(|re| re.captures(prompt).and_then(|c| c.get(1)).and_then(|m| m.as_str().parse::<u16>().ok()));
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..8];

    let (kind, rule) = if low.contains("mock") || low.contains("stub") || prompt.contains("模拟") {
        let st = status_code.unwrap_or(200);
        ("mock", json!({
            "id": format!("mock-ai-{uid}"), "name": if prompt.is_empty() { "AI Mock Rule" } else { prompt },
            "method": "ANY", "path": if url_pattern.starts_with('/') { url_pattern } else { "/api/mock".into() },
            "matchPrefix": true, "status": st, "delayMs": 0,
            "headers": [{ "key": "Content-Type", "value": "application/json", "enabled": true }],
            "body": json!({ "mocked": true, "status": st }).to_string(), "enabled": true, "hitCount": 0
        }))
    } else if low.contains("redirect") || low.contains("map") || prompt.contains("重定向") || prompt.contains("转发") {
        ("rewrite", json!({
            "id": format!("rw-ai-{uid}"), "name": "Redirect Rule", "enabled": true, "urlPattern": url_pattern,
            "method": "", "mode": "redirect", "targetUrl": "http://127.0.0.1:8080", "statusOverride": null,
            "setHeaders": [], "removeHeaders": [], "setQuery": [], "removeQuery": [],
            "bodyReplacement": "", "bodyFind": "", "bodyReplace": ""
        }))
    } else if low.contains("cors") || low.contains("header") || prompt.contains("请求头") || prompt.contains("响应头") {
        let mode = if low.contains("request") || prompt.contains("请求头") { "modify_request" } else { "modify_response" };
        let hdrs = if low.contains("cors") { json!([{ "key": "Access-Control-Allow-Origin", "value": "*", "enabled": true }]) }
            else { json!([{ "key": "X-Custom-Header", "value": "enabled", "enabled": true }]) };
        ("rewrite", json!({
            "id": format!("rw-ai-{uid}"), "name": "Header Rewrite Rule", "enabled": true, "urlPattern": url_pattern,
            "method": "", "mode": mode, "targetUrl": "", "statusOverride": status_code,
            "setHeaders": hdrs, "removeHeaders": [], "setQuery": [], "removeQuery": [],
            "bodyReplacement": "", "bodyFind": "", "bodyReplace": ""
        }))
    } else {
        ("rewrite", json!({
            "id": format!("rw-ai-{uid}"), "name": "Response Rewrite Rule", "enabled": true, "urlPattern": url_pattern,
            "method": "", "mode": "replace_response", "targetUrl": "", "statusOverride": status_code.or(Some(200)),
            "setHeaders": [{ "key": "Content-Type", "value": "application/json", "enabled": true }],
            "removeHeaders": [], "setQuery": [], "removeQuery": [],
            "bodyReplacement": r#"{"ok":true,"rewritten":true}"#, "bodyFind": "", "bodyReplace": ""
        }))
    };

    let rule_json = serde_json::to_string_pretty(&rule).unwrap_or_else(|_| "{}".into());
    let md = format!("### Generated {kind} Rule\n\n```json\n{rule_json}\n```");
    let mut out = ok_response("generate_proxy_rule", format!("Generated {kind} Rule"), format!("Created {kind} rule from prompt."), md);
    out.rule_json = Some(rule_json);
    out
}

fn offline_diagnose_traffic(req: &AiContextActionRequest) -> AiContextActionResponse {
    let entries: Vec<Value> = serde_json::from_str(req.traffic_json.trim()).unwrap_or_default();
    let mut anomalies = Vec::new();
    let mut url_counts: HashMap<String, usize> = HashMap::new();
    for item in &entries {
        let method = item.get("method").and_then(Value::as_str).unwrap_or("GET");
        let url = item.get("url").and_then(Value::as_str).unwrap_or("");
        let status = item.get("status").and_then(Value::as_u64).unwrap_or(0) as u16;
        let dur = item.get("durationMs").or_else(|| item.get("duration_ms")).and_then(Value::as_u64).unwrap_or(0);
        let size = item.get("sizeBytes").or_else(|| item.get("size_bytes")).and_then(Value::as_u64).unwrap_or(0);
        *url_counts.entry(format!("{method} {url}")).or_default() += 1;

        if status == 0 || status >= 500 {
            anomalies.push(json!({ "severity": "high", "category": "server_error", "method": method, "url": url, "status": status, "durationMs": dur, "detail": format!("Failed with HTTP {status}"), "recommendation": "Inspect upstream logs and retry policy." }));
        } else if status >= 400 {
            anomalies.push(json!({ "severity": "medium", "category": "client_error", "method": method, "url": url, "status": status, "durationMs": dur, "detail": format!("Client error HTTP {status}"), "recommendation": "Validate auth headers, route path, and payload." }));
        }
        if dur >= 1_000 {
            anomalies.push(json!({ "severity": if dur >= 3_000 { "high" } else { "medium" }, "category": "high_latency", "method": method, "url": url, "status": status, "durationMs": dur, "detail": format!("Slow response ({dur}ms)"), "recommendation": "Profile backend query, enable caching, or paginate." }));
        }
        if size >= 1_048_576 {
            anomalies.push(json!({ "severity": "low", "category": "large_payload", "method": method, "url": url, "status": status, "sizeBytes": size, "detail": format!("Large payload ({size} bytes)"), "recommendation": "Enable gzip/brotli compression or field projection." }));
        }
    }
    for (key, count) in url_counts {
        if count >= 5 {
            anomalies.push(json!({ "severity": "medium", "category": "request_storm", "endpoint": key, "count": count, "detail": format!("Repeated {count} times in capture window"), "recommendation": "Deduplicate or debounce client calls." }));
        }
    }
    let anomalies_json = serde_json::to_string_pretty(&anomalies).unwrap_or_else(|_| "[]".into());
    let summary = format!("Analyzed {} traffic entries; found {} anomalies.", entries.len(), anomalies.len());
    let md = format!("### Traffic Anomaly Triage\n{summary}\n\n```json\n{anomalies_json}\n```");
    let mut out = ok_response("diagnose_traffic_anomaly", "Traffic Anomaly Triage", summary, md);
    out.anomalies_json = Some(anomalies_json);
    out
}

async fn enhance_with_llm(req: &AiContextActionRequest, mut base: AiContextActionResponse, provider: &str) -> Result<AiContextActionResponse, ApiForgeError> {
    let endpoint = if !req.base_url.trim().is_empty() { req.base_url.trim().to_string() }
        else if provider == "ollama" { "http://localhost:11434/v1/chat/completions".into() }
        else { "https://api.openai.com/v1/chat/completions".into() };
    let parsed = url::Url::parse(&endpoint).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid AI endpoint URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiForgeError::InvalidUrl("AI endpoint must use http:// or https://".into()));
    }
    let model = if !req.model.trim().is_empty() { req.model.trim() } else if provider == "ollama" { "llama3.2" } else { "gpt-4o-mini" };
    let lang = if req.language.trim().is_empty() { "en" } else { req.language.trim() };
    let sys = format!("You are ApiForge's API diagnostics assistant. Reply concisely in {lang} and include one valid ```json block for action {}.", req.action);
    let user = format!("Action: {}\nPrompt: {}\nRequest:\n{}\nResponse:\n{}\nTraffic:\n{}", req.action, req.prompt, req.request_json, req.response_json, req.traffic_json);
    let mut rb = shared_client(false)?.post(parsed.as_str()).timeout(AI_TIMEOUT).header("Content-Type", "application/json");
    if !req.api_key.trim().is_empty() { rb = rb.header("Authorization", format!("Bearer {}", req.api_key.trim())); }
    let payload = json!({ "model": model, "temperature": 0.2, "messages": [{ "role": "system", "content": sys }, { "role": "user", "content": user }] });
    let resp = rb.body(payload.to_string()).send().await
        .map_err(|_| ApiForgeError::Http(format!("AI request to {} failed", parsed.host_str().unwrap_or("endpoint"))))?;
    let status = resp.status().as_u16();
    let (bytes, _) = read_response_body_capped(resp, MAX_AI_RESP_BYTES).await?;
    if status >= 400 {
        base.error = Some(format!("Provider returned HTTP {status}; fell back to offline analysis"));
        return Ok(base);
    }
    let parsed_resp: Value = serde_json::from_slice(&bytes).map_err(|e| ApiForgeError::Http(format!("invalid AI response JSON: {e}")))?;
    let content = parsed_resp.pointer("/choices/0/message/content").and_then(Value::as_str).unwrap_or("").to_string();
    if !content.is_empty() {
        if let Some(block) = extract_json_block(&content) {
            match req.action.trim() {
                "diagnose_error" => base.patch_json = Some(block),
                "generate_edge_cases" => base.cases_json = Some(block),
                "generate_proxy_rule" => base.rule_json = Some(block),
                "diagnose_traffic_anomaly" => base.anomalies_json = Some(block),
                _ => {}
            }
        }
        base.mode = provider.into();
        base.markdown = content;
    }
    Ok(base)
}

pub async fn run_ai_context_action(req: AiContextActionRequest) -> Result<AiContextActionResponse, ApiForgeError> {
    let base = match req.action.trim() {
        "diagnose_error" => offline_diagnose_error(&req),
        "generate_edge_cases" => offline_generate_edge_cases(&req),
        "generate_proxy_rule" => offline_generate_proxy_rule(&req),
        "diagnose_traffic_anomaly" => offline_diagnose_traffic(&req),
        other => return Ok(AiContextActionResponse {
            ok: false, action: other.into(), mode: "offline".into(), title: "Unsupported Action".into(),
            summary: format!("Unknown action: {other}"), markdown: String::new(),
            patch_json: None, cases_json: None, rule_json: None, anomalies_json: None,
            error: Some(format!("unknown AI context action: {other}")),
        }),
    };
    let provider = req.provider.trim().to_ascii_lowercase();
    if provider.is_empty() || provider == "offline" || (req.api_key.trim().is_empty() && provider != "ollama") {
        return Ok(base);
    }
    enhance_with_llm(&req, base, &provider).await
}

#[cfg(test)]
#[path = "ai_context_actions_tests.rs"]
mod tests;
