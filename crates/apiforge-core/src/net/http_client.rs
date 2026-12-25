use std::str::FromStr;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE, COOKIE};
use reqwest::{Client, Method};

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, BodyConfig, EnvVariable, ExtractorSource, HttpRequestSpec, HttpResponseData,
    KeyValueItem,
};
use crate::net::assertions::{assertions_need_json, evaluate_assertions_with_json};
use crate::net::auth_extra::{
    build_digest_auth_header, build_hawk_auth_header, build_ntlm_type1_header,
    build_ntlm_type3_header,
};
use crate::net::auth_edgegrid::{build_edgegrid_auth_header, AkamaiEdgeGridCredentials};
use crate::net::auth_oauth1::{build_oauth1_header, sign_jwt_with_alg, OAuth1Credentials};
use crate::net::aws_sigv4::{sign_aws_sigv4, AwsSigV4Credentials};
use crate::net::cookie_jar::{parse_response_cookies, CookieJar};
use crate::net::extractors::evaluate_extractors_with_json;
use crate::net::multipart::build_multipart_body;
use crate::net::redact::{encode_basic_auth, now_ms, redact_header_map, redact_header_value};
use crate::workspace::env::interpolate_request;

#[path = "http_pool.rs"]
mod http_pool;
pub use http_pool::{
    build_client, clamped_timeout, shared_client, shared_client_with_tls, shared_no_proxy_client,
};

#[path = "path_params.rs"]
mod path_params;
pub use path_params::apply_path_params;

pub const MAX_RESPONSE_BODY_BYTES: usize = 20 * 1024 * 1024;

pub struct PreparedHttpRequest {
    pub method: Method,
    pub url: url::Url,
    pub headers: HeaderMap,
    pub body: Option<Vec<u8>>,
    pub timeout: Duration,
}

impl PreparedHttpRequest {
    pub fn to_builder(&self, client: &Client) -> reqwest::RequestBuilder {
        let b = client.request(self.method.clone(), self.url.clone())
            .headers(self.headers.clone()).timeout(self.timeout);
        if let Some(body) = &self.body { b.body(body.clone()) } else { b }
    }

    pub fn into_builder(self, client: &Client) -> reqwest::RequestBuilder {
        let b = client.request(self.method, self.url).headers(self.headers).timeout(self.timeout);
        if let Some(body) = self.body { b.body(body) } else { b }
    }
}

pub fn prepare_request(resolved: &HttpRequestSpec) -> Result<PreparedHttpRequest, ApiForgeError> {
    let method = Method::from_str(&resolved.method.trim().to_ascii_uppercase()).map_err(|_| {
        ApiForgeError::InvalidInput(format!("unsupported HTTP method: {}", resolved.method))
    })?;

    let substituted_url = apply_path_params(resolved.url.trim(), &resolved.path_params);
    let mut parsed_url = url::Url::parse(&substituted_url)
        .map_err(|e| ApiForgeError::InvalidUrl(format!("{substituted_url}: {e}")))?;

    let has_query_auth = matches!(
        &resolved.auth,
        AuthConfig::ApiKey { key, in_location, .. }
            if in_location == "query" && !key.trim().is_empty()
    ) || matches!(
        &resolved.auth,
        AuthConfig::JwtBearer { secret, in_location, .. }
            if in_location == "query" && !secret.trim().is_empty()
    );
    if has_query_auth || resolved.params.iter().any(|p| p.enabled && !p.key.trim().is_empty()) {
        let mut qp = parsed_url.query_pairs_mut();
        for p in resolved.params.iter().filter(|p| p.enabled && !p.key.trim().is_empty()) {
            qp.append_pair(p.key.trim(), &p.value);
        }
        if let AuthConfig::ApiKey { key, value, in_location } = &resolved.auth {
            if in_location == "query" && !key.trim().is_empty() {
                qp.append_pair(key.trim(), value);
            }
        }
        if let AuthConfig::JwtBearer { secret, algorithm, payload, in_location, query_param, .. } = &resolved.auth {
            if in_location == "query" && !secret.trim().is_empty() {
                let param = if query_param.trim().is_empty() { "token" } else { query_param.trim() };
                qp.append_pair(param, &sign_jwt_with_alg(algorithm, secret, payload, Some(now_ms() / 1000))?);
            }
        }
    }

    let mut headers = HeaderMap::new();
    for h in resolved.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(h.key.trim().as_bytes()),
            HeaderValue::from_str(&h.value),
        ) {
            headers.append(name, val);
        }
    }

    match &resolved.auth {
        AuthConfig::None | AuthConfig::Inherit => {}
        AuthConfig::Bearer { token } if !token.trim().is_empty() => {
            if let Ok(val) = HeaderValue::from_str(&format!("Bearer {}", token.trim())) {
                headers.insert(AUTHORIZATION, val);
            }
        }
        AuthConfig::Basic { username, password } => {
            if let Ok(val) = HeaderValue::from_str(&encode_basic_auth(username, password)) {
                headers.insert(AUTHORIZATION, val);
            }
        }
        AuthConfig::ApiKey { key, value, in_location }
            if in_location == "header" && !key.trim().is_empty() =>
        {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(key.trim().as_bytes()),
                HeaderValue::from_str(value),
            ) {
                headers.insert(name, val);
            }
        }
        AuthConfig::JwtBearer { secret, algorithm, payload, header_prefix, in_location, .. }
            if in_location != "query" && !secret.trim().is_empty() =>
        {
            let jwt = sign_jwt_with_alg(algorithm, secret, payload, Some(now_ms() / 1000))?;
            let formatted = if header_prefix.trim().is_empty() { jwt } else { format!("{} {jwt}", header_prefix.trim()) };
            if let Ok(val) = HeaderValue::from_str(&formatted) { headers.insert(AUTHORIZATION, val); }
        }
        AuthConfig::Hawk { id, key, algorithm, ext } if !id.trim().is_empty() && !key.is_empty() => {
            if let Ok(hdr) = build_hawk_auth_header(id, key, algorithm, method.as_str(), parsed_url.as_str(), ext) {
                if let Ok(val) = HeaderValue::from_str(&hdr) { headers.insert(AUTHORIZATION, val); }
            }
        }
        AuthConfig::Ntlm { domain, workstation, .. } => {
            if let Ok(val) = HeaderValue::from_str(&build_ntlm_type1_header(domain, workstation)) {
                headers.insert(AUTHORIZATION, val);
            }
        }
        AuthConfig::OAuth1 { consumer_key, consumer_secret, token, token_secret, signature_method, realm }
            if !consumer_key.trim().is_empty() =>
        {
            let creds = OAuth1Credentials { consumer_key, consumer_secret, token, token_secret, signature_method, realm };
            let hdr = build_oauth1_header(method.as_str(), &parsed_url, &creds)?;
            if let Ok(val) = HeaderValue::from_str(&hdr) { headers.insert(AUTHORIZATION, val); }
        }
        _ => {}
    }

    let body = match &resolved.body {
        BodyConfig::None => None,
        BodyConfig::Json { content } => {
            if !headers.contains_key(CONTENT_TYPE) { headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json")); }
            Some(content.as_bytes().to_vec())
        }
        BodyConfig::Raw { content, content_type } => {
            if !headers.contains_key(CONTENT_TYPE) && !content_type.trim().is_empty() {
                if let Ok(val) = HeaderValue::from_str(content_type.trim()) { headers.insert(CONTENT_TYPE, val); }
            }
            Some(content.as_bytes().to_vec())
        }
        BodyConfig::Form { fields } => {
            if !headers.contains_key(CONTENT_TYPE) { headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/x-www-form-urlencoded")); }
            let mut ser = url::form_urlencoded::Serializer::new(String::new());
            for f in fields.iter().filter(|f| f.enabled && !f.key.trim().is_empty()) { ser.append_pair(&f.key, &f.value); }
            Some(ser.finish().into_bytes())
        }
        BodyConfig::Multipart { fields } => {
            let (ct, bytes) = build_multipart_body(fields)?;
            if let Ok(val) = HeaderValue::from_str(&ct) { headers.insert(CONTENT_TYPE, val); }
            Some(bytes)
        }
        BodyConfig::Graphql { query, variables } => {
            if !headers.contains_key(CONTENT_TYPE) { headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json")); }
            let vars_val: serde_json::Value = if variables.trim().is_empty() { serde_json::json!({}) } else {
                serde_json::from_str(variables).map_err(|e| ApiForgeError::InvalidInput(format!("invalid GraphQL variables JSON: {e}")))?
            };
            Some(serde_json::json!({ "query": query, "variables": vars_val }).to_string().into_bytes())
        }
    };

    if let AuthConfig::AwsSigV4 { access_key, secret_key, region, service, session_token } = &resolved.auth {
        let creds = AwsSigV4Credentials { access_key, secret_key, region, service, session_token };
        sign_aws_sigv4(&method, &parsed_url, &mut headers, body.as_deref().unwrap_or(&[]), &creds);
    }
    if let AuthConfig::AkamaiEdgeGrid { client_token, client_secret, access_token, headers_to_sign } = &resolved.auth {
        if !client_token.trim().is_empty() {
            let creds = AkamaiEdgeGridCredentials {
                client_token: client_token.clone(), client_secret: client_secret.clone(),
                access_token: access_token.clone(), headers_to_sign: headers_to_sign.clone(), max_body: 131_072,
            };
            let hdr = build_edgegrid_auth_header(&creds, method.as_str(), &parsed_url, &headers, body.as_deref().unwrap_or(&[]), None, None)?;
            if let Ok(val) = HeaderValue::from_str(&hdr) { headers.insert(AUTHORIZATION, val); }
        }
    }

    Ok(PreparedHttpRequest { method, url: parsed_url, headers, body, timeout: clamped_timeout(resolved.timeout_ms) })
}

pub fn build_request(
    client: &Client,
    spec: &HttpRequestSpec,
    env_vars: &[EnvVariable],
) -> Result<reqwest::RequestBuilder, ApiForgeError> {
    let resolved = interpolate_request(spec, env_vars);
    Ok(prepare_request(&resolved)?.to_builder(client))
}

pub async fn read_response_body_capped(mut response: reqwest::Response, max_bytes: usize) -> Result<(Vec<u8>, bool), ApiForgeError> {
    let hint = response.content_length().map(|n| (n as usize).min(max_bytes).min(1024 * 1024)).unwrap_or(0);
    let (mut buf, mut truncated) = (Vec::with_capacity(hint), false);
    while let Some(chunk) = response.chunk().await.map_err(|e| ApiForgeError::Http(format!("failed reading response body: {e}")))? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            buf.extend_from_slice(&chunk[..max_bytes.saturating_sub(buf.len())]);
            truncated = true;
            break;
        }
        buf.extend_from_slice(&chunk);
    }
    Ok((buf, truncated))
}

pub async fn execute_http_request_with_client(
    client: &Client,
    spec: &HttpRequestSpec,
    env_vars: &[EnvVariable],
    cookie_jar: Option<&CookieJar>,
    max_body_bytes: usize,
) -> Result<HttpResponseData, ApiForgeError> {
    let resolved = interpolate_request(spec, env_vars);
    let auth_for_challenge = resolved.auth.clone();
    let use_cookie_jar = resolved.use_cookie_jar;
    let mut prepared = if matches!(resolved.body, BodyConfig::Multipart { .. }) {
        tokio::task::spawn_blocking(move || prepare_request(&resolved))
            .await
            .map_err(|e| ApiForgeError::Http(format!("multipart worker failed: {e}")))??
    } else {
        prepare_request(&resolved)?
    };

    if use_cookie_jar && !prepared.headers.contains_key(COOKIE) {
        if let Some(jar) = cookie_jar {
            if let Some(cookie_hdr) = jar.cookie_header_for_url(&prepared.url, now_ms()) {
                if let Ok(val) = HeaderValue::from_str(&cookie_hdr) { prepared.headers.insert(COOKIE, val); }
            }
        }
    }

    let sent_method = prepared.method.as_str().to_string();
    let request_url_str = prepared.url.to_string();
    let challenge_mode = matches!(auth_for_challenge, AuthConfig::Digest { .. } | AuthConfig::Ntlm { .. });
    let started = Instant::now();
    let mut response = prepared.to_builder(client).send().await
        .map_err(|e| ApiForgeError::Http(e.to_string()))?;
    if response.status().as_u16() == 401 && challenge_mode {
        if let Some(www_auth) = response.headers().get("www-authenticate").and_then(|v| v.to_str().ok()).map(ToOwned::to_owned) {
            let next_auth = match &auth_for_challenge {
                AuthConfig::Digest { username, password, .. } => {
                    let uri = prepared.url.path().to_string() + &prepared.url.query().map(|q| format!("?{q}")).unwrap_or_default();
                    build_digest_auth_header(&www_auth, &sent_method, &uri, username, password).ok()
                }
                AuthConfig::Ntlm { username, password, domain, workstation } => {
                    let tok = www_auth.split_whitespace().nth(1).unwrap_or("");
                    build_ntlm_type3_header(tok, username, password, domain, workstation).ok()
                }
                _ => None,
            };
            if let Some(hdr) = next_auth {
                if let Ok(val) = HeaderValue::from_str(&hdr) {
                    prepared.headers.insert(AUTHORIZATION, val);
                    response = prepared.to_builder(client).send().await.map_err(|e| ApiForgeError::Http(e.to_string()))?;
                }
            }
        }
    }
    let sent_headers = redact_header_map(&prepared.headers);

    let status_code = response.status();
    let status = status_code.as_u16();
    let status_text = status_code.canonical_reason().unwrap_or("").to_string();
    let response_url = response.url().clone();
    let final_url = response_url.to_string();
    let redirected = final_url != request_url_str;
    let content_type = response.headers().get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok()).unwrap_or("").to_string();

    let mut raw_headers = Vec::with_capacity(response.headers().len());
    let mut redacted_headers = Vec::with_capacity(response.headers().len());
    for (k, v) in response.headers() {
        let (key, val) = (k.as_str().to_string(), v.to_str().unwrap_or("").to_string());
        redacted_headers.push(KeyValueItem { value: redact_header_value(&key, &val), key: key.clone(), enabled: true });
        raw_headers.push(KeyValueItem { key, value: val, enabled: true });
    }
    let capture_now = now_ms();
    let cookies = if use_cookie_jar {
        match cookie_jar {
            Some(jar) => jar.capture_from_headers(&response_url, &raw_headers, capture_now),
            None => parse_response_cookies(&response_url, &raw_headers, capture_now),
        }
    } else {
        parse_response_cookies(&response_url, &raw_headers, capture_now)
    };
    let (bytes, truncated) = read_response_body_capped(response, max_body_bytes).await?;
    let (duration_ms, size_bytes) = (started.elapsed().as_millis() as u64, bytes.len());
    let body = String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
    let needs_json = assertions_need_json(&spec.assertions) || spec.extractors.iter().any(|e| e.enabled && e.source == ExtractorSource::JsonPath && !e.expression.trim().is_empty());
    let parsed_json: Option<serde_json::Value> = needs_json.then(|| serde_json::from_str(&body).ok()).flatten();
    let assertions = evaluate_assertions_with_json(&spec.assertions, status, duration_ms, &raw_headers, &body, parsed_json.as_ref());
    let extracted_vars = evaluate_extractors_with_json(&spec.extractors, &raw_headers, &body, parsed_json.as_ref());

    Ok(HttpResponseData {
        status, status_text, duration_ms, size_bytes, headers: redacted_headers, body,
        content_type, final_url, assertions, extracted_vars, cookies, truncated,
        sent_headers, sent_method, redirected,
    })
}

pub async fn execute_http_request_with_cookies(
    spec: &HttpRequestSpec, env_vars: &[EnvVariable], cookie_jar: Option<&CookieJar>, max_body_bytes: usize,
) -> Result<HttpResponseData, ApiForgeError> {
    let client = shared_client_with_tls(spec.follow_redirects, spec.verify_tls)?;
    execute_http_request_with_client(client, spec, env_vars, cookie_jar, max_body_bytes).await
}

pub async fn execute_http_request_with_limit(
    spec: &HttpRequestSpec, env_vars: &[EnvVariable], max_body_bytes: usize,
) -> Result<HttpResponseData, ApiForgeError> {
    execute_http_request_with_cookies(spec, env_vars, None, max_body_bytes).await
}

pub async fn execute_http_request(
    spec: &HttpRequestSpec, env_vars: &[EnvVariable],
) -> Result<HttpResponseData, ApiForgeError> {
    execute_http_request_with_limit(spec, env_vars, MAX_RESPONSE_BODY_BYTES).await
}

#[cfg(test)]
#[path = "http_client_tests.rs"]
mod tests;
