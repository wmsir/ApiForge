//! Offline-verifiable ApiForge license keys.
//!
//! Key text: `AF1-XXXXX-XXXXX-...` = Crockford Base32 of `payload (15 bytes) || Ed25519 signature (64 bytes)`.
//! Signature covers `SIGNING_DOMAIN || payload`.

use ed25519_dalek::{Signature, VerifyingKey};
use serde::Serialize;

use crate::error::ApiForgeError;
use crate::license::codec;

pub const KEY_PREFIX: &str = "AF1-";
pub const SIGNING_DOMAIN: &[u8] = b"APIFORGE-LICENSE-V1";
const PAYLOAD_LEN: usize = 15;
const SIGNATURE_LEN: usize = 64;
const PAYLOAD_VERSION: u8 = 1;
/// Days are counted from 2024-01-01 (= Unix day 19723).
pub const EPOCH_UNIX_DAY: i64 = 19_723;

/// DEV ONLY public key (seed: `APIFORGE-DEV-ONLY-SIGNING-SEED01`).
/// Release builds MUST set `APIFORGE_LICENSE_PUBKEY` (enforced by `build.rs`).
pub const DEV_PUBKEY_HEX: &str =
    "f35b31ec66308d3a254167bc515629917abcd09dfd58602b4467cb75366a5702";

pub const EMBEDDED_PUBKEY_HEX: &str = match option_env!("APIFORGE_LICENSE_PUBKEY") {
    Some(key) => key,
    None => DEV_PUBKEY_HEX,
};

pub fn uses_dev_key() -> bool {
    EMBEDDED_PUBKEY_HEX.eq_ignore_ascii_case(DEV_PUBKEY_HEX)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Edition {
    Pro,
    Business,
}

impl Edition {
    fn from_code(code: u8) -> Option<Self> {
        match code {
            1 => Some(Self::Pro),
            2 => Some(Self::Business),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LicensePayload {
    pub edition: Edition,
    pub license_id: [u8; 8],
    pub issued_day: u16,
    /// 0 = perpetual.
    pub expires_day: u16,
    pub seats: u8,
}

impl LicensePayload {
    pub fn license_id_hex(&self) -> String {
        self.license_id.iter().map(|b| format!("{b:02X}")).collect()
    }

    pub fn is_expired(&self, today_day: i64) -> bool {
        self.expires_day != 0 && today_day > i64::from(self.expires_day)
    }
}

fn parse_hex_key(hex: &str) -> Result<VerifyingKey, ApiForgeError> {
    let bad = || ApiForgeError::LicenseInvalid("embedded public key is malformed".to_string());
    if hex.len() != 64 {
        return Err(bad());
    }
    let mut bytes = [0u8; 32];
    for (i, byte) in bytes.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).map_err(|_| bad())?;
    }
    VerifyingKey::from_bytes(&bytes).map_err(|_| bad())
}

fn decode_payload(raw: &[u8]) -> Result<LicensePayload, ApiForgeError> {
    let invalid = |why: &str| ApiForgeError::LicenseInvalid(why.to_string());
    if raw[0] != PAYLOAD_VERSION {
        return Err(invalid("unsupported key version"));
    }
    let edition = Edition::from_code(raw[1]).ok_or_else(|| invalid("unknown edition"))?;
    let mut license_id = [0u8; 8];
    license_id.copy_from_slice(&raw[2..10]);
    Ok(LicensePayload {
        edition,
        license_id,
        issued_day: u16::from_le_bytes([raw[10], raw[11]]),
        expires_day: u16::from_le_bytes([raw[12], raw[13]]),
        seats: raw[14],
    })
}

pub fn verify_license_key(text: &str, pubkey_hex: &str) -> Result<LicensePayload, ApiForgeError> {
    let invalid = |why: &str| ApiForgeError::LicenseInvalid(why.to_string());
    let cleaned: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    let upper = cleaned.to_ascii_uppercase();
    let body = upper
        .strip_prefix(KEY_PREFIX)
        .ok_or_else(|| invalid("key must start with AF1-"))?;
    let raw = codec::decode(body).ok_or_else(|| invalid("key contains invalid characters"))?;
    if raw.len() != PAYLOAD_LEN + SIGNATURE_LEN {
        return Err(invalid("key length is wrong (incomplete copy?)"));
    }
    let (payload_bytes, sig_bytes) = raw.split_at(PAYLOAD_LEN);
    let signature = Signature::from_slice(sig_bytes).map_err(|_| invalid("bad signature"))?;

    let mut message = Vec::with_capacity(SIGNING_DOMAIN.len() + PAYLOAD_LEN);
    message.extend_from_slice(SIGNING_DOMAIN);
    message.extend_from_slice(payload_bytes);
    parse_hex_key(pubkey_hex)?
        .verify_strict(&message, &signature)
        .map_err(|_| invalid("signature does not match"))?;

    let payload = decode_payload(payload_bytes)?;
    if crate::license::revoked::is_revoked(&payload.license_id_hex()) {
        return Err(invalid("this key has been revoked"));
    }
    Ok(payload)
}

pub fn canonical_key(text: &str) -> String {
    let upper: String = text
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect::<String>()
        .to_ascii_uppercase();
    let body = upper.strip_prefix("AF1").unwrap_or(&upper);
    let groups: Vec<String> = body
        .as_bytes()
        .chunks(5)
        .map(|c| String::from_utf8_lossy(c).to_string())
        .collect();
    format!("{KEY_PREFIX}{}", groups.join("-"))
}

pub fn today_day() -> i64 {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    secs.div_euclid(86_400) - EPOCH_UNIX_DAY
}

pub fn format_day(day: u16) -> String {
    let z = i64::from(day) + EPOCH_UNIX_DAY + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

#[cfg(test)]
#[path = "key_tests.rs"]
pub(crate) mod tests;
