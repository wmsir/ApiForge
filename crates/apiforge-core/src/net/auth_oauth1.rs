use std::time::{SystemTime, UNIX_EPOCH};

use ring::{hmac, rand, signature};
use serde_json::{Map, Value};

use crate::error::ApiForgeError;
use crate::net::jwt_sign::base64url_encode;

/// Credentials and parameters for RFC 5849 OAuth 1.0a request signing.
#[derive(Debug, Clone, Copy)]
pub struct OAuth1Credentials<'a> {
    pub consumer_key: &'a str,
    pub consumer_secret: &'a str,
    pub token: &'a str,
    pub token_secret: &'a str,
    pub signature_method: &'a str,
    pub realm: &'a str,
}

fn rfc3986_encode(input: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(input.len());
    for &b in input.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0F) as usize] as char);
        }
    }
    out
}

fn b64_std_encode(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16)
            | (if c.len() > 1 { u32::from(c[1]) << 8 } else { 0 })
            | (if c.len() > 2 { u32::from(c[2]) } else { 0 });
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if c.len() > 1 { T[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if c.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}

fn b64_std_decode(input: &str) -> Result<Vec<u8>, ApiForgeError> {
    let (mut out, mut buf, mut bits) = (Vec::with_capacity(input.len() * 3 / 4), 0u32, 0u8);
    for b in input.bytes() {
        if b == b'=' || b.is_ascii_whitespace() { continue; }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(ApiForgeError::InvalidInput("invalid base64 in PEM key".into())),
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 { bits -= 8; out.push(((buf >> bits) & 0xFF) as u8); }
    }
    if out.is_empty() { return Err(ApiForgeError::InvalidInput("PEM private key body is empty".into())); }
    Ok(out)
}

fn decode_pem_private_key(pem: &str) -> Result<Vec<u8>, ApiForgeError> {
    let trimmed = pem.trim();
    if trimmed.is_empty() { return Err(ApiForgeError::InvalidInput("PEM private key is required".into())); }
    if trimmed.contains("BEGIN ENCRYPTED PRIVATE KEY") || trimmed.contains("Proc-Type: 4,ENCRYPTED") {
        return Err(ApiForgeError::InvalidInput("encrypted PEM private keys are not supported".into()));
    }
    let (mut in_block, mut body) = (false, String::new());
    for line in trimmed.lines().map(str::trim) {
        if line.starts_with("-----BEGIN ") && line.contains("PRIVATE KEY") && line.ends_with("-----") {
            body.clear();
            in_block = true;
            continue;
        }
        if line.starts_with("-----END ") && line.ends_with("-----") && in_block { break; }
        if in_block && !line.is_empty() { body.push_str(line); }
    }
    if !in_block {
        return Err(ApiForgeError::InvalidInput("expected PEM block with -----BEGIN PRIVATE KEY-----".into()));
    }
    b64_std_decode(&body)
}

fn escape_quoted(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

/// Builds an RFC 5849 OAuth 1.0a `Authorization` header with current timestamp and random nonce.
pub fn build_oauth1_header(
    method: &str,
    url: &url::Url,
    creds: &OAuth1Credentials<'_>,
) -> Result<String, ApiForgeError> {
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    build_oauth1_header_at(method, url, creds, ts, &nonce)
}

/// Builds a deterministic RFC 5849 OAuth 1.0a `Authorization` header (`HMAC-SHA1`, `HMAC-SHA256`, `PLAINTEXT`).
pub fn build_oauth1_header_at(
    method: &str,
    url: &url::Url,
    creds: &OAuth1Credentials<'_>,
    timestamp: u64,
    nonce: &str,
) -> Result<String, ApiForgeError> {
    let consumer_key = creds.consumer_key.trim();
    if consumer_key.is_empty() {
        return Err(ApiForgeError::InvalidInput("OAuth 1.0 consumer key is required".into()));
    }
    let clean_nonce = nonce.trim();
    if clean_nonce.is_empty() {
        return Err(ApiForgeError::InvalidInput("OAuth 1.0 nonce is required".into()));
    }
    let sig_upper = creds.signature_method.trim().to_ascii_uppercase();
    let sig_method = match sig_upper.as_str() {
        "" | "HMAC-SHA1" => "HMAC-SHA1",
        "HMAC-SHA256" => "HMAC-SHA256",
        "PLAINTEXT" => "PLAINTEXT",
        other => return Err(ApiForgeError::InvalidInput(format!("unsupported OAuth 1.0 signature method: {other}"))),
    };
    let host = url.host_str().ok_or_else(|| ApiForgeError::InvalidUrl("OAuth 1.0 URL missing host".into()))?.to_ascii_lowercase();
    let authority = match url.port() { Some(p) => format!("{host}:{p}"), None => host };
    let base_uri = format!("{}://{authority}{}", url.scheme().to_ascii_lowercase(), url.path());
    let ts_str = timestamp.to_string();
    let token = creds.token.trim();

    let mut oauth_params: Vec<(&str, &str)> = vec![
        ("oauth_consumer_key", consumer_key),
        ("oauth_nonce", clean_nonce),
        ("oauth_signature_method", sig_method),
        ("oauth_timestamp", ts_str.as_str()),
        ("oauth_version", "1.0"),
    ];
    if !token.is_empty() { oauth_params.push(("oauth_token", token)); }

    let mut norm_pairs: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (rfc3986_encode(&k), rfc3986_encode(&v))).collect();
    for &(k, v) in &oauth_params { norm_pairs.push((rfc3986_encode(k), rfc3986_encode(v))); }
    norm_pairs.sort();

    let param_str = norm_pairs.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("&");
    let base_string = format!(
        "{}&{}&{}",
        rfc3986_encode(&method.trim().to_ascii_uppercase()),
        rfc3986_encode(&base_uri),
        rfc3986_encode(&param_str),
    );
    let signing_key = format!("{}&{}", rfc3986_encode(creds.consumer_secret), rfc3986_encode(creds.token_secret));
    let signature_val = match sig_method {
        "HMAC-SHA1" => {
            let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, signing_key.as_bytes());
            b64_std_encode(hmac::sign(&key, base_string.as_bytes()).as_ref())
        }
        "HMAC-SHA256" => {
            let key = hmac::Key::new(hmac::HMAC_SHA256, signing_key.as_bytes());
            b64_std_encode(hmac::sign(&key, base_string.as_bytes()).as_ref())
        }
        _ => signing_key,
    };

    let mut header_parts = Vec::with_capacity(oauth_params.len() + 2);
    let realm = creds.realm.trim();
    if !realm.is_empty() { header_parts.push(format!("realm=\"{}\"", escape_quoted(realm))); }
    oauth_params.push(("oauth_signature", signature_val.as_str()));
    oauth_params.sort_by_key(|(k, _)| *k);
    for (k, v) in oauth_params { header_parts.push(format!("{k}=\"{}\"", rfc3986_encode(v))); }
    Ok(format!("OAuth {}", header_parts.join(", ")))
}

/// Signs a JWT using `HS256`, `HS384`, `HS512`, `RS256`, or `ES256`.
pub fn sign_jwt_with_alg(
    alg: &str,
    secret_or_pem: &str,
    payload_json: &str,
    auto_iat: Option<u64>,
) -> Result<String, ApiForgeError> {
    let canonical = match alg.trim().to_ascii_uppercase().as_str() {
        "" | "HS256" => "HS256",
        "HS384" => "HS384",
        "HS512" => "HS512",
        "RS256" => "RS256",
        "ES256" => "ES256",
        other => return Err(ApiForgeError::InvalidInput(format!("unsupported JWT algorithm: {other}"))),
    };
    let header_b64 = base64url_encode(format!(r#"{{"alg":"{canonical}","typ":"JWT"}}"#).as_bytes());
    let payload_str = if payload_json.trim().is_empty() {
        let mut obj = Map::new();
        if let Some(iat) = auto_iat { obj.insert("iat".into(), Value::from(iat)); }
        Value::Object(obj).to_string()
    } else if let Ok(mut val) = serde_json::from_str::<Value>(payload_json.trim()) {
        if let (Some(iat), Some(obj)) = (auto_iat, val.as_object_mut()) {
            obj.entry("iat".to_string()).or_insert_with(|| Value::from(iat));
        }
        val.to_string()
    } else {
        payload_json.trim().to_string()
    };
    let signing_input = format!("{header_b64}.{}", base64url_encode(payload_str.as_bytes()));

    let sig_bytes = match canonical {
        "HS256" | "HS384" | "HS512" => {
            let hmac_alg = match canonical { "HS384" => hmac::HMAC_SHA384, "HS512" => hmac::HMAC_SHA512, _ => hmac::HMAC_SHA256 };
            hmac::sign(&hmac::Key::new(hmac_alg, secret_or_pem.as_bytes()), signing_input.as_bytes()).as_ref().to_vec()
        }
        "RS256" => {
            let der = decode_pem_private_key(secret_or_pem)?;
            let kp = signature::RsaKeyPair::from_pkcs8(&der)
                .or_else(|_| signature::RsaKeyPair::from_der(&der))
                .map_err(|e| ApiForgeError::InvalidInput(format!("invalid RS256 private key PEM: {e}")))?;
            let rng = rand::SystemRandom::new();
            let mut out = vec![0u8; kp.public().modulus_len()];
            kp.sign(&signature::RSA_PKCS1_SHA256, &rng, signing_input.as_bytes(), &mut out)
                .map_err(|_| ApiForgeError::InvalidInput("RS256 JWT signing failed".into()))?;
            out
        }
        "ES256" => {
            let der = decode_pem_private_key(secret_or_pem)?;
            let rng = rand::SystemRandom::new();
            let kp = signature::EcdsaKeyPair::from_pkcs8(&signature::ECDSA_P256_SHA256_FIXED_SIGNING, &der, &rng)
                .map_err(|e| ApiForgeError::InvalidInput(format!("invalid ES256 PKCS#8 private key PEM: {e}")))?;
            kp.sign(&rng, signing_input.as_bytes())
                .map_err(|_| ApiForgeError::InvalidInput("ES256 JWT signing failed".into()))?
                .as_ref().to_vec()
        }
        _ => unreachable!(),
    };
    Ok(format!("{signing_input}.{}", base64url_encode(&sig_bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::KeyPair as _;

    fn b64url_decode(s: &str) -> Vec<u8> {
        b64_std_decode(&s.replace('-', "+").replace('_', "/")).expect("decode b64url")
    }

    #[test]
    fn verifies_rfc5849_oauth1_hmac_sha1_sha256_and_plaintext() {
        let url = url::Url::parse("http://photos.example.net/photos?file=vacation.jpg&size=original").unwrap();
        let creds = OAuth1Credentials {
            consumer_key: "dpf43f3p2l4k3l03", consumer_secret: "kd94hf93k423kf44",
            token: "nnch734d00sl2jdk", token_secret: "pfkkdhi9sl3r4s00",
            signature_method: "HMAC-SHA1", realm: "Photos",
        };
        let hdr = build_oauth1_header_at("GET", &url, &creds, 1_191_242_096, "kllo9940pd9333jh").unwrap();
        assert!(hdr.starts_with(r#"OAuth realm="Photos", "#));
        assert!(hdr.contains(r#"oauth_signature="tR3%2BTy81lMeYAr%2FFid0kMTYa%2FWM%3D""#));

        let sha256_creds = OAuth1Credentials { signature_method: "HMAC-SHA256", realm: "", ..creds };
        let hdr256 = build_oauth1_header_at("GET", &url, &sha256_creds, 1_191_242_096, "kllo9940pd9333jh").unwrap();
        assert!(hdr256.contains(r#"oauth_signature="WVPzl1j6ZsnkIjWr7e3OZ3jkenL57KwaLFhYsroX1hg%3D""#));

        let plain_creds = OAuth1Credentials { signature_method: "PLAINTEXT", realm: "", ..creds };
        let hdr_plain = build_oauth1_header_at("GET", &url, &plain_creds, 1_191_242_096, "nonce1").unwrap();
        assert!(hdr_plain.contains(r#"oauth_signature="kd94hf93k423kf44%26pfkkdhi9sl3r4s00""#));
        assert!(build_oauth1_header("GET", &url, &OAuth1Credentials { consumer_key: "", ..creds }).is_err());
    }

    #[test]
    fn signs_hs256_hs384_hs512_and_verifies_real_es256_jwt() {
        let payload = r#"{"sub":"u-42","iat":1700000000}"#;
        for (alg, len) in [("HS256", 32usize), ("HS384", 48), ("HS512", 64)] {
            let tok = sign_jwt_with_alg(alg, "super-secret", payload, None).unwrap();
            let parts: Vec<&str> = tok.split('.').collect();
            assert_eq!((parts.len(), b64url_decode(parts[2]).len()), (3, len));
        }
        assert_eq!(
            sign_jwt_with_alg("HS256", "my-secret", payload, None).unwrap(),
            crate::net::jwt_sign::sign_jwt_hs256_at("my-secret", payload, None),
        );

        let rng = rand::SystemRandom::new();
        let pkcs8 = signature::EcdsaKeyPair::generate_pkcs8(&signature::ECDSA_P256_SHA256_FIXED_SIGNING, &rng).unwrap();
        let kp = signature::EcdsaKeyPair::from_pkcs8(&signature::ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).unwrap();
        let pem = format!("-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n", b64_std_encode(pkcs8.as_ref()));
        let jwt = sign_jwt_with_alg("ES256", &pem, r#"{"sub":"alice"}"#, Some(1_700_000_000)).unwrap();
        let parts: Vec<&str> = jwt.split('.').collect();
        let sig_bytes = b64url_decode(parts[2]);
        assert_eq!((parts.len(), sig_bytes.len()), (3, 64));
        let verifier = signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, kp.public_key().as_ref());
        verifier.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &sig_bytes).expect("ES256 verify");
        assert!(sign_jwt_with_alg("PS256", "k", "{}", None).is_err());
        assert!(sign_jwt_with_alg("RS256", "not-a-pem", "{}", None).is_err());
    }
}
