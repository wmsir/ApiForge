use std::str::FromStr;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use reqwest::redirect::Policy;
use reqwest::{Client, Method};

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, HttpResponseData, KeyValueItem,
};
use crate::net::assertions::evaluate_assertions;
use crate::net::extractors::evaluate_extractors;
use crate::net::redact::{encode_basic_auth, redact_header_value};
use crate::workspace::env::interpolate_request;

pub fn build_client(timeout_ms: u64, follow_redirects: bool) -> Result<Client, ApiForgeError> {
    let clamped_timeout = timeout_ms.clamp(500, 300_000);
    let policy = if follow_redirects {
        Policy::limited(10)
    } else {
        Policy::none()
    };
    Client::builder()
        .timeout(Duration::from_millis(clamped_timeout))
        .redirect(policy)
        .user_agent(concat!("ApiForge/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| ApiForgeError::Http(format!("failed to create HTTP client: {e}")))
}

pub fn build_request(
    client: &Client,
    spec: &HttpRequestSpec,
    env_vars: &[EnvVariable],
) -> Result<reqwest::RequestBuilder, ApiForgeError> {
    let resolved = interpolate_request(spec, env_vars);
    let method = Method::from_str(&resolved.method.trim().to_ascii_uppercase())
        .map_err(|_| ApiForgeError::InvalidInput(format!("unsupported HTTP method: {}", resolved.method)))?;

    let mut parsed_url = url::Url::parse(resolved.url.trim())
        .map_err(|e| ApiForgeError::InvalidUrl(format!("{}: {e}", resolved.url)))?;

    {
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

    let mut builder = client.request(method, parsed_url);

    match &resolved.body {
        BodyConfig::None => {}
        BodyConfig::Json { content } => {
            if !headers.contains_key(CONTENT_TYPE) {
                headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
            }
            builder = builder.body(content.clone());
        }
        BodyConfig::Raw { content, content_type } => {
            if !headers.contains_key(CONTENT_TYPE) && !content_type.trim().is_empty() {
                if let Ok(val) = HeaderValue::from_str(content_type.trim()) {
                    headers.insert(CONTENT_TYPE, val);
                }
            }
            builder = builder.body(content.clone());
        }
        BodyConfig::Form { fields } => {
            let pairs: Vec<(String, String)> = fields
                .iter()
                .filter(|f| f.enabled && !f.key.trim().is_empty())
                .map(|f| (f.key.clone(), f.value.clone()))
                .collect();
            builder = builder.form(&pairs);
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
            builder = builder.body(payload.to_string());
        }
    }

    Ok(builder.headers(headers))
}

pub async fn execute_http_request(
    spec: &HttpRequestSpec,
    env_vars: &[EnvVariable],
) -> Result<HttpResponseData, ApiForgeError> {
    let client = build_client(spec.timeout_ms, spec.follow_redirects)?;
    let builder = build_request(&client, spec, env_vars)?;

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

    let mut raw_headers = Vec::new();
    let mut redacted_headers = Vec::new();
    for (k, v) in response.headers() {
        let key = k.as_str().to_string();
        let val = v.to_str().unwrap_or("").to_string();
        raw_headers.push(KeyValueItem {
            key: key.clone(),
            value: val.clone(),
            enabled: true,
        });
        redacted_headers.push(KeyValueItem {
            value: redact_header_value(&key, &val),
            key,
            enabled: true,
        });
    }

    let bytes = response
        .bytes()
        .await
        .map_err(|e| ApiForgeError::Http(format!("failed reading response body: {e}")))?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let size_bytes = bytes.len();
    let body = String::from_utf8_lossy(&bytes).to_string();

    let assertions = evaluate_assertions(&spec.assertions, status, duration_ms, &raw_headers, &body);
    let extracted_vars = evaluate_extractors(&spec.extractors, &raw_headers, &body);

    Ok(HttpResponseData {
        status,
        status_text,
        duration_ms,
        size_bytes,
        headers: redacted_headers,
        body,
        content_type,
        final_url,
        assertions,
        extracted_vars,
    })
}
