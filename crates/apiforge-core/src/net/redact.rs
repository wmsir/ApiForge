use std::time::{SystemTime, UNIX_EPOCH};

use crate::models::KeyValueItem;

#[path = "redact_request.rs"]
mod redact_request;
pub use redact_request::redact_request_for_history;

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
    "x-amz-security-token",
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

pub fn redact_header_map(headers: &reqwest::header::HeaderMap) -> Vec<KeyValueItem> {
    headers
        .iter()
        .map(|(k, v)| {
            let key = k.as_str().to_string();
            let val = v.to_str().unwrap_or("");
            KeyValueItem {
                value: redact_header_value(&key, val),
                key,
                enabled: true,
            }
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

fn redact_fallback_userinfo(raw: &str) -> String {
    let Some(scheme_pos) = raw.find("://") else {
        return raw.to_string();
    };
    let auth_start = scheme_pos + 3;
    let rest = &raw[auth_start..];
    let auth_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..auth_end];
    let Some(at_rel) = authority.rfind('@') else {
        return raw.to_string();
    };
    let userinfo = &authority[..at_rel];
    let safe_userinfo = if let Some((user, pass)) = userinfo.split_once(':') {
        if pass.is_empty() {
            format!("{REDACTED_VALUE}:")
        } else {
            format!("{user}:{REDACTED_VALUE}")
        }
    } else if !userinfo.is_empty() {
        REDACTED_VALUE.to_string()
    } else {
        String::new()
    };
    format!(
        "{}{}{}",
        &raw[..auth_start],
        safe_userinfo,
        &rest[at_rel..]
    )
}

/// Redacts sensitive query parameters and URL userinfo passwords while preserving non-sensitive params.
pub fn redact_url_query(raw_url: &str) -> String {
    if !raw_url.contains("{{") {
        if let Ok(mut parsed) = url::Url::parse(raw_url) {
            if parsed.password().is_some() {
                let _ = parsed.set_password(Some(REDACTED_VALUE));
            } else if !parsed.username().is_empty() {
                let _ = parsed.set_username(REDACTED_VALUE);
            }
            if let Some(q) = parsed.query() {
                let redacted_q = redact_raw_query_segment(q);
                parsed.set_query(Some(&redacted_q));
            }
            return parsed.to_string();
        }
    }

    let cleaned = redact_fallback_userinfo(raw_url);
    let Some((before_q, after_q)) = cleaned.split_once('?') else {
        return cleaned;
    };
    if let Some((query_part, frag)) = after_q.split_once('#') {
        format!("{before_q}?{}#{frag}", redact_raw_query_segment(query_part))
    } else {
        format!("{before_q}?{}", redact_raw_query_segment(after_q))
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
