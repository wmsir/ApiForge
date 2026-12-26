use std::time::Duration;

use apiforge_core::net::http_client::shared_client;
use serde_json::{json, Value};

const WEBHOOK_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebhookProvider { Feishu, DingTalk, WeCom, Slack, GenericJson }

#[derive(Debug, Clone)]
pub struct WebhookSummary<'a> {
    pub kind: &'a str,
    pub name: &'a str,
    pub total_steps: usize,
    pub passed_steps: usize,
    pub failed_steps: usize,
    pub duration_ms: u64,
    pub failed_names: &'a [String],
}

fn extract_host(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("webhook URL must not be empty or contain whitespace/control characters".into());
    }
    let rest = trimmed.strip_prefix("https://").or_else(|| trimmed.strip_prefix("http://"))
        .ok_or_else(|| "webhook URL must start with http:// or https://".to_string())?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if let Some(v6) = host_port.strip_prefix('[') { v6.split(']').next().unwrap_or("") } else { host_port.split(':').next().unwrap_or("") };
    if host.is_empty() { return Err("webhook URL is missing a valid host".into()); }
    Ok(host.to_ascii_lowercase())
}

/// Detects the webhook vendor format from the target hostname.
pub fn detect_provider(url: &str) -> WebhookProvider {
    let Ok(host) = extract_host(url) else { return WebhookProvider::GenericJson; };
    if host == "open.feishu.cn" || host.ends_with(".feishu.cn") || host == "open.larksuite.com" || host.ends_with(".larksuite.com") {
        WebhookProvider::Feishu
    } else if host == "oapi.dingtalk.com" || host.ends_with(".dingtalk.com") {
        WebhookProvider::DingTalk
    } else if host == "qyapi.weixin.qq.com" {
        WebhookProvider::WeCom
    } else if host == "hooks.slack.com" || host.ends_with(".slack.com") {
        WebhookProvider::Slack
    } else {
        WebhookProvider::GenericJson
    }
}

fn format_summary_text(summary: &WebhookSummary<'_>) -> (String, String) {
    let status = if summary.failed_steps == 0 { "PASS" } else { "FAIL" };
    let title = format!("[{status}] ApiForge {} '{}'", summary.kind, summary.name);
    let mut text = format!(
        "{title} — {}/{} passed ({} failed) in {} ms",
        summary.passed_steps, summary.total_steps, summary.failed_steps, summary.duration_ms
    );
    if !summary.failed_names.is_empty() {
        let preview: Vec<&str> = summary.failed_names.iter().take(5).map(String::as_str).collect();
        let extra = summary.failed_names.len().saturating_sub(preview.len());
        let suffix = if extra > 0 { format!(" (+{extra} more)") } else { String::new() };
        text.push_str(&format!("\nFailed steps: {}{suffix}", preview.join(", ")));
    }
    (title, text)
}

/// Formats a provider-specific JSON payload for Feishu, DingTalk, WeCom, Slack, or generic webhooks.
pub fn build_webhook_payload(url: &str, summary: &WebhookSummary<'_>) -> Value {
    let (title, text) = format_summary_text(summary);
    let md = format!("### {title}\n\n{text}");
    match detect_provider(url) {
        WebhookProvider::Feishu => json!({ "msg_type": "text", "content": { "text": text } }),
        WebhookProvider::DingTalk => json!({ "msgtype": "markdown", "markdown": { "title": title, "text": md } }),
        WebhookProvider::WeCom => json!({ "msgtype": "markdown", "markdown": { "content": md } }),
        WebhookProvider::Slack => json!({ "text": text }),
        WebhookProvider::GenericJson => json!({
            "event": "apiforge.cli.completed", "kind": summary.kind, "name": summary.name,
            "passed": summary.failed_steps == 0, "totalSteps": summary.total_steps,
            "passedSteps": summary.passed_steps, "failedSteps": summary.failed_steps,
            "durationMs": summary.duration_ms, "failedNames": summary.failed_names, "summary": text
        }),
    }
}

/// Sends a completion webhook notification unless `on_fail_only` is set and all steps passed.
pub async fn send_webhook(url: &str, on_fail_only: bool, summary: &WebhookSummary<'_>) -> Result<bool, String> {
    if on_fail_only && summary.failed_steps == 0 { return Ok(false); }
    let trimmed = url.trim();
    extract_host(trimmed)?;
    let body = serde_json::to_string(&build_webhook_payload(trimmed, summary)).map_err(|e| format!("webhook JSON error: {e}"))?;
    let client = shared_client(false).map_err(|e| format!("HTTP client error: {e}"))?;
    let resp = client.post(trimmed).header("Content-Type", "application/json").body(body).timeout(WEBHOOK_TIMEOUT)
        .send().await.map_err(|e| format!("webhook request failed: {e}"))?;
    let code = resp.status().as_u16();
    if !(200..300).contains(&code) {
        let snippet: String = resp.text().await.unwrap_or_default().chars().take(160).collect();
        return Err(format!("webhook HTTP {code}: {}", snippet.trim()));
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn sample_summary(failed: usize, names: &[String]) -> WebhookSummary<'_> {
        WebhookSummary { kind: "run", name: "Payments API", total_steps: 4, passed_steps: 4 - failed, failed_steps: failed, duration_ms: 180, failed_names: names }
    }

    #[test]
    fn formats_all_supported_webhook_providers() {
        let fails = vec!["Create Order".to_string()];
        let sum = sample_summary(1, &fails);
        let feishu = build_webhook_payload("https://open.feishu.cn/open-apis/bot/v2/hook/abc", &sum);
        assert_eq!(feishu["msg_type"], "text");
        assert!(feishu["content"]["text"].as_str().unwrap().contains("Create Order"));
        let ding = build_webhook_payload("https://oapi.dingtalk.com/robot/send?access_token=t", &sum);
        assert_eq!(ding["msgtype"], "markdown");
        assert!(ding["markdown"]["title"].as_str().unwrap().contains("[FAIL]"));
        let wecom = build_webhook_payload("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k", &sum);
        assert_eq!(wecom["msgtype"], "markdown");
        assert!(wecom["markdown"]["content"].as_str().unwrap().contains("Payments API"));
        let slack = build_webhook_payload("https://hooks.slack.com/services/T/B/X", &sum);
        assert!(slack["text"].as_str().unwrap().contains("3/4 passed"));
        let generic = build_webhook_payload("https://ci.example.internal/hooks/apiforge", &sum);
        assert_eq!((generic["event"].as_str(), generic["passed"].as_bool(), generic["failedSteps"].as_u64()), (Some("apiforge.cli.completed"), Some(false), Some(1)));
    }

    #[tokio::test]
    async fn delivers_webhook_and_respects_on_fail_filter() {
        let ok_sum = sample_summary(0, &[]);
        assert!(!send_webhook("http://127.0.0.1:9/skip", true, &ok_sum).await.expect("skip"));
        assert!(send_webhook("ftp://invalid.host/hook", false, &ok_sum).await.is_err());

        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = srv.accept().await.expect("accept");
            let (mut buf, mut chunk) = (Vec::new(), [0u8; 2048]);
            loop {
                let n = sock.read(&mut chunk).await.expect("read");
                if n == 0 { break; }
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let cl = String::from_utf8_lossy(&buf[..pos]).lines()
                        .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("content-length")).and_then(|(_, v)| v.trim().parse::<usize>().ok()))
                        .unwrap_or(0);
                    if buf.len() >= pos + 4 + cl { break; }
                }
            }
            sock.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").await.expect("write");
            String::from_utf8_lossy(&buf).into_owned()
        });
        let fails = vec!["Checkout".to_string()];
        let fail_sum = sample_summary(1, &fails);
        assert!(send_webhook(&format!("http://127.0.0.1:{port}/hook"), true, &fail_sum).await.expect("deliver"));
        let received = server.await.expect("srv");
        assert!(received.starts_with("POST /hook HTTP/1.1") && received.contains("\"failedSteps\":1") && received.contains("Checkout"));
    }
}
