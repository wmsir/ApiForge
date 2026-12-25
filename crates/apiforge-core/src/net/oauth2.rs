use std::time::Duration;

use reqwest::header::{ACCEPT, CONTENT_TYPE};
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::{EnvVariable, OAuth2RefreshRequest, OAuth2TokenRequest, OAuth2TokenResponse};
use crate::net::http_client::{read_response_body_capped, shared_client_with_tls};
use crate::workspace::env::{interpolate_text, redact_secrets_in_text, SECRET_MASK};

const OAUTH2_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_OAUTH2_RESPONSE_BYTES: usize = 1024 * 1024;
const MAX_ERR_DETAIL_CHARS: usize = 300;

fn scrub_secrets(msg: &str, vars: &[EnvVariable], extra: &[&str]) -> String {
    let mut out = redact_secrets_in_text(msg, vars);
    let mut extras: Vec<&str> = extra.iter().copied().filter(|s| !s.is_empty()).collect();
    extras.sort_by_key(|s| std::cmp::Reverse(s.len()));
    for secret in extras {
        out = out.replace(secret, SECRET_MASK);
    }
    out
}

fn extract_error_detail(body: &str, parsed: Option<&Value>) -> String {
    if let Some(json) = parsed {
        let code = json.get("error").and_then(Value::as_str).unwrap_or("").trim();
        let desc = json.get("error_description").and_then(Value::as_str).unwrap_or("").trim();
        match (code.is_empty(), desc.is_empty()) {
            (false, false) => return format!("{code}: {desc}"),
            (false, true) => return code.to_string(),
            (true, false) => return desc.to_string(),
            (true, true) => {}
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() { "empty response body".into() } else { trimmed.chars().take(MAX_ERR_DETAIL_CHARS).collect() }
}

fn encode_form(grant_type: &str, client_id: &str, client_secret: &str, scope: &str, username: &str, password: &str) -> String {
    let mut form = url::form_urlencoded::Serializer::new(String::new());
    form.append_pair("grant_type", grant_type);
    if !client_id.is_empty() { form.append_pair("client_id", client_id); }
    if !client_secret.is_empty() { form.append_pair("client_secret", client_secret); }
    if !scope.is_empty() { form.append_pair("scope", scope); }
    if grant_type == "password" {
        form.append_pair("username", username);
        form.append_pair("password", password);
    }
    form.finish()
}

async fn post_oauth2_token_form(
    token_url: &str, form_body: String, verify_tls: bool, vars: &[EnvVariable], extras: &[&str],
) -> Result<OAuth2TokenResponse, ApiForgeError> {
    let parsed_url = url::Url::parse(token_url).map_err(|e| {
        ApiForgeError::InvalidUrl(scrub_secrets(&format!("{token_url}: {e}"), vars, extras))
    })?;
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return Err(ApiForgeError::InvalidUrl("OAuth2 tokenUrl must use http:// or https://".into()));
    }
    let client = shared_client_with_tls(true, verify_tls)?;
    let response = client
        .post(parsed_url)
        .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(ACCEPT, "application/json")
        .timeout(OAUTH2_TIMEOUT)
        .body(form_body)
        .send()
        .await
        .map_err(|e| ApiForgeError::Http(scrub_secrets(&format!("OAuth2 token request failed: {e}"), vars, extras)))?;

    let status = response.status().as_u16();
    let (bytes, _) = read_response_body_capped(response, MAX_OAUTH2_RESPONSE_BYTES).await?;
    let body_text = String::from_utf8_lossy(&bytes).into_owned();
    let parsed_json = serde_json::from_str::<Value>(&body_text).ok();
    if status >= 400 {
        let detail = extract_error_detail(&body_text, parsed_json.as_ref());
        return Err(ApiForgeError::Http(scrub_secrets(&format!("OAuth2 token endpoint returned HTTP {status}: {detail}"), vars, extras)));
    }
    let json = parsed_json.ok_or_else(|| ApiForgeError::Http("OAuth2 token endpoint returned non-JSON response".into()))?;
    let access_token = json.get("access_token").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).ok_or_else(|| {
        let detail = extract_error_detail(&body_text, Some(&json));
        ApiForgeError::Http(scrub_secrets(&format!("OAuth2 response missing access_token ({detail})"), vars, extras))
    })?;
    let token_type = json.get("token_type").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or("Bearer").to_string();
    let expires_in = json.get("expires_in").and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
    let resp_scope = json.get("scope").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let refresh_token = json.get("refresh_token").and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    Ok(OAuth2TokenResponse { access_token, token_type, expires_in, scope: resp_scope, refresh_token })
}

pub async fn fetch_oauth2_token(req: &OAuth2TokenRequest) -> Result<OAuth2TokenResponse, ApiForgeError> {
    let vars = &req.env_variables;
    let token_url = interpolate_text(req.token_url.trim(), vars);
    let grant_type = interpolate_text(req.grant_type.trim(), vars);
    let client_id = interpolate_text(req.client_id.trim(), vars);
    let client_secret = interpolate_text(&req.client_secret, vars);
    let scope = interpolate_text(req.scope.trim(), vars);
    let username = interpolate_text(req.username.trim(), vars);
    let password = interpolate_text(&req.password, vars);
    let extras = [client_secret.as_str(), password.as_str()];
    if !matches!(grant_type.as_str(), "client_credentials" | "password") {
        return Err(ApiForgeError::InvalidInput(format!("unsupported OAuth2 grantType: {grant_type}")));
    }
    let form_body = encode_form(&grant_type, &client_id, &client_secret, &scope, &username, &password);
    post_oauth2_token_form(&token_url, form_body, req.verify_tls, vars, &extras).await
}

pub async fn refresh_oauth2_token(req: &OAuth2RefreshRequest) -> Result<OAuth2TokenResponse, ApiForgeError> {
    let vars = &req.env_variables;
    let token_url = interpolate_text(req.token_url.trim(), vars);
    let client_id = interpolate_text(req.client_id.trim(), vars);
    let client_secret = interpolate_text(&req.client_secret, vars);
    let refresh_token = interpolate_text(req.refresh_token.trim(), vars);
    let scope = interpolate_text(req.scope.trim(), vars);
    if refresh_token.trim().is_empty() {
        return Err(ApiForgeError::InvalidInput("OAuth2 refreshToken is required".into()));
    }
    let form_body = {
        let mut form = url::form_urlencoded::Serializer::new(String::new());
        form.append_pair("grant_type", "refresh_token");
        form.append_pair("refresh_token", refresh_token.trim());
        if !client_id.is_empty() { form.append_pair("client_id", &client_id); }
        if !client_secret.is_empty() { form.append_pair("client_secret", &client_secret); }
        if !scope.is_empty() { form.append_pair("scope", &scope); }
        form.finish()
    };
    let extras = [client_secret.as_str(), refresh_token.as_str()];
    post_oauth2_token_form(&token_url, form_body, req.verify_tls, vars, &extras).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn read_post_body(sock: &mut tokio::net::TcpStream) -> String {
        let (mut buf, mut tmp, mut end, mut clen) = (Vec::new(), [0u8; 1024], None, 0usize);
        while buf.len() < 16_384 {
            let n = sock.read(&mut tmp).await.unwrap_or(0);
            if n == 0 { break; }
            buf.extend_from_slice(&tmp[..n]);
            if end.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    end = Some(pos + 4);
                    clen = String::from_utf8_lossy(&buf[..pos]).lines().find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        k.eq_ignore_ascii_case("content-length").then(|| v.trim().parse().ok()).flatten()
                    }).unwrap_or(0);
                }
            }
            if let Some(e) = end { if buf.len() >= e + clen { break; } }
        }
        String::from_utf8_lossy(&buf[end.unwrap_or(buf.len())..]).into_owned()
    }

    #[tokio::test]
    async fn fetches_client_credentials_password_and_scrubs_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let server = tokio::spawn(async move {
            for _ in 0..4 {
                if let Ok((mut sock, _)) = listener.accept().await {
                    let body = read_post_body(&mut sock).await;
                    let p: std::collections::HashMap<String, String> = url::form_urlencoded::parse(body.as_bytes()).into_owned().collect();
                    let g = |k: &str| p.get(k).map(String::as_str);
                    let (st, js) = match g("grant_type") {
                        Some("client_credentials") if g("client_secret") == Some("sec-99") => ("200 OK", r#"{"access_token":"cc-tok-1","expires_in":3600,"scope":"read"}"#.into()),
                        Some("client_credentials") if g("client_id") == Some("missing") => ("200 OK", r#"{"token_type":"Bearer"}"#.into()),
                        Some("password") if g("username") == Some("alice") && g("password") == Some("pw-77") => ("200 OK", r#"{"access_token":"pw-tok-2","token_type":"JWT","expires_in":"7200"}"#.into()),
                        _ => ("401 Unauthorized", format!(r#"{{"error":"invalid_client","error_description":"bad {}"}}"#, g("client_secret").unwrap_or(""))),
                    };
                    let resp = format!("HTTP/1.1 {st}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{js}", js.len());
                    let _ = sock.write_all(resp.as_bytes()).await;
                }
            }
        });
        let envs = vec![
            EnvVariable { key: "host".into(), value: format!("http://{addr}"), secret: false, enabled: true },
            EnvVariable { key: "csec".into(), value: "sec-99".into(), secret: true, enabled: true },
        ];
        let base = |grant: &str| OAuth2TokenRequest {
            token_url: "{{host}}/oauth/token".into(), grant_type: grant.into(), client_id: "cid".into(),
            client_secret: "{{csec}}".into(), scope: "read".into(), username: String::new(),
            password: String::new(), env_variables: envs.clone(), verify_tls: true,
        };
        assert_eq!(fetch_oauth2_token(&base("client_credentials")).await.expect("cc"), OAuth2TokenResponse { access_token: "cc-tok-1".into(), token_type: "Bearer".into(), expires_in: Some(3600), scope: Some("read".into()), refresh_token: None });
        let mut pw = base("password"); pw.username = "alice".into(); pw.password = "pw-77".into();
        assert_eq!(fetch_oauth2_token(&pw).await.expect("pw"), OAuth2TokenResponse { access_token: "pw-tok-2".into(), token_type: "JWT".into(), expires_in: Some(7200), scope: None, refresh_token: None });
        let mut bad = base("client_credentials"); bad.client_secret = "leaked-literal-secret".into();
        let err = fetch_oauth2_token(&bad).await.unwrap_err().to_string();
        assert!(err.contains("401") && err.contains("invalid_client") && !err.contains("leaked-literal-secret"));
        let mut miss = base("client_credentials"); miss.client_id = "missing".into(); miss.client_secret = String::new();
        assert!(fetch_oauth2_token(&miss).await.unwrap_err().to_string().contains("access_token"));
        let mut ftp = base("client_credentials"); ftp.token_url = "ftp://example.com/token".into();
        assert!(fetch_oauth2_token(&ftp).await.is_err() && fetch_oauth2_token(&base("implicit")).await.is_err());
        let _ = server.await;
    }
}
