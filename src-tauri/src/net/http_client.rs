use std::str::FromStr;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use reqwest::redirect::Policy;
use reqwest::{Client, Method};

use crate::error::ApiForgeError;
use crate::models::{
    AssertionKind, AuthConfig, BodyConfig, EnvVariable, ExtractorSource, HttpRequestSpec,
    HttpResponseData, KeyValueItem,
};
use crate::net::assertions::evaluate_assertions_with_json;
use crate::net::extractors::evaluate_extractors_with_json;
use crate::net::redact::{encode_basic_auth, redact_header_value};
use crate::workspace::env::interpolate_request;

pub const MAX_RESPONSE_BODY_BYTES: usize = 20 * 1024 * 1024;
const POOL_MAX_IDLE_PER_HOST: usize = 32;
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

static CLIENT_FOLLOW_REDIRECTS: OnceLock<Client> = OnceLock::new();
static CLIENT_NO_REDIRECTS: OnceLock<Client> = OnceLock::new();
static CLIENT_NO_PROXY: OnceLock<Client> = OnceLock::new();

pub struct PreparedHttpRequest {
    pub method: Method,
    pub url: url::Url,
    pub headers: HeaderMap,
    pub body: Option<Vec<u8>>,
    pub timeout: Duration,
}

impl PreparedHttpRequest {
    pub fn to_builder(&self, client: &Client) -> reqwest::RequestBuilder {
        let mut builder = client
            .request(self.method.clone(), self.url.clone())
            .headers(self.headers.clone())
            .timeout(self.timeout);
        if let Some(body) = &self.body {
            builder = builder.body(body.clone());
        }
        builder
    }
}

pub fn clamped_timeout(timeout_ms: u64) -> Duration {
    Duration::from_millis(timeout_ms.clamp(500, 300_000))
}

fn create_client_inner(
    timeout: Option<Duration>,
    follow_redirects: bool,
    no_proxy: bool,
) -> Result<Client, ApiForgeError> {
    let policy = if follow_redirects { Policy::limited(10) } else { Policy::none() };
    let mut builder = Client::builder()
        .redirect(policy)
        .pool_max_idle_per_host(POOL_MAX_IDLE_PER_HOST)
        .pool_idle_timeout(POOL_IDLE_TIMEOUT)
        .user_agent(concat!("ApiForge/", env!("CARGO_PKG_VERSION")));
    if let Some(t) = timeout {
        builder = builder.timeout(t);
    }
    if no_proxy {
        builder = builder.no_proxy();
    }
    builder
        .build()
        .map_err(|e| ApiForgeError::Http(format!("failed to create HTTP client: {e}")))
}

fn get_or_init_client(
    slot: &'static OnceLock<Client>,
    follow_redirects: bool,
    no_proxy: bool,
) -> Result<&'static Client, ApiForgeError> {
    if let Some(client) = slot.get() {
        return Ok(client);
    }
    let _ = slot.set(create_client_inner(None, follow_redirects, no_proxy)?);
    slot.get()
        .ok_or_else(|| ApiForgeError::Http("shared HTTP client unavailable".into()))
}

pub fn shared_client(follow_redirects: bool) -> Result<&'static Client, ApiForgeError> {
    let slot = if follow_redirects { &CLIENT_FOLLOW_REDIRECTS } else { &CLIENT_NO_REDIRECTS };
    get_or_init_client(slot, follow_redirects, false)
}

pub fn shared_no_proxy_client() -> Result<&'static Client, ApiForgeError> {
    get_or_init_client(&CLIENT_NO_PROXY, true, true)
}

pub fn build_client(timeout_ms: u64, follow_redirects: bool) -> Result<Client, ApiForgeError> {
    create_client_inner(Some(clamped_timeout(timeout_ms)), follow_redirects, false)
}

pub fn prepare_request(resolved: &HttpRequestSpec) -> Result<PreparedHttpRequest, ApiForgeError> {
    let method = Method::from_str(&resolved.method.trim().to_ascii_uppercase()).map_err(|_| {
        ApiForgeError::InvalidInput(format!("unsupported HTTP method: {}", resolved.method))
    })?;

    let mut parsed_url = url::Url::parse(resolved.url.trim())
        .map_err(|e| ApiForgeError::InvalidUrl(format!("{}: {e}", resolved.url)))?;

    let has_query_auth = matches!(
        &resolved.auth,
        AuthConfig::ApiKey { key, in_location, .. }
            if in_location == "query" && !key.trim().is_empty()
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
        AuthConfig::None => {}
        AuthConfig::Bearer { token } if !token.trim().is_empty() => {
            if let Ok(val) = HeaderValue::from_str(&format!("Bearer {}", token.trim())) {
                headers.insert(AUTHORIZATION, val);
            }
        }
        AuthConfig::Basic { username, password } => {
            let encoded = encode_basic_auth(username, password);
            if let Ok(val) = HeaderValue::from_str(&encoded) {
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
        _ => {}
    }

    let body = match &resolved.body {
        BodyConfig::None => None,
        BodyConfig::Json { content } => {
            if !headers.contains_key(CONTENT_TYPE) {
                headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
            }
            Some(content.as_bytes().to_vec())
        }
        BodyConfig::Raw { content, content_type } => {
            if !headers.contains_key(CONTENT_TYPE) && !content_type.trim().is_empty() {
                if let Ok(val) = HeaderValue::from_str(content_type.trim()) {
                    headers.insert(CONTENT_TYPE, val);
                }
            }
            Some(content.as_bytes().to_vec())
        }
        BodyConfig::Form { fields } => {
            if !headers.contains_key(CONTENT_TYPE) {
                headers.insert(
                    CONTENT_TYPE,
                    HeaderValue::from_static("application/x-www-form-urlencoded"),
                );
            }
            let mut serializer = url::form_urlencoded::Serializer::new(String::new());
            for f in fields.iter().filter(|f| f.enabled && !f.key.trim().is_empty()) {
                serializer.append_pair(&f.key, &f.value);
            }
            Some(serializer.finish().into_bytes())
        }
        BodyConfig::Graphql { query, variables } => {
            if !headers.contains_key(CONTENT_TYPE) {
                headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
            }
            let vars_val: serde_json::Value = if variables.trim().is_empty() {
                serde_json::json!({})
            } else {
                serde_json::from_str(variables).map_err(|e| {
                    ApiForgeError::InvalidInput(format!("invalid GraphQL variables JSON: {e}"))
                })?
            };
            let payload = serde_json::json!({ "query": query, "variables": vars_val });
            Some(payload.to_string().into_bytes())
        }
    };

    Ok(PreparedHttpRequest {
        method,
        url: parsed_url,
        headers,
        body,
        timeout: clamped_timeout(resolved.timeout_ms),
    })
}

pub fn build_request(
    client: &Client,
    spec: &HttpRequestSpec,
    env_vars: &[EnvVariable],
) -> Result<reqwest::RequestBuilder, ApiForgeError> {
    let resolved = interpolate_request(spec, env_vars);
    Ok(prepare_request(&resolved)?.to_builder(client))
}

pub async fn read_response_body_capped(
    mut response: reqwest::Response,
    max_bytes: usize,
) -> Result<(Vec<u8>, bool), ApiForgeError> {
    let hint = response
        .content_length()
        .map(|n| (n as usize).min(max_bytes).min(1024 * 1024))
        .unwrap_or(0);
    let mut buf = Vec::with_capacity(hint);
    let mut truncated = false;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| ApiForgeError::Http(format!("failed reading response body: {e}")))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            let remaining = max_bytes.saturating_sub(buf.len());
            buf.extend_from_slice(&chunk[..remaining]);
            truncated = true;
            break;
        }
        buf.extend_from_slice(&chunk);
    }

    Ok((buf, truncated))
}

pub async fn execute_http_request_with_limit(
    spec: &HttpRequestSpec,
    env_vars: &[EnvVariable],
    max_body_bytes: usize,
) -> Result<HttpResponseData, ApiForgeError> {
    let client = shared_client(spec.follow_redirects)?;
    let builder = build_request(client, spec, env_vars)?;

    let started = Instant::now();
    let response = builder
        .send()
        .await
        .map_err(|e| ApiForgeError::Http(e.to_string()))?;

    let status_code = response.status();
    let status = status_code.as_u16();
    let status_text = status_code.canonical_reason().unwrap_or("").to_string();
    let final_url = response.url().to_string();
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    let mut raw_headers = Vec::with_capacity(response.headers().len());
    let mut redacted_headers = Vec::with_capacity(response.headers().len());
    for (k, v) in response.headers() {
        let key = k.as_str().to_string();
        let val = v.to_str().unwrap_or("").to_string();
        redacted_headers.push(KeyValueItem {
            value: redact_header_value(&key, &val),
            key: key.clone(),
            enabled: true,
        });
        raw_headers.push(KeyValueItem { key, value: val, enabled: true });
    }

    let (bytes, truncated) = read_response_body_capped(response, max_body_bytes).await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let size_bytes = bytes.len();
    let body = String::from_utf8(bytes)
        .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());

    let needs_json = spec.assertions.iter().any(|a| a.enabled && a.kind == AssertionKind::JsonFieldEquals)
        || spec.extractors.iter().any(|e| {
            e.enabled && e.source == ExtractorSource::JsonPath && !e.expression.trim().is_empty()
        });
    let parsed_json: Option<serde_json::Value> = needs_json.then(|| serde_json::from_str(&body).ok()).flatten();
    let assertions = evaluate_assertions_with_json(
        &spec.assertions, status, duration_ms, &raw_headers, &body, parsed_json.as_ref(),
    );
    let extracted_vars = evaluate_extractors_with_json(
        &spec.extractors, &raw_headers, &body, parsed_json.as_ref(),
    );

    Ok(HttpResponseData {
        status, status_text, duration_ms, size_bytes,
        headers: redacted_headers, body, content_type, final_url,
        assertions, extracted_vars, truncated,
    })
}

pub async fn execute_http_request(
    spec: &HttpRequestSpec,
    env_vars: &[EnvVariable],
) -> Result<HttpResponseData, ApiForgeError> {
    execute_http_request_with_limit(spec, env_vars, MAX_RESPONSE_BODY_BYTES).await
}

#[cfg(test)]
#[path = "http_client_tests.rs"]
mod tests;
