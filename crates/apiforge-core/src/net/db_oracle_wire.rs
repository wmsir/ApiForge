use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
use crate::net::db_oracle_tns::{build_tns_data_packet, TNS_TYPE_DATA};

pub const TTC_CODE_PROTOCOL: u8 = 0x01;
pub const TTC_CODE_DATA_TYPES: u8 = 0x02;
pub const TTC_CODE_FUNCTION: u8 = 0x03;
pub const TTC_CODE_ERROR: u8 = 0x04;
pub const TTC_CODE_RETURN_STATUS: u8 = 0x09;
pub const TTC_FN_OAUTH: u8 = 0x73;
pub const TTC_FN_OSESSKEY: u8 = 0x76;
pub const TTC_FN_OALL8: u8 = 0x5E;

pub const CHARSET_AL32UTF8: u16 = 873;
pub const CHARSET_AL16UTF16: u16 = 2000;
const MAX_SQL_BYTES: usize = 60_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleErrorInfo {
    pub code: String,
    pub numeric_code: u32,
    pub message: String,
}

fn push_ttc_bytes(out: &mut Vec<u8>, data: &[u8]) {
    if data.is_empty() {
        out.push(0x00);
    } else if data.len() <= 252 {
        out.push(data.len() as u8);
        out.extend_from_slice(data);
    } else {
        out.push(0xFE);
        for chunk in data.chunks(252) {
            out.push(chunk.len() as u8);
            out.extend_from_slice(chunk);
        }
        out.push(0x00);
    }
}

fn push_ttc_kv(out: &mut Vec<u8>, key: &str, val: &str) {
    push_ttc_bytes(out, key.as_bytes());
    push_ttc_bytes(out, val.as_bytes());
    out.push(0x00);
}

/// Builds a TTC8 Data Types Negotiation (`0x02`) TNS Data packet advertising AL32UTF8/AL16UTF16.
pub fn build_ttc_data_types_packet() -> Vec<u8> {
    let mut payload = Vec::with_capacity(48);
    payload.push(TTC_CODE_DATA_TYPES);
    payload.extend_from_slice(&CHARSET_AL32UTF8.to_le_bytes());
    payload.extend_from_slice(&CHARSET_AL16UTF16.to_le_bytes());
    payload.push(0x01);
    payload.extend_from_slice(&[0x06, 0x01, 0x01, 0x01, 0x0D, 0x01, 0x01]);
    payload.extend_from_slice(&[0x02, 0x01, 0x01]);
    payload.extend_from_slice(&[1, 1, 2, 2, 12, 12, 23, 23, 112, 112, 0]);
    build_tns_data_packet(0x0000, &payload).unwrap_or_default()
}

/// Parses a TTC8 Data Types Negotiation (`0x02`) reply into `(charset_id, ncharset_id)`.
pub fn parse_ttc_data_types_reply(pkt: &[u8]) -> Option<(u16, u16)> {
    if pkt.len() < 15 || pkt[4] != TNS_TYPE_DATA || pkt[10] != TTC_CODE_DATA_TYPES {
        return None;
    }
    let charset = u16::from_le_bytes([pkt[11], pkt[12]]);
    let ncharset = u16::from_le_bytes([pkt[13], pkt[14]]);
    Some((charset, ncharset))
}

/// Builds a TTC8 `OSESSKEY` (`0x76`) or `OAUTH` (`0x73`) authentication frame wrapped in TNS Data.
pub fn build_ttc_auth_frame(
    username: &str, service_name: &str, osesskey_phase: bool,
) -> Result<Vec<u8>, ApiForgeError> {
    let user = username.trim();
    if user.is_empty() || user.contains('\0') {
        return Err(ApiForgeError::InvalidInput("Oracle username is required for TTC auth frame".into()));
    }
    let svc = if service_name.trim().is_empty() { "ORCL" } else { service_name.trim() };
    let mut payload = Vec::with_capacity(128);
    payload.push(TTC_CODE_FUNCTION);
    payload.push(if osesskey_phase { TTC_FN_OSESSKEY } else { TTC_FN_OAUTH });
    payload.push(if osesskey_phase { 0x01 } else { 0x02 });
    payload.push(0x01);
    push_ttc_bytes(&mut payload, user.as_bytes());
    let auth_mode: u32 = if osesskey_phase { 0x0000_0001 } else { 0x0000_0101 };
    payload.extend_from_slice(&auth_mode.to_be_bytes());
    payload.push(0x03);
    push_ttc_kv(&mut payload, "AUTH_TERMINAL", "ApiForge");
    push_ttc_kv(&mut payload, "AUTH_PROGRAM_NM", "ApiForge");
    push_ttc_kv(&mut payload, "AUTH_SID", svc);
    build_tns_data_packet(0x0000, &payload)
}

/// Builds a TTC8 `OALL8` (`0x5E`) SQL parse/execute/fetch frame wrapped in TNS Data.
pub fn build_oall8_sql_frame(sql: &str, seq_num: u8, fetch_rows: u32) -> Result<Vec<u8>, ApiForgeError> {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("SQL statement is required for OALL8 frame".into()));
    }
    if trimmed.len() > MAX_SQL_BYTES {
        return Err(ApiForgeError::InvalidInput("SQL statement exceeds single TNS packet limit".into()));
    }
    let options: u32 = 0x0000_0061; // Parse | Execute | Fetch
    let clamped_fetch = fetch_rows.clamp(1, 500);
    let mut payload = Vec::with_capacity(trimmed.len() + 32);
    payload.push(TTC_CODE_FUNCTION);
    payload.push(TTC_FN_OALL8);
    payload.push(seq_num);
    payload.extend_from_slice(&options.to_be_bytes());
    payload.extend_from_slice(&0u32.to_be_bytes());
    payload.extend_from_slice(&(trimmed.len() as u32).to_be_bytes());
    push_ttc_bytes(&mut payload, trimmed.as_bytes());
    payload.extend_from_slice(&clamped_fetch.to_be_bytes());
    build_tns_data_packet(0x0000, &payload)
}

/// Extracts structured Oracle error info (`ORA-xxxxx` or TNS `(ERR=xxxxx)`) from raw wire bytes.
pub fn parse_ora_error(data: &[u8]) -> Option<OracleErrorInfo> {
    let text = String::from_utf8_lossy(data);
    let upper = text.to_ascii_uppercase();
    if let Some(pos) = upper.find("ORA-") {
        let after = &upper.as_bytes()[pos + 4..];
        let dlen = after.iter().take(5).take_while(|b| b.is_ascii_digit()).count();
        if dlen >= 4 {
            let numeric_code = upper[pos + 4..pos + 4 + dlen].parse::<u32>().ok()?;
            let rest = &text[pos..];
            let end = rest.find(|c: char| matches!(c, '\0' | '\r' | '\n')).unwrap_or(rest.len());
            return Some(OracleErrorInfo {
                code: format!("ORA-{numeric_code:05}"),
                numeric_code,
                message: rest[..end].trim().to_string(),
            });
        }
    }
    if let Some(pos) = upper.find("ERR=") {
        let after = &upper.as_bytes()[pos + 4..];
        let dlen = after.iter().take(6).take_while(|b| b.is_ascii_digit()).count();
        if dlen >= 3 {
            let numeric_code = upper[pos + 4..pos + 4 + dlen].parse::<u32>().ok()?;
            let clean: String = text.chars().filter(|c| c.is_ascii_graphic() || *c == ' ').collect();
            return Some(OracleErrorInfo {
                code: format!("ORA-{numeric_code:05}"),
                numeric_code,
                message: clean.trim().to_string(),
            });
        }
    }
    None
}
