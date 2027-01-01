use std::collections::HashMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::error::ApiForgeError;

const DEFAULT_TIMEOUT_SECS: u64 = 120;
const MIN_TIMEOUT_SECS: u64 = 5;
const MAX_TIMEOUT_SECS: u64 = 300;
const READ_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REQ_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2CallbackStartRequest {
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub expected_state: String,
    #[serde(default = "default_timeout_secs")]
    pub timeout_secs: u64,
}

fn default_timeout_secs() -> u64 {
    DEFAULT_TIMEOUT_SECS
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2CallbackResult {
    pub ok: bool,
    pub redirect_uri: String,
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
    pub error_description: Option<String>,
}

fn escape_html(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn render_callback_html(success: bool, heading: &str, detail: &str) -> String {
    let accent = if success { "#34d399" } else { "#f87171" };
    let border = if success { "#065f46" } else { "#7f1d1d" };
    let h = escape_html(heading);
    let d = escape_html(detail);
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"/>\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"/>\
         <title>ApiForge Authorization</title>\
         <style>body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;\
         background:#0b1120;color:#e2e8f0;font:14px/1.5 system-ui,-apple-system,sans-serif}}\
         main{{max-width:440px;padding:28px 32px;border-radius:14px;background:#111a2e;\
         border:1px solid {border};text-align:center}}h1{{margin:0 0 10px;font-size:18px;color:{accent}}}\
         p{{margin:0;color:#94a3b8}}</style></head>\
         <body><main><h1>{h}</h1><p>{d}</p></main></body></html>"
    )
}

async fn write_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = tokio::time::timeout(READ_TIMEOUT, stream.write_all(resp.as_bytes())).await;
    let _ = tokio::time::timeout(READ_TIMEOUT, stream.flush()).await;
    let _ = stream.shutdown().await;
}

async fn read_request_line(stream: &mut TcpStream) -> Option<(String, String)> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while buf.len() < MAX_REQ_BYTES {
        match tokio::time::timeout(READ_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(n)) => {
                let remain = MAX_REQ_BYTES - buf.len();
                buf.extend_from_slice(&chunk[..n.min(remain)]);
                if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
        }
    }
    if buf.is_empty() {
        return None;
    }
    let first_line = String::from_utf8_lossy(&buf).lines().next()?.to_string();
    let mut parts = first_line.split_whitespace();
    let method = parts.next()?.to_ascii_uppercase();
    let target = parts.next()?.to_string();
    Some((method, target))
}

fn non_empty(map: &HashMap<String, String>, key: &str) -> Option<String> {
    map.get(key).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub(crate) async fn listen_on_bound_listener(
    listener: TcpListener,
    expected_state: &str,
    timeout: Duration,
) -> Result<OAuth2CallbackResult, ApiForgeError> {
    let port = listener.local_addr()?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let expected = expected_state.trim().to_string();

    let wait_res = tokio::time::timeout(timeout, async {
        loop {
            let (mut stream, _) = listener.accept().await?;
            let Some((method, target)) = read_request_line(&mut stream).await else {
                continue;
            };
            let (path, query) = target.split_once('?').unwrap_or((target.as_str(), ""));
            if path != "/callback" {
                write_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", "Not Found").await;
                continue;
            }
            if method != "GET" {
                write_response(&mut stream, "405 Method Not Allowed", "text/plain; charset=utf-8", "Method Not Allowed").await;
                continue;
            }
            let params: HashMap<String, String> = url::form_urlencoded::parse(query.as_bytes()).into_owned().collect();
            let code = non_empty(&params, "code");
            let state = non_empty(&params, "state");
            let error = non_empty(&params, "error");
            let error_description = non_empty(&params, "error_description");

            if let Some(err_code) = error {
                let detail = error_description.as_deref().map_or_else(
                    || format!("Authorization error ({err_code}). You may close this tab."),
                    |d| format!("Authorization error ({err_code}): {d}. You may close this tab."),
                );
                let html = render_callback_html(false, "Authorization Failed", &detail);
                write_response(&mut stream, "400 Bad Request", "text/html; charset=utf-8", &html).await;
                return Ok::<OAuth2CallbackResult, ApiForgeError>(OAuth2CallbackResult {
                    ok: false,
                    redirect_uri: redirect_uri.clone(),
                    code,
                    state,
                    error: Some(err_code),
                    error_description,
                });
            }

            if !expected.is_empty() && state.as_deref() != Some(expected.as_str()) {
                let html = render_callback_html(
                    false,
                    "State Verification Failed",
                    "The callback state parameter did not match the expected value. Please restart authorization in ApiForge.",
                );
                write_response(&mut stream, "400 Bad Request", "text/html; charset=utf-8", &html).await;
                return Ok(OAuth2CallbackResult {
                    ok: false,
                    redirect_uri: redirect_uri.clone(),
                    code: None,
                    state,
                    error: Some("state_mismatch".to_string()),
                    error_description: Some("Callback state parameter did not match expectedState.".to_string()),
                });
            }

            if let Some(auth_code) = code {
                let html = render_callback_html(
                    true,
                    "Authorization Complete",
                    "Authorization code received by ApiForge. You may safely close this browser tab.",
                );
                write_response(&mut stream, "200 OK", "text/html; charset=utf-8", &html).await;
                return Ok(OAuth2CallbackResult {
                    ok: true,
                    redirect_uri: redirect_uri.clone(),
                    code: Some(auth_code),
                    state,
                    error: None,
                    error_description: None,
                });
            }

            let html = render_callback_html(
                false,
                "Missing Authorization Code",
                "The OAuth2 callback did not include an authorization code. Please return to ApiForge and try again.",
            );
            write_response(&mut stream, "400 Bad Request", "text/html; charset=utf-8", &html).await;
            return Ok(OAuth2CallbackResult {
                ok: false,
                redirect_uri: redirect_uri.clone(),
                code: None,
                state,
                error: Some("missing_code".to_string()),
                error_description: Some("OAuth2 callback query did not contain a 'code' parameter.".to_string()),
            });
        }
    })
    .await;

    match wait_res {
        Ok(result) => result,
        Err(_) => Ok(OAuth2CallbackResult {
            ok: false,
            redirect_uri,
            code: None,
            state: None,
            error: Some("timeout".to_string()),
            error_description: Some(format!("Timed out after {}s waiting for OAuth2 callback.", timeout.as_secs())),
        }),
    }
}

/// Binds a one-shot local loopback HTTP server on `127.0.0.1:<port>` to capture an OAuth2 `/callback`.
pub async fn listen_oauth2_callback_once(
    req: OAuth2CallbackStartRequest,
) -> Result<OAuth2CallbackResult, ApiForgeError> {
    if req.port != 0 && req.port < 1024 {
        return Err(ApiForgeError::InvalidInput(
            "OAuth2 callback port must be 0 (auto) or in 1024..=65535".into(),
        ));
    }
    let listener = TcpListener::bind(("127.0.0.1", req.port))
        .await
        .map_err(|e| ApiForgeError::Server(format!("failed to bind OAuth2 callback port {}: {e}", req.port)))?;
    let timeout_secs = req.timeout_secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
    listen_on_bound_listener(listener, &req.expected_state, Duration::from_secs(timeout_secs)).await
}

#[cfg(test)]
#[path = "oauth2_callback_server_tests.rs"]
mod tests;
