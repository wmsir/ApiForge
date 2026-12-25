use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use reqwest::header::{ACCEPT, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, OAuth2TokenResponse};
use crate::net::aws_sigv4::sha256;
use crate::net::http_client::{read_response_body_capped, shared_client_with_tls};
use crate::net::jwt_sign::base64url_encode;

const PKCE_CALLBACK_TIMEOUT: Duration = Duration::from_secs(180);
const TOKEN_EXCHANGE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_TOKEN_BODY_BYTES: usize = 1024 * 1024;
const OK_HTML: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>ApiForge OAuth2</title><style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0f172a;color:#e2e8f0}main{padding:28px 36px;border-radius:14px;background:#1e293b;border:1px solid #334155;text-align:center}h1{margin:0 0 8px;font-size:18px;color:#38bdf8}p{margin:0;font-size:14px;color:#94a3b8}</style></head><body><main><h1>Authorization received</h1><p>Authorization received &mdash; you may close this tab.</p></main></body></html>";
const ERR_HTML: &str = "<!doctype html><html><head><meta charset=\"utf-8\"><title>ApiForge OAuth2</title><style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#0f172a;color:#e2e8f0}main{padding:28px 36px;border-radius:14px;background:#1e293b;border:1px solid #7f1d1d;text-align:center}h1{margin:0 0 8px;font-size:18px;color:#f87171}p{margin:0;font-size:14px;color:#94a3b8}</style></head><body><main><h1>Authorization failed</h1><p>Please return to ApiForge for details. You may close this tab.</p></main></body></html>";

fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2PkceStartRequest {
    pub authorize_url: String,
    #[serde(default)]
    pub token_url: Option<String>,
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
    #[serde(default)]
    pub scope: String,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
    #[serde(default)]
    pub redirect_path: Option<String>,
    #[serde(default)]
    pub extra_params: Vec<KeyValueItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2PkceStart {
    pub authorize_url: String,
    pub redirect_uri: String,
    pub state: String,
    pub code_verifier: String,
    pub code_challenge: String,
    pub session_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2PkceCompleteRequest {
    pub session_id: String,
    pub token_url: String,
    pub client_id: String,
    #[serde(default)]
    pub client_secret: String,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

struct PendingPkceSession {
    redirect_uri: String,
    code_verifier: String,
    rx: oneshot::Receiver<Result<String, String>>,
}

#[derive(Default)]
pub struct OAuth2PkceManager {
    sessions: Mutex<HashMap<String, PendingPkceSession>>,
}

/// Computes RFC 7636 PKCE `S256` challenge = BASE64URL(SHA256(code_verifier)).
pub fn derive_pkce_challenge(code_verifier: &str) -> String {
    base64url_encode(&sha256(code_verifier.as_bytes()))
}

fn generate_code_verifier() -> String {
    let mut raw = [0u8; 48];
    raw[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    raw[16..32].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    raw[32..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    base64url_encode(&raw)
}

async fn write_html(sock: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let resp = format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let _ = sock.write_all(resp.as_bytes()).await;
    let _ = sock.flush().await;
}

async fn run_callback_listener(
    listener: TcpListener, expected_path: String, expected_state: String,
    tx: oneshot::Sender<Result<String, String>>,
) {
    let mut tx_opt = Some(tx);
    let timed = tokio::time::timeout(PKCE_CALLBACK_TIMEOUT, async {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { break };
            let mut buf = [0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            if n == 0 { continue; }
            let req_line = String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_string();
            let target = req_line.split_whitespace().nth(1).unwrap_or("/");
            let (path, query) = target.split_once('?').unwrap_or((target, ""));
            if path != expected_path {
                write_html(&mut sock, "404 Not Found", "Not Found").await;
                continue;
            }
            let params: HashMap<String, String> = url::form_urlencoded::parse(query.as_bytes()).into_owned().collect();
            let result = if let Some(err) = params.get("error") {
                let desc = params.get("error_description").cloned().unwrap_or_default();
                Err(if desc.is_empty() { err.clone() } else { format!("{err}: {desc}") })
            } else if params.get("state").map(String::as_str) != Some(expected_state.as_str()) {
                Err("OAuth2 callback state mismatch".into())
            } else if let Some(code) = params.get("code").filter(|c| !c.trim().is_empty()) {
                Ok(code.clone())
            } else {
                Err("OAuth2 callback missing authorization code".into())
            };
            if result.is_ok() { write_html(&mut sock, "200 OK", OK_HTML).await; }
            else { write_html(&mut sock, "400 Bad Request", ERR_HTML).await; }
            if let Some(sender) = tx_opt.take() { let _ = sender.send(result); }
            break;
        }
    }).await;
    if timed.is_err() {
        if let Some(sender) = tx_opt.take() {
            let _ = sender.send(Err("OAuth2 browser callback timed out after 180s".into()));
        }
    }
}

impl OAuth2PkceManager {
    pub async fn start(&self, req: OAuth2PkceStartRequest) -> Result<OAuth2PkceStart, ApiForgeError> {
        let mut auth_url = url::Url::parse(req.authorize_url.trim())
            .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid authorizeUrl: {e}")))?;
        if !matches!(auth_url.scheme(), "http" | "https") {
            return Err(ApiForgeError::InvalidUrl("authorizeUrl must use http:// or https://".into()));
        }
        let client_id = req.client_id.trim();
        if client_id.is_empty() { return Err(ApiForgeError::InvalidInput("OAuth2 clientId is required".into())); }

        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        let raw_path = req.redirect_path.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("/callback");
        let path = if raw_path.starts_with('/') { raw_path.to_string() } else { format!("/{raw_path}") };
        let redirect_uri = format!("http://127.0.0.1:{port}{path}");

        let state = req.state.as_deref().map(str::trim).filter(|s| !s.is_empty())
            .map(str::to_string).unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
        let code_verifier = generate_code_verifier();
        let code_challenge = derive_pkce_challenge(&code_verifier);
        let session_id = uuid::Uuid::new_v4().to_string();

        {
            let mut qp = auth_url.query_pairs_mut();
            qp.append_pair("response_type", "code").append_pair("client_id", client_id)
                .append_pair("redirect_uri", &redirect_uri).append_pair("state", &state)
                .append_pair("code_challenge", &code_challenge).append_pair("code_challenge_method", "S256");
            if !req.scope.trim().is_empty() { qp.append_pair("scope", req.scope.trim()); }
            for extra in req.extra_params.iter().filter(|p| p.enabled && !p.key.trim().is_empty()) {
                qp.append_pair(extra.key.trim(), &extra.value);
            }
        }

        let (tx, rx) = oneshot::channel();
        tokio::spawn(run_callback_listener(listener, path, state.clone(), tx));
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(session_id.clone(), PendingPkceSession { redirect_uri: redirect_uri.clone(), code_verifier: code_verifier.clone(), rx });
        }
        Ok(OAuth2PkceStart { authorize_url: auth_url.to_string(), redirect_uri, state, code_verifier, code_challenge, session_id })
    }

    pub async fn complete(&self, req: OAuth2PkceCompleteRequest) -> Result<OAuth2TokenResponse, ApiForgeError> {
        let token_url = url::Url::parse(req.token_url.trim())
            .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid tokenUrl: {e}")))?;
        if !matches!(token_url.scheme(), "http" | "https") {
            return Err(ApiForgeError::InvalidUrl("tokenUrl must use http:// or https://".into()));
        }
        let session = {
            let mut map = self.sessions.lock().map_err(|_| ApiForgeError::Server("PKCE lock poisoned".into()))?;
            map.remove(req.session_id.trim())
                .ok_or_else(|| ApiForgeError::InvalidInput("OAuth2 PKCE session not found or already used".into()))?
        };
        let wait_secs = req.timeout_secs.unwrap_or(180).clamp(1, 300);
        let code = tokio::time::timeout(Duration::from_secs(wait_secs), session.rx)
            .await.map_err(|_| ApiForgeError::Http(format!("OAuth2 callback timed out after {wait_secs}s")))?
            .map_err(|_| ApiForgeError::Http("OAuth2 callback listener closed unexpectedly".into()))?
            .map_err(ApiForgeError::Http)?;

        let form_body = {
            let mut form = url::form_urlencoded::Serializer::new(String::new());
            form.append_pair("grant_type", "authorization_code").append_pair("code", &code)
                .append_pair("redirect_uri", &session.redirect_uri).append_pair("client_id", req.client_id.trim())
                .append_pair("code_verifier", &session.code_verifier);
            if !req.client_secret.is_empty() { form.append_pair("client_secret", &req.client_secret); }
            form.finish()
        };

        let client = shared_client_with_tls(true, req.verify_tls)?;
        let resp = client.post(token_url)
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded").header(ACCEPT, "application/json")
            .timeout(TOKEN_EXCHANGE_TIMEOUT).body(form_body).send().await
            .map_err(|e| ApiForgeError::Http(format!("OAuth2 PKCE token exchange failed: {e}")))?;
        let status = resp.status().as_u16();
        let (bytes, _) = read_response_body_capped(resp, MAX_TOKEN_BODY_BYTES).await?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let parsed = serde_json::from_str::<Value>(&text).ok();
        if status >= 400 {
            let msg = parsed.as_ref().and_then(|j| j.get("error_description").or_else(|| j.get("error")).and_then(Value::as_str))
                .unwrap_or("token endpoint rejected code exchange");
            return Err(ApiForgeError::Http(format!("OAuth2 token endpoint returned HTTP {status}: {msg}")));
        }
        let json = parsed.ok_or_else(|| ApiForgeError::Http("OAuth2 token endpoint returned non-JSON".into()))?;
        let access_token = json.get("access_token").and_then(Value::as_str).map(str::trim)
            .filter(|s| !s.is_empty()).map(str::to_string)
            .ok_or_else(|| ApiForgeError::Http("OAuth2 PKCE response missing access_token".into()))?;
        let token_type = json.get("token_type").and_then(Value::as_str).map(str::trim)
            .filter(|s| !s.is_empty()).unwrap_or("Bearer").to_string();
        let expires_in = json.get("expires_in").and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
        let scope = json.get("scope").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let refresh_token = json.get("refresh_token").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        Ok(OAuth2TokenResponse { access_token, token_type, expires_in, scope, refresh_token })
    }

    pub fn cancel(&self, session_id: &str) {
        if let Ok(mut map) = self.sessions.lock() { map.remove(session_id.trim()); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_rfc7636_s256_challenge() {
        assert_eq!(derive_pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[tokio::test]
    async fn captures_loopback_callback_and_exchanges_code() {
        let token_srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let token_addr = token_srv.local_addr().expect("addr");
        let mgr = OAuth2PkceManager::default();
        let started = mgr.start(OAuth2PkceStartRequest {
            authorize_url: "https://idp.example.com/oauth/authorize".into(), token_url: None,
            client_id: "demo-cli".into(), client_secret: None, scope: "openid profile".into(),
            state: None, verify_tls: true, redirect_path: None, extra_params: vec![],
        }).await.expect("start");
        assert!(started.authorize_url.contains("code_challenge_method=S256"));
        let expected_verifier = started.code_verifier.clone();
        let srv_task = tokio::spawn(async move {
            if let Ok((mut sock, _)) = token_srv.accept().await {
                let mut buf = [0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                assert!(req.contains(&format!("code_verifier={expected_verifier}")) && req.contains("code=auth-code-99"));
                let body = r#"{"access_token":"pkce-tok-1","token_type":"Bearer","expires_in":3600}"#;
                let _ = sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
            }
        });
        let cb_url = format!("{}?code=auth-code-99&state={}", started.redirect_uri, started.state);
        let browser = tokio::spawn(async move { let _ = reqwest::Client::new().get(&cb_url).send().await; });
        let tok = mgr.complete(OAuth2PkceCompleteRequest {
            session_id: started.session_id, token_url: format!("http://{token_addr}/oauth/token"),
            client_id: "demo-cli".into(), client_secret: String::new(), verify_tls: true, timeout_secs: Some(5),
        }).await.expect("complete");
        assert_eq!((tok.access_token.as_str(), tok.expires_in), ("pkce-tok-1", Some(3600)));
        let _ = (browser.await, srv_task.await);
    }
}
