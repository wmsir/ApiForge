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
pub struct AiAssistRequest {
    pub action: String,
    #[serde(default)] pub prompt: String,
    #[serde(default)] pub request_json: String,
    #[serde(default)] pub response_json: String,
    #[serde(default = "default_offline")] pub provider: String,
    #[serde(default)] pub base_url: String,
    #[serde(default)] pub api_key: String,
    #[serde(default)] pub model: String,
    #[serde(default)] pub language: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAssistResponse {
    pub ok: bool, pub mode: String, pub title: String, pub markdown: String,
    #[serde(default)] pub generated_json: Option<String>,
    #[serde(default)] pub generated_script: Option<String>,
    #[serde(default)] pub error: Option<String>,
}

fn extract_fenced_block(md: &str, langs: &[&str]) -> Option<String> {
    let mut rest = md;
    while let Some(pos) = rest.find("```") {
        let after = &rest[pos + 3..];
        let nl = after.find('\n')?;
        let tag = after[..nl].trim().to_ascii_lowercase();
        let body = &after[nl + 1..];
        let end = body.find("```")?;
        if langs.is_empty() || langs.iter().any(|l| tag == *l) {
            let trimmed = body[..end].trim();
            if !trimmed.is_empty() { return Some(trimmed.to_string()); }
        }
        rest = &body[end + 3..];
    }
    None
}

fn infer_method(prompt: &str) -> &'static str {
    let upper = prompt.to_ascii_uppercase();
    for m in ["DELETE", "PATCH", "POST", "PUT", "HEAD", "OPTIONS", "GET"] {
        if upper.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| w == m) { return m; }
    }
    let low = prompt.to_ascii_lowercase();
    if low.contains("create") || low.contains("submit") || low.contains("register") || prompt.contains("创建") || prompt.contains("新增") { "POST" }
    else if low.contains("update") || low.contains("replace") || prompt.contains("更新") { "PUT" }
    else if low.contains("delete") || low.contains("remove") || prompt.contains("删除") { "DELETE" }
    else if low.contains("modify") || prompt.contains("修改") { "PATCH" }
    else { "GET" }
}

fn offline_generate_request(req: &AiAssistRequest) -> AiAssistResponse {
    let prompt = req.prompt.trim();
    let method = infer_method(prompt);
    let url = regex::Regex::new(r#"https?://[^\s"'`<>)]+"#).ok()
        .and_then(|re| re.find(prompt).map(|m| m.as_str().trim_end_matches([',', '.', ';']).to_string()))
        .or_else(|| regex::Regex::new(r#"(/[A-Za-z0-9_./:{}-]+)"#).ok()
            .and_then(|re| re.find(prompt).map(|m| format!("https://api.example.com{}", m.as_str()))))
        .unwrap_or_else(|| "https://api.example.com/v1/resources".into());
    let low = prompt.to_ascii_lowercase();
    let mut headers = vec![json!({ "key": "Accept", "value": "application/json", "enabled": true })];
    let auth = if low.contains("bearer") || low.contains("jwt") || low.contains("token") {
        headers.push(json!({ "key": "Authorization", "value": "Bearer {{token}}", "enabled": true }));
        json!({ "type": "bearer", "token": "{{token}}" })
    } else if low.contains("api key") || low.contains("x-api-key") || low.contains("apikey") {
        headers.push(json!({ "key": "X-API-Key", "value": "{{apiKey}}", "enabled": true }));
        json!({ "type": "api_key", "key": "X-API-Key", "value": "{{apiKey}}", "in_location": "header" })
    } else if low.contains("basic") {
        json!({ "type": "basic", "username": "{{username}}", "password": "{{password}}" })
    } else { json!({ "type": "none" }) };
    let embedded = prompt.find('{').and_then(|s| prompt.rfind('}').filter(|&e| e > s).map(|e| &prompt[s..=e]))
        .and_then(|sub| serde_json::from_str::<Value>(sub).ok());
    let body = if matches!(method, "POST" | "PUT" | "PATCH") {
        headers.push(json!({ "key": "Content-Type", "value": "application/json", "enabled": true }));
        let sample = embedded.unwrap_or_else(|| json!({ "name": "sample", "enabled": true }));
        json!({ "mode": "json", "content": serde_json::to_string_pretty(&sample).unwrap_or_else(|_| "{}".into()) })
    } else { json!({ "mode": "none" }) };
    let draft = json!({ "name": format!("{method} {}", url.split('?').next().unwrap_or(&url)), "method": method, "url": url, "headers": headers, "auth": auth, "body": body });
    let generated_json = serde_json::to_string_pretty(&draft).unwrap_or_else(|_| "{}".into());
    let markdown = format!("### Draft Request ({method})\n- **URL**: `{url}`\n- **Mode**: Offline smart synthesizer\n\n```json\n{generated_json}\n```");
    AiAssistResponse { ok: true, mode: "offline".into(), title: format!("Generated {method} Request"), markdown, generated_json: Some(generated_json), generated_script: None, error: None }
}

fn parse_resp_envelope(raw: &str) -> (Option<u16>, Option<u64>, Option<Value>, String) {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        if let Some(o) = v.as_object().filter(|o| o.contains_key("status") && o.contains_key("body")) {
            let st = o.get("status").and_then(Value::as_u64).map(|n| n as u16);
            let dur = o.get("durationMs").or_else(|| o.get("duration_ms")).and_then(Value::as_u64);
            let body_s = o.get("body").and_then(Value::as_str).unwrap_or("").to_string();
            return (st, dur, serde_json::from_str::<Value>(&body_s).ok(), body_s);
        }
        return (None, None, Some(v), trimmed.into());
    }
    (None, None, None, trimmed.into())
}

fn offline_generate_tests(req: &AiAssistRequest) -> AiAssistResponse {
    let (status_opt, dur_opt, json_body, raw_body) = parse_resp_envelope(&req.response_json);
    let st = status_opt.unwrap_or(200);
    let sla = dur_opt.map(|d| d.saturating_mul(3).clamp(500, 5_000)).unwrap_or(1_500);
    let mut lines = vec![
        format!("pm.test(\"Status code is {st}\", () => {{\n  pm.response.to.have.status({st});\n}});"),
        format!("pm.test(\"Response time under {sla}ms\", () => {{\n  pm.expect(pm.response.responseTime).to.be.below({sla});\n}});"),
    ];
    if let Some(val) = &json_body {
        let mut checks = vec!["  const data = pm.response.json();".to_string()];
        match val {
            Value::Object(map) => {
                checks.push("  pm.expect(data).to.be.an(\"object\");".into());
                for (k, v) in map.iter().take(6) {
                    let sk = serde_json::to_string(k).unwrap_or_else(|_| "\"\"".into());
                    checks.push(format!("  pm.expect(data).to.have.property({sk});"));
                    if matches!(k.as_str(), "ok" | "success" | "status" | "code") && (v.is_boolean() || v.is_number()) {
                        checks.push(format!("  pm.expect(data[{sk}]).to.eql({v});"));
                    }
                }
            }
            Value::Array(arr) => {
                checks.push("  pm.expect(Array.isArray(data)).to.eql(true);".into());
                if !arr.is_empty() { checks.push("  pm.expect(data.length).to.be.above(0);".into()); }
            }
            _ => checks.push("  pm.expect(data).to.not.eql(null);".into()),
        }
        lines.push(format!("pm.test(\"Response body schema\", () => {{\n{}\n}});", checks.join("\n")));
    } else if !raw_body.is_empty() {
        lines.push("pm.test(\"Response body is non-empty\", () => {\n  pm.expect(pm.response.text().length).to.be.above(0);\n});".into());
    }
    let script = lines.join("\n\n");
    let markdown = format!("### Generated Test Suite\nGenerated from status `{st}` and response structure:\n\n```javascript\n{script}\n```");
    AiAssistResponse { ok: true, mode: "offline".into(), title: "Generated Assertions".into(), markdown, generated_json: None, generated_script: Some(script), error: None }
}

fn offline_diagnose_error(req: &AiAssistRequest) -> AiAssistResponse {
    let (status_opt, _, _, body_text) = parse_resp_envelope(&req.response_json);
    let combined = format!("{} {}", req.prompt, body_text).to_ascii_lowercase();
    let (cause, fixes): (&str, &[&str]) = match status_opt {
        Some(400) => ("400 Bad Request — malformed payload or invalid Content-Type.", &["Validate JSON syntax and required fields.", "Ensure `Content-Type` matches the body format."]),
        Some(401) => ("401 Unauthorized — missing, malformed, or expired credentials.", &["Check `Authorization` header prefix (`Bearer ` / `Basic `) and expiry.", "Verify environment variables such as `{{token}}` are populated."]),
        Some(403) => ("403 Forbidden — insufficient permissions or blocked by CORS/WAF.", &["Verify account role/scopes for this route.", "Check `Origin` header and API key allowlists."]),
        Some(404) => ("404 Not Found — endpoint path, route parameter, or base URL not found.", &["Confirm base URL prefix (`/v1`, `/api`) and trailing slash.", "Check path parameter values and HTTP verb."]),
        Some(405) => ("405 Method Not Allowed — HTTP method is rejected by this route.", &["Inspect the `Allow` response header for supported methods."]),
        Some(415) => ("415 Unsupported Media Type — unsupported `Content-Type` header.", &["Set `Content-Type` to the expected media type (e.g. `application/json`)."]),
        Some(422) => ("422 Unprocessable Entity — business or schema validation failed.", &["Review field types, ranges, and error details in the response."]),
        Some(429) => ("429 Too Many Requests — rate limit exceeded.", &["Inspect `Retry-After` / rate-limit headers and back off retries."]),
        Some(500..=599) => ("5xx Server/Upstream Error — backend exception or gateway failure.", &["Check server logs using `X-Request-Id` / trace headers.", "Verify upstream availability and retry idempotent calls."]),
        _ if combined.contains("cors") => ("CORS Policy Block — missing `Access-Control-Allow-Origin` response headers.", &["Return CORS allow headers on OPTIONS preflight and main responses."]),
        _ if combined.contains("tls") || combined.contains("cert") || combined.contains("ssl") => ("TLS / Certificate Verification Failure — untrusted CA or hostname mismatch.", &["Verify server certificate chain and SAN.", "Attach a custom CA or client certificate if using internal PKI."]),
        _ if combined.contains("timeout") || combined.contains("timed out") => ("Request Timeout — upstream did not respond before deadline.", &["Verify host/port reachability and proxy configuration.", "Increase request timeout for slow queries."]),
        _ => ("General Request Diagnostic — no explicit error status detected.", &["Verify URL scheme, DNS resolution, headers, and payload schema.", "Use the capture proxy to inspect exact wire traffic."]),
    };
    let bullets = fixes.iter().map(|f| format!("- {f}")).collect::<Vec<_>>().join("\n");
    AiAssistResponse {
        ok: true, mode: "offline".into(), title: "Diagnostic Report".into(),
        markdown: format!("### Error Diagnosis\n**Likely Cause**: {cause}\n\n#### Recommended Checks\n{bullets}"),
        generated_json: None, generated_script: None, error: None,
    }
}

fn collect_schema_rows(v: &Value, prefix: &str, depth: u8, rows: &mut Vec<(String, &'static str, String)>) {
    if depth > 2 || rows.len() >= 24 { return; }
    match v {
        Value::Object(map) => for (k, child) in map {
            let path = if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") };
            let ty = match child { Value::String(_) => "string", Value::Number(_) => "number", Value::Bool(_) => "boolean", Value::Array(_) => "array", Value::Object(_) => "object", Value::Null => "null" };
            let sample = match child { Value::Object(_) => "{...}".into(), Value::Array(a) => format!("[{} items]", a.len()), o => o.to_string().chars().take(40).collect() };
            rows.push((path.clone(), ty, sample));
            if child.is_object() { collect_schema_rows(child, &path, depth + 1, rows); }
        },
        Value::Array(arr) => if let Some(first) = arr.first() { collect_schema_rows(first, &format!("{prefix}[]"), depth + 1, rows); },
        _ => {}
    }
}

fn offline_document_endpoint(req: &AiAssistRequest) -> AiAssistResponse {
    let rq: Value = serde_json::from_str(req.request_json.trim()).unwrap_or_else(|_| json!({}));
    let method = rq.get("method").and_then(Value::as_str).unwrap_or("GET").to_ascii_uppercase();
    let url = rq.get("url").and_then(Value::as_str).unwrap_or("https://api.example.com/endpoint");
    let (status_opt, _, resp_json, _) = parse_resp_envelope(&req.response_json);
    let mut md = format!("## `{method}` {url}\n\n");
    if let Some(hdrs) = rq.get("headers").and_then(Value::as_array).filter(|a| !a.is_empty()) {
        md.push_str("### Request Headers\n| Header | Value |\n| --- | --- |\n");
        for h in hdrs.iter().take(12) {
            if let Some(k) = h.get("key").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                md.push_str(&format!("| `{k}` | `{}` |\n", h.get("value").and_then(Value::as_str).unwrap_or("")));
            }
        }
        md.push('\n');
    }
    if let Some(v) = resp_json.as_ref() {
        let mut rows = Vec::new();
        collect_schema_rows(v, "", 0, &mut rows);
        md.push_str(&format!("### Response Schema (HTTP {})\n", status_opt.unwrap_or(200)));
        if !rows.is_empty() {
            md.push_str("| Field | Type | Example |\n| --- | --- |\n");
            for (f, t, ex) in rows { md.push_str(&format!("| `{f}` | `{t}` | `{}` |\n", ex.replace('|', "\\|"))); }
            md.push('\n');
        }
    }
    md.push_str(&format!("### Quick Example\n```bash\ncurl -X {method} \"{url}\"\n```"));
    AiAssistResponse { ok: true, mode: "offline".into(), title: format!("Docs: {method} {url}"), markdown: md, generated_json: None, generated_script: None, error: None }
}

async fn call_byok_provider(req: &AiAssistRequest, provider: &str) -> Result<AiAssistResponse, ApiForgeError> {
    let is_anthropic = provider == "anthropic";
    let endpoint = if !req.base_url.trim().is_empty() { req.base_url.trim().to_string() }
        else if provider == "ollama" { "http://localhost:11434/v1/chat/completions".into() }
        else if is_anthropic { "https://api.anthropic.com/v1/messages".into() }
        else { "https://api.openai.com/v1/chat/completions".into() };
    let parsed = url::Url::parse(&endpoint).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid AI endpoint URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") { return Err(ApiForgeError::InvalidUrl("AI endpoint must use http:// or https://".into())); }
    let model = if !req.model.trim().is_empty() { req.model.trim() } else if provider == "ollama" { "llama3.2" } else if is_anthropic { "claude-3-5-sonnet-latest" } else { "gpt-4o-mini" };
    let lang = if req.language.trim().is_empty() { "en" } else { req.language.trim() };
    let sys = format!("You are ApiForge's API engineering assistant. Respond concisely in {lang}. For generate_request include a ```json block; for generate_tests include a ```javascript block using pm.test.");
    let user_msg = format!("Action: {}\nPrompt: {}\nRequest:\n{}\nResponse:\n{}", req.action, req.prompt, req.request_json, req.response_json);

    let mut rb = shared_client(false)?.post(parsed.as_str()).timeout(AI_TIMEOUT).header("Content-Type", "application/json");
    let payload = if is_anthropic {
        if !req.api_key.trim().is_empty() { rb = rb.header("x-api-key", req.api_key.trim()); }
        rb = rb.header("anthropic-version", "2023-06-01");
        json!({ "model": model, "max_tokens": 1200, "system": sys, "messages": [{ "role": "user", "content": user_msg }] })
    } else {
        if !req.api_key.trim().is_empty() { rb = rb.header("Authorization", format!("Bearer {}", req.api_key.trim())); }
        json!({ "model": model, "temperature": 0.2, "messages": [{ "role": "system", "content": sys }, { "role": "user", "content": user_msg }] })
    };
    let resp = rb.body(payload.to_string()).send().await
        .map_err(|_| ApiForgeError::Http(format!("AI provider request to {} failed", parsed.host_str().unwrap_or("endpoint"))))?;
    let status = resp.status().as_u16();
    let (bytes, _) = read_response_body_capped(resp, MAX_AI_RESP_BYTES).await?;
    if status >= 400 {
        return Ok(AiAssistResponse { ok: false, mode: provider.into(), title: "AI Request Failed".into(), markdown: String::new(), generated_json: None, generated_script: None, error: Some(format!("Provider returned HTTP {status}")) });
    }
    let parsed_resp: Value = serde_json::from_slice(&bytes).map_err(|e| ApiForgeError::Http(format!("invalid AI provider JSON response: {e}")))?;
    let content = if is_anthropic { parsed_resp.pointer("/content/0/text") } else { parsed_resp.pointer("/choices/0/message/content") }
        .and_then(Value::as_str).unwrap_or("").to_string();
    let generated_json = (req.action == "generate_request").then(|| extract_fenced_block(&content, &["json"])).flatten();
    let generated_script = (req.action == "generate_tests").then(|| extract_fenced_block(&content, &["javascript", "js"])).flatten();
    Ok(AiAssistResponse { ok: true, mode: provider.into(), title: format!("AI {}", req.action), markdown: content, generated_json, generated_script, error: None })
}

/// Runs either the deterministic offline API assistant or a BYOK (OpenAI / Ollama / Anthropic / Custom) model.
pub async fn run_ai_assist(req: AiAssistRequest) -> Result<AiAssistResponse, ApiForgeError> {
    let provider = req.provider.trim().to_ascii_lowercase();
    if provider.is_empty() || provider == "offline" || (req.api_key.trim().is_empty() && provider != "ollama") {
        return Ok(match req.action.trim() {
            "generate_request" => offline_generate_request(&req),
            "generate_tests" => offline_generate_tests(&req),
            "diagnose_error" => offline_diagnose_error(&req),
            "document_endpoint" => offline_document_endpoint(&req),
            other => AiAssistResponse { ok: false, mode: "offline".into(), title: "Unsupported Action".into(), markdown: String::new(), generated_json: None, generated_script: None, error: Some(format!("unknown AI action: {other}")) },
        });
    }
    call_byok_provider(&req, &provider).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn base_req(action: &str) -> AiAssistRequest {
        AiAssistRequest { action: action.into(), prompt: String::new(), request_json: String::new(), response_json: String::new(), provider: "offline".into(), base_url: String::new(), api_key: String::new(), model: String::new(), language: "en".into() }
    }

    #[tokio::test]
    async fn runs_all_four_offline_modes_and_byok_loopback() {
        let mut r1 = base_req("generate_request"); r1.prompt = "POST https://api.acme.test/v1/users with bearer token {\"name\":\"Ada\"}".into();
        let o1 = run_ai_assist(r1).await.expect("gen req");
        assert!(o1.ok && o1.mode == "offline" && o1.generated_json.as_deref().unwrap_or("").contains("api.acme.test"));
        let mut r2 = base_req("generate_tests"); r2.response_json = r#"{"status":201,"durationMs":45,"body":"{\"ok\":true,\"id\":10}"}"#.into();
        let o2 = run_ai_assist(r2).await.expect("gen tests");
        assert!(o2.ok && o2.generated_script.as_deref().unwrap_or("").contains("have.status(201)"));
        let mut r3 = base_req("diagnose_error"); r3.response_json = r#"{"status":401,"body":"expired"}"#.into();
        assert!(run_ai_assist(r3).await.expect("diag").markdown.contains("401 Unauthorized"));
        let mut r4 = base_req("document_endpoint");
        r4.request_json = r#"{"method":"GET","url":"https://api.acme.test/v1/items","headers":[{"key":"Accept","value":"application/json"}]}"#.into();
        r4.response_json = r#"{"status":200,"body":"{\"total\":3,\"items\":[]}"}"#.into();
        assert!(run_ai_assist(r4).await.expect("docs").markdown.contains("| `total` | `number` |"));

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            if let Ok((mut s, _)) = listener.accept().await {
                let mut buf = [0u8; 4096]; let n = s.read(&mut buf).await.unwrap_or(0);
                assert!(String::from_utf8_lossy(&buf[..n]).contains("Bearer sk-secret-test"));
                let body = r#"{"choices":[{"message":{"content":"```javascript\npm.test(\"ok\",()=>{});\n```"}}]}"#;
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = s.write_all(resp.as_bytes()).await;
            }
        });
        let mut r5 = base_req("generate_tests");
        r5.provider = "openai".into(); r5.base_url = format!("http://{addr}/v1/chat/completions"); r5.api_key = "sk-secret-test".into();
        let o5 = run_ai_assist(r5).await.expect("byok");
        assert!(o5.ok && o5.mode == "openai" && o5.generated_script.as_deref().unwrap_or("").contains("pm.test") && !o5.markdown.contains("sk-secret-test"));
    }
}
