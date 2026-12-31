use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_client::DbQueryResponse;

pub const TNS_TYPE_CONNECT: u8 = 0x01;
pub const TNS_TYPE_ACCEPT: u8 = 0x02;
pub const TNS_TYPE_ACK: u8 = 0x03;
pub const TNS_TYPE_REFUSE: u8 = 0x04;
pub const TNS_TYPE_REDIRECT: u8 = 0x05;
pub const TNS_TYPE_DATA: u8 = 0x06;
pub const TNS_TYPE_RESEND: u8 = 0x0B;
pub const TNS_TYPE_MARKER: u8 = 0x0C;

const MAX_TNS_PACKET: usize = 65_535;
const TNS_VERSION_314: u16 = 314;
const TNS_COMPAT_300: u16 = 300;

fn default_oracle_port() -> u16 { 1521 }
fn default_timeout_ms() -> u64 { 10_000 }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TnsPacketHeader {
    pub length: u16,
    pub packet_checksum: u16,
    pub packet_type: u8,
    pub packet_type_name: String,
    pub reserved: u8,
    pub header_checksum: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleTnsRequest {
    pub host: String,
    #[serde(default = "default_oracle_port")]
    pub port: u16,
    #[serde(default)]
    pub service_name: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub sql: String,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

fn tns_type_name(pkt_type: u8) -> String {
    match pkt_type {
        TNS_TYPE_CONNECT => "Connect".into(),
        TNS_TYPE_ACCEPT => "Accept".into(),
        TNS_TYPE_ACK => "Ack".into(),
        TNS_TYPE_REFUSE => "Refuse".into(),
        TNS_TYPE_REDIRECT => "Redirect".into(),
        TNS_TYPE_DATA => "Data".into(),
        TNS_TYPE_RESEND => "Resend".into(),
        TNS_TYPE_MARKER => "Marker".into(),
        other => format!("Unknown(0x{other:02X})"),
    }
}

/// Builds a pure-Rust Oracle TNS v314+ Connect (`0x01`) packet for `host:port/service_name`.
pub fn build_tns_connect_packet(host: &str, port: u16, service_name: &str) -> Result<Vec<u8>, ApiForgeError> {
    let (h, svc) = (host.trim(), service_name.trim());
    if h.is_empty() {
        return Err(ApiForgeError::InvalidInput("Oracle host is required".into()));
    }
    if [h, svc].iter().any(|s| s.contains(['(', ')', '\r', '\n', '\0'])) {
        return Err(ApiForgeError::InvalidInput("Oracle host or service_name contains invalid characters".into()));
    }
    let eff_svc = if svc.is_empty() { "ORCL" } else { svc };
    let desc = format!(
        "(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST={h})(PORT={port}))(CONNECT_DATA=(SERVICE_NAME={eff_svc})(CID=(PROGRAM=ApiForge))))"
    );
    let total = 58 + desc.len();
    if total > MAX_TNS_PACKET {
        return Err(ApiForgeError::InvalidInput("Oracle TNS Connect descriptor exceeds 65535 bytes".into()));
    }
    let mut pkt = vec![0u8; 58];
    pkt[0..2].copy_from_slice(&(total as u16).to_be_bytes());
    pkt[4] = TNS_TYPE_CONNECT;
    pkt[8..10].copy_from_slice(&TNS_VERSION_314.to_be_bytes());
    pkt[10..12].copy_from_slice(&TNS_COMPAT_300.to_be_bytes());
    pkt[14..16].copy_from_slice(&8192u16.to_be_bytes());
    pkt[16..18].copy_from_slice(&65_535u16.to_be_bytes());
    pkt[18..20].copy_from_slice(&0x7F08u16.to_be_bytes());
    pkt[22..24].copy_from_slice(&1u16.to_be_bytes());
    pkt[24..26].copy_from_slice(&(desc.len() as u16).to_be_bytes());
    pkt[26..28].copy_from_slice(&58u16.to_be_bytes());
    pkt[32] = 0x41; pkt[33] = 0x41;
    pkt.extend_from_slice(desc.as_bytes());
    Ok(pkt)
}

/// Parses the 8-byte Oracle TNS packet header.
pub fn parse_tns_packet_header(bytes: &[u8]) -> Result<TnsPacketHeader, ApiForgeError> {
    if bytes.len() < 8 {
        return Err(ApiForgeError::Stream("truncated Oracle TNS header (< 8 bytes)".into()));
    }
    let (length, packet_checksum, packet_type, reserved, header_checksum) = (
        u16::from_be_bytes([bytes[0], bytes[1]]), u16::from_be_bytes([bytes[2], bytes[3]]),
        bytes[4], bytes[5], u16::from_be_bytes([bytes[6], bytes[7]]),
    );
    Ok(TnsPacketHeader { length, packet_checksum, packet_type, packet_type_name: tns_type_name(packet_type), reserved, header_checksum })
}

/// Builds an Oracle TNS Data (`0x06`) packet with 2-byte `data_flags` and arbitrary TTC payload.
pub fn build_tns_data_packet(data_flags: u16, payload: &[u8]) -> Result<Vec<u8>, ApiForgeError> {
    let total = 10usize.saturating_add(payload.len());
    if total > MAX_TNS_PACKET {
        return Err(ApiForgeError::InvalidInput("Oracle TNS Data packet exceeds 65535 bytes".into()));
    }
    let mut pkt = Vec::with_capacity(total);
    pkt.extend_from_slice(&(total as u16).to_be_bytes());
    pkt.extend_from_slice(&[0x00, 0x00, TNS_TYPE_DATA, 0x00, 0x00, 0x00]);
    pkt.extend_from_slice(&data_flags.to_be_bytes());
    pkt.extend_from_slice(payload);
    Ok(pkt)
}

/// Builds a TTC Protocol Negotiation (`0x01`) TNS Data packet advertising TTC versions 6..1.
pub fn build_ttc_negotiation_packet() -> Vec<u8> {
    let mut payload = vec![0x01, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01, 0x00];
    payload.extend_from_slice(b"ApiForge-TNS\0");
    build_tns_data_packet(0x0000, &payload).unwrap_or_default()
}

/// Extracts `(ttc_version, server_banner)` from a TTC Protocol Negotiation (`0x01`) Data reply.
pub fn parse_ttc_negotiation_reply(pkt: &[u8]) -> Option<(u8, String)> {
    if pkt.len() < 12 || pkt[4] != TNS_TYPE_DATA || pkt[10] != 0x01 {
        return None;
    }
    let ttc_ver = pkt[11];
    let rest = &pkt[12..];
    let start = rest.iter().position(|&b| (0x20..=0x7E).contains(&b))?;
    let end = rest[start..]
        .iter()
        .position(|&b| !(0x20..=0x7E).contains(&b))
        .map_or(rest.len(), |i| start + i);
    Some((ttc_ver, String::from_utf8_lossy(&rest[start..end]).trim().to_string()))
}

/// Parses `(HOST=x)(PORT=y)` from a TNS Redirect (`0x05`) address descriptor.
pub fn parse_tns_redirect_address(detail: &str) -> Option<(String, u16)> {
    let up = detail.to_ascii_uppercase();
    let h_idx = up.find("HOST=")? + 5;
    let h_end = detail[h_idx..].find(')')?;
    let host = detail[h_idx..h_idx + h_end].trim().to_string();
    let p_idx = up.find("PORT=")? + 5;
    let p_end = detail[p_idx..].find(')')?;
    let port = detail[p_idx..p_idx + p_end].trim().parse::<u16>().ok()?;
    if host.is_empty() || port == 0 { None } else { Some((host, port)) }
}

async fn read_tns_frame(stream: &mut TcpStream, timeout: Duration) -> Result<(TnsPacketHeader, Vec<u8>), ApiForgeError> {
    let mut hdr_bytes = [0u8; 8];
    tokio::time::timeout(timeout, stream.read_exact(&mut hdr_bytes))
        .await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS header read timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS header read failed: {e}")))?;
    let hdr = parse_tns_packet_header(&hdr_bytes)?;
    let total = usize::from(hdr.length).max(8);
    let mut frame = vec![0u8; total];
    frame[..8].copy_from_slice(&hdr_bytes);
    if total > 8 {
        tokio::time::timeout(timeout, stream.read_exact(&mut frame[8..]))
            .await
            .map_err(|_| ApiForgeError::Stream("Oracle TNS body read timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS body read failed: {e}")))?;
    }
    Ok((hdr, frame))
}

fn read_be16(pkt: &[u8], off: usize) -> u16 {
    pkt.get(off..off + 2).map_or(0, |s| u16::from_be_bytes([s[0], s[1]]))
}

fn slice_utf8(pkt: &[u8], off: usize, len: usize) -> String {
    if len == 0 { return String::new(); }
    pkt.get(off..off.saturating_add(len))
        .map(|s| String::from_utf8_lossy(s).trim_matches('\0').to_string())
        .unwrap_or_default()
}

async fn connect_and_handshake(
    host: &str,
    port: u16,
    service: &str,
    timeout: Duration,
) -> Result<(TcpStream, TnsPacketHeader, Vec<u8>), ApiForgeError> {
    let pkt = build_tns_connect_packet(host, port, service)?;
    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host, port)))
        .await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS connect failed: {e}")))?;
    tokio::time::timeout(timeout, stream.write_all(&pkt))
        .await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS Connect write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS Connect write failed: {e}")))?;
    let (hdr, frame) = read_tns_frame(&mut stream, timeout).await?;
    if hdr.packet_type == TNS_TYPE_RESEND {
        tokio::time::timeout(timeout, stream.write_all(&pkt))
            .await
            .map_err(|_| ApiForgeError::Stream("Oracle TNS Resend write timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS Resend write failed: {e}")))?;
        let (hdr2, frame2) = read_tns_frame(&mut stream, timeout).await?;
        return Ok((stream, hdr2, frame2));
    }
    Ok((stream, hdr, frame))
}

/// Executes an Oracle TNS v314+ Connect/Accept/Redirect/Refuse + TTC version banner negotiation
/// and returns structured OALL8/ORDS diagnostics when SQL execution is requested over raw TNS.
pub async fn execute_oracle_tns_probe_and_query(req: OracleTnsRequest) -> Result<DbQueryResponse, ApiForgeError> {
    let host = req.host.trim();
    if host.is_empty() {
        return Err(ApiForgeError::InvalidInput("Oracle host is required".into()));
    }
    let port = if req.port == 0 { 1521 } else { req.port };
    let service = if req.service_name.trim().is_empty() { "ORCL" } else { req.service_name.trim() };
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
    let started = Instant::now();

    let (mut cur_host, mut cur_port, mut redirected_from) = (host.to_string(), port, None::<String>);
    let (mut stream, mut hdr, mut frame) = connect_and_handshake(&cur_host, cur_port, service, timeout).await?;

    if hdr.packet_type == TNS_TYPE_REDIRECT {
        let detail = slice_utf8(&frame, 10, usize::from(read_be16(&frame, 8)));
        if let Some((rh, rp)) = parse_tns_redirect_address(&detail) {
            redirected_from = Some(format!("{cur_host}:{cur_port}"));
            cur_host = rh;
            cur_port = rp;
            let (s2, h2, f2) = connect_and_handshake(&cur_host, cur_port, service, timeout).await?;
            stream = s2;
            hdr = h2;
            frame = f2;
        }
    }

    let mut banner = format!("Oracle TNS ({cur_host}:{cur_port}/{service})");
    if hdr.packet_type == TNS_TYPE_REFUSE {
        let reason = slice_utf8(&frame, 12, usize::from(read_be16(&frame, 10)));
        let msg = if reason.is_empty() { "Oracle TNS listener refused connection".into() } else { reason };
        let result = json!({
            "tnsPacketType": "Refuse", "serviceName": service, "redirectedFrom": redirected_from,
            "userReason": frame.get(8).copied().unwrap_or(0), "systemReason": frame.get(9).copied().unwrap_or(0),
            "detail": msg,
        });
        let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
        return Ok(DbQueryResponse {
            ok: false, engine: "oracle".into(), duration_ms: started.elapsed().as_millis() as u64,
            banner, result, raw_text, error: Some(msg),
        });
    }

    if hdr.packet_type != TNS_TYPE_ACCEPT {
        let msg = format!("Unexpected Oracle TNS reply packet: {}", hdr.packet_type_name);
        let result = json!({ "tnsPacketType": hdr.packet_type_name, "serviceName": service, "detail": msg });
        let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
        return Ok(DbQueryResponse {
            ok: false, engine: "oracle".into(), duration_ms: started.elapsed().as_millis() as u64,
            banner, result, raw_text, error: Some(msg),
        });
    }

    let negotiated_ver = read_be16(&frame, 8);
    let sdu = read_be16(&frame, 12);
    let tdu = read_be16(&frame, 14);
    let ttc_pkt = build_ttc_negotiation_packet();
    let ttc_res = if matches!(
        tokio::time::timeout(timeout.min(Duration::from_secs(3)), stream.write_all(&ttc_pkt)).await,
        Ok(Ok(()))
    ) {
        read_tns_frame(&mut stream, timeout.min(Duration::from_secs(3)))
            .await
            .ok()
            .and_then(|(_, tf)| parse_ttc_negotiation_reply(&tf))
    } else {
        None
    };

    let (mut ttc_ver, mut srv_banner) = (None::<u8>, String::new());
    if let Some((v, sb)) = ttc_res {
        ttc_ver = Some(v);
        srv_banner = sb.clone();
        if !sb.is_empty() { banner = format!("Oracle TTC v{v} ({cur_host}:{cur_port}/{service}) — {sb}"); }
    }

    let sql_trimmed = req.sql.trim();
    let needs_ords = !sql_trimmed.is_empty();
    let schema = if req.username.trim().is_empty() { "admin" } else { req.username.trim() };
    let diag = json!({
        "tnsPacketType": "Accept", "tnsVersion": negotiated_ver, "sdu": sdu, "tdu": tdu,
        "serviceName": service, "redirectedFrom": redirected_from, "ttcVersion": ttc_ver,
        "serverBanner": srv_banner, "authProtocol": "OALL8", "requiresOrdsForSql": needs_ords,
        "recommendedOrdsEndpoint": format!("https://{cur_host}/ords/{schema}/_/sql"),
        "sqlRequested": if needs_ords { Value::String(sql_trimmed.to_string()) } else { Value::Null },
    });
    let error = needs_ords.then(|| {
        format!("TNS+TTC handshake succeeded on {cur_host}:{cur_port}/{service}, but executing SQL over full OALL8 auth requires Oracle ORDS REST-SQL (https://{cur_host}/ords/{schema}/_/sql)")
    });
    let raw_text = serde_json::to_string_pretty(&diag).unwrap_or_else(|_| diag.to_string());
    Ok(DbQueryResponse {
        ok: !needs_ords, engine: "oracle".into(), duration_ms: started.elapsed().as_millis() as u64,
        banner, result: diag, raw_text, error,
    })
}

#[cfg(test)]
#[path = "db_oracle_tns_tests.rs"]
mod tests;
