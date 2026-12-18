use std::time::{SystemTime, UNIX_EPOCH};

use crate::models::KeyValueItem;

pub const REDACTED_VALUE: &str = "[REDACTED]";

const SENSITIVE_HEADERS: &[&str] = &[
    "authorization",
    "proxy-authorization",
    "cookie",
    "set-cookie",
    "x-api-key",
    "x-auth-token",
];

pub fn is_sensitive_header(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    SENSITIVE_HEADERS.iter().any(|s| *s == lower)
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
mod tests {
    use super::*;

    #[test]
    fn redacts_sensitive_headers_only() {
        let headers = vec![
            KeyValueItem { key: "Authorization".into(), value: "Bearer topsecret".into(), enabled: true },
            KeyValueItem { key: "Set-Cookie".into(), value: "sid=12345".into(), enabled: true },
            KeyValueItem { key: "X-Api-Key".into(), value: "k-abc".into(), enabled: true },
            KeyValueItem { key: "Content-Type".into(), value: "application/json".into(), enabled: true },
        ];
        let redacted = redact_headers(headers);
        assert_eq!(redacted[0].value, REDACTED_VALUE);
        assert_eq!(redacted[1].value, REDACTED_VALUE);
        assert_eq!(redacted[2].value, REDACTED_VALUE);
        assert_eq!(redacted[3].value, "application/json");
    }

    #[test]
    fn encodes_basic_auth_header() {
        assert_eq!(encode_basic_auth("Aladdin", "open sesame"), "Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ==");
    }

    #[test]
    fn strips_crlf_from_headers() {
        assert_eq!(sanitize_header_name(" X-Test:\r\nEvil "), "X-TestEvil");
        assert_eq!(sanitize_header_value("ok\r\nSet-Cookie: bad=1"), "okSet-Cookie: bad=1");
    }
}
