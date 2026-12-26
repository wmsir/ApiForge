use std::fmt::Write as _;
use std::time::Duration;

use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::net::http_client::{read_response_body_capped, shared_client};

const CATALOG_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_CATALOG_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePluginItem {
    pub slug: String,
    pub name: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub phase: String,
    #[serde(default)]
    pub slot: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub signature_hex: String,
    #[serde(default)]
    pub public_key_hex: String,
    #[serde(default)]
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePluginCatalogResult {
    pub ok: bool,
    pub catalog_url: String,
    pub plugins: Vec<RemotePluginItem>,
    pub verified_count: usize,
    pub summary: String,
    #[serde(default)]
    pub error: Option<String>,
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn hex_decode(raw: &str) -> Option<Vec<u8>> {
    let s = raw.trim().strip_prefix("0x").unwrap_or(raw.trim());
    let bytes = s.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let hi = hex_nibble(pair[0])?;
        let lo = hex_nibble(pair[1])?;
        out.push((hi << 4) | lo);
    }
    Some(out)
}

fn verify_ed25519(code: &[u8], pub_hex: &str, sig_hex: &str) -> bool {
    let Some(pub_bytes) = hex_decode(pub_hex) else { return false };
    let Some(sig_bytes) = hex_decode(sig_hex) else { return false };
    let Ok(pub_arr): Result<[u8; 32], _> = pub_bytes.try_into() else { return false };
    let Ok(sig_arr): Result<[u8; 64], _> = sig_bytes.try_into() else { return false };
    let Ok(vk) = VerifyingKey::from_bytes(&pub_arr) else { return false };
    let sig = Signature::from_bytes(&sig_arr);
    vk.verify(code, &sig).is_ok()
}

fn verify_plugin_item(item: &mut RemotePluginItem) {
    let expected_sha = item.sha256.trim();
    if expected_sha.is_empty() {
        item.verified = false;
        return;
    }
    let actual_sha = hex_encode(digest(&SHA256, item.code.as_bytes()).as_ref());
    if !actual_sha.eq_ignore_ascii_case(expected_sha) {
        item.verified = false;
        return;
    }
    let has_sig = !item.signature_hex.trim().is_empty() || !item.public_key_hex.trim().is_empty();
    item.verified = if has_sig {
        verify_ed25519(item.code.as_bytes(), &item.public_key_hex, &item.signature_hex)
    } else {
        true
    };
}

fn parse_catalog_plugins(raw: &str) -> Result<Vec<RemotePluginItem>, String> {
    let val: Value = serde_json::from_str(raw).map_err(|e| format!("invalid catalog JSON: {e}"))?;
    let arr = if val.is_array() {
        val
    } else if let Some(list) = val.get("plugins").cloned() {
        list
    } else {
        return Err("catalog JSON must be an array or an object containing 'plugins'".into());
    };
    serde_json::from_value(arr).map_err(|e| format!("invalid plugin entries: {e}"))
}

/// Fetches a remote plugin catalog (or parses inline JSON) and verifies SHA-256 + optional Ed25519 signatures.
pub async fn fetch_remote_plugin_catalog(
    catalog_url: &str,
) -> Result<RemotePluginCatalogResult, ApiForgeError> {
    let trimmed = catalog_url.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("catalogUrl must not be empty".into()));
    }
    let (label, raw_json) = if trimmed.starts_with('{') || trimmed.starts_with('[') {
        ("inline://catalog".to_string(), trimmed.to_string())
    } else {
        let parsed = url::Url::parse(trimmed)
            .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid catalog URL: {e}")))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(ApiForgeError::InvalidUrl("catalog URL must use http:// or https://".into()));
        }
        let client = shared_client(false)?;
        let resp = match client.get(parsed).timeout(CATALOG_TIMEOUT).send().await {
            Ok(r) => r,
            Err(e) => {
                return Ok(RemotePluginCatalogResult {
                    ok: false, catalog_url: trimmed.to_string(), plugins: Vec::new(), verified_count: 0,
                    summary: "Failed to fetch plugin catalog".into(), error: Some(e.to_string()),
                });
            }
        };
        let status = resp.status().as_u16();
        let (bytes, _) = read_response_body_capped(resp, MAX_CATALOG_BYTES).await?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if !(200..300).contains(&status) {
            return Ok(RemotePluginCatalogResult {
                ok: false, catalog_url: trimmed.to_string(), plugins: Vec::new(), verified_count: 0,
                summary: format!("Catalog request failed (HTTP {status})"),
                error: Some(format!("HTTP {status}: {}", text.chars().take(160).collect::<String>().trim())),
            });
        }
        (trimmed.to_string(), text)
    };

    let mut plugins = match parse_catalog_plugins(&raw_json) {
        Ok(list) => list,
        Err(err) => {
            return Ok(RemotePluginCatalogResult {
                ok: false, catalog_url: label, plugins: Vec::new(), verified_count: 0,
                summary: "Catalog parse failed".into(), error: Some(err),
            });
        }
    };
    for p in &mut plugins {
        verify_plugin_item(p);
    }
    let verified_count = plugins.iter().filter(|p| p.verified).count();
    let summary = format!("Loaded {} plugin(s) ({verified_count} verified)", plugins.len());
    Ok(RemotePluginCatalogResult {
        ok: true, catalog_url: label, plugins, verified_count, summary, error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn verifies_sha256_and_ed25519_over_inline_and_loopback_http() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let pk_hex = hex_encode(sk.verifying_key().as_bytes());
        let good_code = "export function run() { return 42; }";
        let good_sha = hex_encode(digest(&SHA256, good_code.as_bytes()).as_ref());
        let good_sig = hex_encode(&sk.sign(good_code.as_bytes()).to_bytes());
        let catalog = json!({
            "plugins": [
                { "slug": "signed-ok", "name": "Signed OK", "version": "1.0.0", "category": "auth", "slot": "hook", "code": good_code, "sha256": good_sha, "signatureHex": good_sig, "publicKeyHex": pk_hex },
                { "slug": "tampered", "name": "Tampered", "version": "1.0.0", "code": "evil()", "sha256": good_sha, "signatureHex": good_sig, "publicKeyHex": pk_hex },
                { "slug": "sha-only", "name": "SHA Only", "version": "1.0.0", "code": good_code, "sha256": good_sha }
            ]
        }).to_string();

        let inline_res = fetch_remote_plugin_catalog(&catalog).await.expect("inline");
        assert!(inline_res.ok && inline_res.plugins.len() == 3 && inline_res.verified_count == 2);
        assert!(inline_res.plugins[0].verified && !inline_res.plugins[1].verified && inline_res.plugins[2].verified);

        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        let body = catalog.clone();
        let handle = tokio::spawn(async move {
            let (mut sock, _) = srv.accept().await.expect("accept");
            let mut buf = [0u8; 1024];
            let _ = sock.read(&mut buf).await;
            let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            sock.write_all(resp.as_bytes()).await.expect("write");
        });
        let http_res = fetch_remote_plugin_catalog(&format!("http://127.0.0.1:{port}/catalog.json")).await.expect("http");
        handle.await.expect("srv");
        assert!(http_res.ok && http_res.verified_count == 2);
    }
}
