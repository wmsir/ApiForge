use std::time::{SystemTime, UNIX_EPOCH};

use crate::models::{AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, KeyValueItem};
use crate::workspace::env::redact_secrets_in_text;

pub const REDACTED_VALUE: &str = "[REDACTED]";

const SENSITIVE_HEADERS: &[&str] = &[
    "authorization",
    "proxy-authorization",
    "cookie",
    "set-cookie",
    "x-api-key",
    "api-key",
    "apikey",
    "x-auth-token",
    "x-access-token",
    "x-refresh-token",
    "x-csrf-token",
    "x-xsrf-token",
    "x-session-token",
    "x-secret-key",
    "x-client-secret",
];

const SENSITIVE_QUERY_PARAMS: &[&str] = &[
    "token",
    "access_token",
    "refresh_token",
    "id_token",
    "api_key",
    "apikey",
    "api-key",
    "x-api-key",
    "key",
    "secret",
    "client_secret",
    "password",
    "passwd",
    "pwd",
    "auth",
    "sig",
    "signature",
    "session",
    "session_id",
];

pub fn is_sensitive_header(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    SENSITIVE_HEADERS.iter().any(|s| *s == lower)
}

pub fn is_sensitive_query_param(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    SENSITIVE_QUERY_PARAMS.iter().any(|s| *s == lower)
}

pub fn redact_header_value(name: &str, value: &str) -> String {
    if is_sensitive_header(name) && !value.is_empty() {
        REDACTED_VALUE.to_string()
    } else {
        value.to_string()
    }
}

pub fn redact_headers(headers: Vec<KeyValueItem>) -> Vec<KeyValueItem> {
    headers
        .into_iter()
        .map(|h| KeyValueItem {
            value: redact_header_value(&h.key, &h.value),
            key: h.key,
            enabled: h.enabled,
        })
        .collect()
}

pub fn redact_query_params(params: Vec<KeyValueItem>) -> Vec<KeyValueItem> {
    params
        .into_iter()
        .map(|p| KeyValueItem {
            value: if is_sensitive_query_param(&p.key) && !p.value.is_empty() {
                REDACTED_VALUE.to_string()
            } else {
                p.value
            },
            key: p.key,
            enabled: p.enabled,
        })
        .collect()
}

fn redact_raw_query_segment(query: &str) -> String {
    query
        .split('&')
        .map(|pair| {
            if let Some((raw_k, raw_v)) = pair.split_once('=') {
                let decoded_k = url::form_urlencoded::parse(raw_k.as_bytes())
                    .next()
                    .map(|(k, _)| k.into_owned())
                    .unwrap_or_else(|| raw_k.to_string());
                if is_sensitive_query_param(&decoded_k) && !raw_v.is_empty() {
                    format!("{raw_k}={REDACTED_VALUE}")
                } else {
                    pair.to_string()
                }
            } else {
                pair.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("&")
}

/// Redacts sensitive query parameters and URL userinfo passwords while preserving non-sensitive params.
pub fn redact_url_query(raw_url: &str) -> String {
    if let Ok(mut parsed) = url::Url::parse(raw_url) {
        if parsed.password().is_some() {
            let _ = parsed.set_password(Some(REDACTED_VALUE));
        }
        if let Some(q) = parsed.query() {
            let redacted_q = redact_raw_query_segment(q);
            parsed.set_query(Some(&redacted_q));
        }
        return parsed.to_string();
    }

    let Some((before_q, after_q)) = raw_url.split_once('?') else {
        return raw_url.to_string();
    };
    if let Some((query_part, frag)) = after_q.split_once('#') {
        format!("{before_q}?{}#{frag}", redact_raw_query_segment(query_part))
    } else {
        format!("{before_q}?{}", redact_raw_query_segment(after_q))
    }
}

/// Produces a sanitized copy of `HttpRequestSpec` safe to store in Request History.
pub fn redact_request_for_history(
    request: &HttpRequestSpec,
    env_vars: &[EnvVariable],
) -> HttpRequestSpec {
    let url = redact_url_query(&redact_secrets_in_text(&request.url, env_vars));
    let params = redact_query_params(
        request
            .params
            .iter()
            .map(|p| KeyValueItem {
                key: p.key.clone(),
                value: redact_secrets_in_text(&p.value, env_vars),
                enabled: p.enabled,
            })
            .collect(),
    );
    let headers = redact_headers(
        request
            .headers
            .iter()
            .map(|h| KeyValueItem {
                key: h.key.clone(),
                value: redact_secrets_in_text(&h.value, env_vars),
                enabled: h.enabled,
            })
            .collect(),
    );
    let auth = match &request.auth {
        AuthConfig::None => AuthConfig::None,
        AuthConfig::Bearer { token } => AuthConfig::Bearer {
            token: if token.is_empty() {
                String::new()
            } else {
                REDACTED_VALUE.to_string()
            },
        },
        AuthConfig::Basic { username, password } => AuthConfig::Basic {
            username: username.clone(),
            password: if password.is_empty() {
                String::new()
            } else {
                REDACTED_VALUE.to_string()
            },
        },
        AuthConfig::ApiKey {
            key,
            value,
            in_location,
        } => AuthConfig::ApiKey {
            key: key.clone(),
            value: if value.is_empty() {
                String::new()
            } else {
                REDACTED_VALUE.to_string()
            },
            in_location: in_location.clone(),
        },
    };
    let body = match &request.body {
        BodyConfig::None => BodyConfig::None,
        BodyConfig::Json { content } => BodyConfig::Json {
            content: redact_secrets_in_text(content, env_vars),
        },
        BodyConfig::Raw {
            content,
            content_type,
        } => BodyConfig::Raw {
            content: redact_secrets_in_text(content, env_vars),
            content_type: content_type.clone(),
        },
        BodyConfig::Form { fields } => BodyConfig::Form {
            fields: redact_query_params(
                fields
                    .iter()
                    .map(|f| KeyValueItem {
                        key: f.key.clone(),
                        value: redact_secrets_in_text(&f.value, env_vars),
                        enabled: f.enabled,
                    })
                    .collect(),
            ),
        },
        BodyConfig::Graphql { query, variables } => BodyConfig::Graphql {
            query: redact_secrets_in_text(query, env_vars),
            variables: redact_secrets_in_text(variables, env_vars),
        },
    };

    HttpRequestSpec {
        id: request.id.clone(),
        name: request.name.clone(),
        method: request.method.clone(),
        url,
        params,
        headers,
        auth,
        body,
        assertions: request.assertions.clone(),
        extractors: request.extractors.clone(),
        timeout_ms: request.timeout_ms,
        follow_redirects: request.follow_redirects,
    }
}

pub fn sanitize_header_name(name: &str) -> String {
    name.chars()
        .filter(|&c| !matches!(c, '\r' | '\n' | '\0' | ':'))
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn sanitize_header_value(value: &str) -> String {
    value
        .chars()
        .filter(|&c| !matches!(c, '\r' | '\n' | '\0'))
        .collect()
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Minimal RFC 4648 standard Base64 encoder (used strictly for HTTP Basic Auth header).
pub fn encode_basic_auth(username: &str, password: &str) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let input = format!("{username}:{password}");
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 { u32::from(chunk[1]) } else { 0 };
        let b2 = if chunk.len() > 2 { u32::from(chunk[2]) } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    format!("Basic {out}")
}

#[cfg(test)]
#[path = "redact_tests.rs"]
mod tests;
