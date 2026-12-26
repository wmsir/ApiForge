use std::fmt::Write as _;
use std::num::NonZeroU32;

use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::pbkdf2::{self, PBKDF2_HMAC_SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::{json, Value};

use crate::error::ApiForgeError;

use super::super::team_hub_extra::hub_request;
use super::{EncryptedEnvSyncResult, TeamAuditEntry, TeamLoginResult, TeamProposal, PBKDF2_ITERS};

pub(super) fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes { let _ = write!(out, "{b:02x}"); }
    out
}

pub(super) fn hex_decode(raw: &str) -> Option<Vec<u8>> {
    let b = raw.trim().as_bytes();
    if b.is_empty() || !b.len().is_multiple_of(2) { return None; }
    let mut out = Vec::with_capacity(b.len() / 2);
    for pair in b.as_chunks::<2>().0 {
        out.push((((pair[0] as char).to_digit(16)? as u8) << 4) | ((pair[1] as char).to_digit(16)? as u8));
    }
    Some(out)
}

pub(super) fn b64_encode(input: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (chunk.get(1).copied().map(u32::from).unwrap_or(0) << 8)
            | chunk.get(2).copied().map(u32::from).unwrap_or(0);
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { T[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}

pub(super) fn b64_decode(input: &str) -> Option<Vec<u8>> {
    let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.is_empty() || !clean.len().is_multiple_of(4) { return None; }
    let val = |b: u8| match b {
        b'A'..=b'Z' => Some(b - b'A'), b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52), b'+' => Some(62), b'/' => Some(63), _ => None,
    };
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for q in clean.as_chunks::<4>().0 {
        let (a, b) = (val(q[0])?, val(q[1])?);
        out.push((a << 2) | (b >> 4));
        if q[2] != b'=' {
            let c = val(q[2])?;
            out.push((b << 4) | (c >> 2));
            if q[3] != b'=' { out.push((c << 6) | val(q[3])?); }
        }
    }
    Some(out)
}

fn encrypt_env_payload(plaintext: &str, passphrase: &str) -> Result<String, ApiForgeError> {
    if passphrase.is_empty() { return Err(ApiForgeError::InvalidInput("passphrase is required".into())); }
    let rng = SystemRandom::new();
    let (mut salt, mut nonce_bytes) = ([0u8; 16], [0u8; 12]);
    rng.fill(&mut salt).and_then(|()| rng.fill(&mut nonce_bytes)).map_err(|_| ApiForgeError::Server("RNG failure".into()))?;
    let mut key_bytes = [0u8; 32];
    pbkdf2::derive(PBKDF2_HMAC_SHA256, NonZeroU32::new(PBKDF2_ITERS).unwrap(), &salt, passphrase.as_bytes(), &mut key_bytes);
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| ApiForgeError::Server("AES key error".into()))?);
    let mut in_out = plaintext.as_bytes().to_vec();
    key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce_bytes), Aad::empty(), &mut in_out)
        .map_err(|_| ApiForgeError::Server("AES-GCM encrypt error".into()))?;
    let mut env = Vec::with_capacity(28 + in_out.len());
    env.extend_from_slice(&salt); env.extend_from_slice(&nonce_bytes); env.extend_from_slice(&in_out);
    Ok(b64_encode(&env))
}

fn decrypt_env_payload(ciphertext_b64: &str, passphrase: &str) -> Result<String, ApiForgeError> {
    if passphrase.is_empty() { return Err(ApiForgeError::InvalidInput("passphrase is required".into())); }
    let raw = b64_decode(ciphertext_b64).ok_or_else(|| ApiForgeError::InvalidInput("invalid ciphertext base64".into()))?;
    if raw.len() < 44 { return Err(ApiForgeError::InvalidInput("ciphertext payload too short".into())); }
    let (salt, rest) = raw.split_at(16);
    let (nonce_slice, ct) = rest.split_at(12);
    let nonce_arr: [u8; 12] = nonce_slice.try_into().map_err(|_| ApiForgeError::InvalidInput("invalid nonce".into()))?;
    let mut key_bytes = [0u8; 32];
    pbkdf2::derive(PBKDF2_HMAC_SHA256, NonZeroU32::new(PBKDF2_ITERS).unwrap(), salt, passphrase.as_bytes(), &mut key_bytes);
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| ApiForgeError::Server("AES key error".into()))?);
    let mut buf = ct.to_vec();
    let plain = key.open_in_place(Nonce::assume_unique_for_key(nonce_arr), Aad::empty(), &mut buf)
        .map_err(|_| ApiForgeError::InvalidInput("decryption failed: wrong passphrase or corrupted payload".into()))?;
    String::from_utf8(plain.to_vec()).map_err(|_| ApiForgeError::InvalidInput("decrypted payload is not UTF-8".into()))
}

pub async fn team_hub_login_user(hub_url: &str, username: &str, password: &str) -> Result<TeamLoginResult, ApiForgeError> {
    let body = json!({"username": username, "password": password}).to_string();
    let (status, text) = hub_request(reqwest::Method::POST, hub_url, "/api/auth/login", "", Some(body)).await?;
    let val: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !(200..300).contains(&status) {
        let err = val.get("error").and_then(Value::as_str).unwrap_or(text.trim()).to_string();
        return Ok(TeamLoginResult { ok: false, username: username.into(), role: String::new(), token: String::new(), error: Some(err) });
    }
    Ok(serde_json::from_value(val)?)
}

pub async fn team_hub_list_audit(hub_url: &str, token: &str) -> Result<Vec<TeamAuditEntry>, ApiForgeError> {
    let (status, text) = hub_request(reqwest::Method::GET, hub_url, "/api/audit", token, None).await?;
    if !(200..300).contains(&status) { return Err(ApiForgeError::Http(format!("HTTP {status}: {}", text.trim()))); }
    let val: Value = serde_json::from_str(&text)?;
    Ok(serde_json::from_value(val.get("entries").cloned().unwrap_or_else(|| Value::Array(Vec::new())))?)
}

pub async fn team_hub_list_proposals(hub_url: &str, token: &str) -> Result<Vec<TeamProposal>, ApiForgeError> {
    let (status, text) = hub_request(reqwest::Method::GET, hub_url, "/api/proposals", token, None).await?;
    if !(200..300).contains(&status) { return Err(ApiForgeError::Http(format!("HTTP {status}: {}", text.trim()))); }
    let val: Value = serde_json::from_str(&text)?;
    Ok(serde_json::from_value(val.get("proposals").cloned().unwrap_or_else(|| Value::Array(Vec::new())))?)
}

pub async fn team_hub_submit_proposal(hub_url: &str, token: &str, proposal: TeamProposal) -> Result<TeamProposal, ApiForgeError> {
    let (status, text) = hub_request(reqwest::Method::POST, hub_url, "/api/proposals", token, Some(serde_json::to_string(&proposal)?)).await?;
    if !(200..300).contains(&status) { return Err(ApiForgeError::Http(format!("HTTP {status}: {}", text.trim()))); }
    Ok(serde_json::from_str(&text)?)
}

pub async fn team_hub_approve_proposal(hub_url: &str, token: &str, proposal_id: &str) -> Result<TeamProposal, ApiForgeError> {
    let body = json!({"id": proposal_id}).to_string();
    let (status, text) = hub_request(reqwest::Method::POST, hub_url, "/api/proposals/approve", token, Some(body)).await?;
    if !(200..300).contains(&status) { return Err(ApiForgeError::Http(format!("HTTP {status}: {}", text.trim()))); }
    let val: Value = serde_json::from_str(&text)?;
    Ok(serde_json::from_value(val.get("proposal").cloned().unwrap_or(val))?)
}

pub async fn team_hub_sync_encrypted_env(
    hub_url: &str, token: &str, passphrase: &str, mode: &str, env_json: &str,
) -> Result<EncryptedEnvSyncResult, ApiForgeError> {
    match mode.trim().to_ascii_lowercase().as_str() {
        "push" => {
            let ct = encrypt_env_payload(env_json, passphrase)?;
            let (st, text) = hub_request(reqwest::Method::POST, hub_url, "/api/environments/encrypted", token, Some(json!({"ciphertextB64": ct}).to_string())).await?;
            if !(200..300).contains(&st) {
                return Ok(EncryptedEnvSyncResult { ok: false, mode: "push".into(), env_json: String::new(), ciphertext_b64: String::new(), summary: format!("Encrypted push failed (HTTP {st})"), error: Some(text) });
            }
            Ok(EncryptedEnvSyncResult { ok: true, mode: "push".into(), env_json: String::new(), ciphertext_b64: ct, summary: "Encrypted environment pushed to Team Hub".into(), error: None })
        }
        "pull" => {
            let (st, text) = hub_request(reqwest::Method::GET, hub_url, "/api/environments/encrypted", token, None).await?;
            if !(200..300).contains(&st) {
                return Ok(EncryptedEnvSyncResult { ok: false, mode: "pull".into(), env_json: String::new(), ciphertext_b64: String::new(), summary: format!("Encrypted pull failed (HTTP {st})"), error: Some(text) });
            }
            let val: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let ct = val.get("ciphertextB64").and_then(Value::as_str).unwrap_or("").to_string();
            if ct.is_empty() {
                return Ok(EncryptedEnvSyncResult { ok: true, mode: "pull".into(), env_json: "{}".into(), ciphertext_b64: String::new(), summary: "No encrypted environment stored yet".into(), error: None });
            }
            match decrypt_env_payload(&ct, passphrase) {
                Ok(plain) => Ok(EncryptedEnvSyncResult { ok: true, mode: "pull".into(), env_json: plain, ciphertext_b64: ct, summary: "Decrypted team environment from Hub".into(), error: None }),
                Err(e) => Ok(EncryptedEnvSyncResult { ok: false, mode: "pull".into(), env_json: String::new(), ciphertext_b64: ct, summary: "Decryption failed".into(), error: Some(e.to_string()) }),
            }
        }
        other => Err(ApiForgeError::InvalidInput(format!("unsupported encrypted env sync mode: {other}"))),
    }
}
