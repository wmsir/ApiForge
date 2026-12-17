use super::*;
use ed25519_dalek::{Signer, SigningKey};

const DEV_SEED: &[u8; 32] = b"APIFORGE-DEV-ONLY-SIGNING-SEED01";

pub(crate) fn issue(seed: &[u8; 32], edition: u8, expires_day: u16) -> String {
    let mut payload = vec![1u8, edition];
    payload.extend_from_slice(&[0xA1, 0xB2, 0xC3, 0xD4, 0xE5, 0xF6, 0x07, 0x18]);
    payload.extend_from_slice(&1000u16.to_le_bytes());
    payload.extend_from_slice(&expires_day.to_le_bytes());
    payload.push(3);
    let mut message = SIGNING_DOMAIN.to_vec();
    message.extend_from_slice(&payload);
    let signature = SigningKey::from_bytes(seed).sign(&message);
    let mut raw = payload;
    raw.extend_from_slice(&signature.to_bytes());
    canonical_key(&format!("AF1{}", codec::encode(&raw)))
}

#[test]
fn dev_seed_matches_embedded_dev_pubkey() {
    let derived = SigningKey::from_bytes(DEV_SEED).verifying_key();
    let hex: String = derived.as_bytes().iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(hex, DEV_PUBKEY_HEX);
}

#[test]
fn verifies_valid_key_and_decodes_fields() {
    let key = issue(DEV_SEED, 1, 0);
    assert!(key.starts_with("AF1-"));
    let payload = verify_license_key(&key, DEV_PUBKEY_HEX).expect("valid");
    assert_eq!(payload.edition, Edition::Pro);
    assert_eq!(payload.seats, 3);
    assert_eq!(payload.license_id_hex(), "A1B2C3D4E5F60718");
    assert!(!payload.is_expired(99_999));
}

#[test]
fn accepts_sloppy_pasting() {
    let key = issue(DEV_SEED, 2, 0);
    let sloppy = format!("  {}\n", key.to_lowercase().replace('-', " - "));
    let payload = verify_license_key(&sloppy, DEV_PUBKEY_HEX).expect("valid");
    assert_eq!(payload.edition, Edition::Business);
}

#[test]
fn rejects_tampered_foreign_and_truncated_keys() {
    let key = issue(DEV_SEED, 1, 0);
    let mut chars: Vec<char> = key.chars().collect();
    chars[6] = if chars[6] == 'A' { 'B' } else { 'A' };
    let tampered: String = chars.into_iter().collect();
    assert!(verify_license_key(&tampered, DEV_PUBKEY_HEX).is_err());

    let foreign = issue(&[9u8; 32], 1, 0);
    assert!(verify_license_key(&foreign, DEV_PUBKEY_HEX).is_err());

    assert!(verify_license_key(&key[..key.len() - 6], DEV_PUBKEY_HEX).is_err());
    assert!(verify_license_key("hello", DEV_PUBKEY_HEX).is_err());
}

#[test]
fn expiry_and_date_formatting() {
    let payload = verify_license_key(&issue(DEV_SEED, 1, 500), DEV_PUBKEY_HEX).expect("valid");
    assert!(payload.is_expired(501));
    assert!(!payload.is_expired(500));
    assert_eq!(format_day(0), "2024-01-01");
    assert_eq!(format_day(366), "2025-01-01");
}

/// Vector produced by `node scripts/license-tool.mjs issue --dev --seats 2 --expires 2030-01-01`
#[test]
fn verifies_key_issued_by_node_license_tool() {
    let code = "AF1-040HZ-ZH77V-7EJG2-X7429-0202Q-GH0RH-GSB5R-NV94Q-A8WFE-JSCMM-H77WQ-A3CDD-D3SG0-65874-B7QFN-8D384-C779M-1DR8P-7XXG6-WKT6B-YJP50-3F0WY-AGABQ-359YA-BTDQ6-0G";
    let payload = verify_license_key(code, DEV_PUBKEY_HEX).expect("node-issued key valid");
    assert_eq!(payload.edition, Edition::Pro);
    assert_eq!(payload.seats, 2);
    assert_eq!(format_day(payload.expires_day), "2030-01-01");
    assert_eq!(payload.license_id_hex(), "1FFE273ECEE9405D");
}
