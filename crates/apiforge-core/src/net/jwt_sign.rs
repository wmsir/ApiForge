use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

use crate::net::aws_sigv4::hmac_sha256;

/// Minimal RFC 4648 base64url encoder without padding.
pub fn base64url_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 { u32::from(chunk[1]) } else { 0 };
        let b2 = if chunk.len() > 2 { u32::from(chunk[2]) } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        }
    }
    out
}

/// Signs an HS256 JWT from a JSON payload string and HMAC secret.
/// Automatically injects `iat` if payload is a JSON object without `iat`.
pub fn sign_jwt_hs256(secret: &str, payload_json: &str) -> String {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    sign_jwt_hs256_at(secret, payload_json, Some(now_secs))
}

pub fn sign_jwt_hs256_at(secret: &str, payload_json: &str, auto_iat: Option<u64>) -> String {
    let header_b64 = base64url_encode(br#"{"alg":"HS256","typ":"JWT"}"#);
    let payload_str = if payload_json.trim().is_empty() {
        let mut obj = Map::new();
        if let Some(iat) = auto_iat {
            obj.insert("iat".into(), Value::from(iat));
        }
        Value::Object(obj).to_string()
    } else if let Ok(mut val) = serde_json::from_str::<Value>(payload_json.trim()) {
        if let (Some(iat), Some(obj)) = (auto_iat, val.as_object_mut()) {
            obj.entry("iat".to_string()).or_insert_with(|| Value::from(iat));
        }
        val.to_string()
    } else {
        payload_json.trim().to_string()
    };
    let payload_b64 = base64url_encode(payload_str.as_bytes());
    let signing_input = format!("{header_b64}.{payload_b64}");
    let mac = hmac_sha256(secret.as_bytes(), signing_input.as_bytes());
    let sig_b64 = base64url_encode(&mac);
    format!("{signing_input}.{sig_b64}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_hs256_jwt_deterministically() {
        let token = sign_jwt_hs256_at("my-secret", r#"{"sub":"123","iat":1700000000}"#, None);
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[0], "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
        assert!(!parts[2].contains('='));
        assert!(!parts[2].contains('+'));
        assert!(!parts[2].contains('/'));
    }

    #[test]
    fn injects_iat_when_missing() {
        let token = sign_jwt_hs256_at("sec", r#"{"sub":"alice"}"#, Some(1_700_000_000));
        let parts: Vec<&str> = token.split('.').collect();
        assert_eq!(parts.len(), 3);
        let expected_payload = base64url_encode(br#"{"iat":1700000000,"sub":"alice"}"#);
        let alt_payload = base64url_encode(br#"{"sub":"alice","iat":1700000000}"#);
        assert!(parts[1] == expected_payload || parts[1] == alt_payload);
    }
}
