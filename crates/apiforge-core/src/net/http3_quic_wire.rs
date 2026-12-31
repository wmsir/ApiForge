use std::net::SocketAddr;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::net::{lookup_host, UdpSocket};

use crate::error::ApiForgeError;
use crate::net::http_client::shared_client_with_tls;

pub const QUIC_VERSION_1: u32 = 0x0000_0001;
pub const QUIC_VERSION_2: u32 = 0x6b33_43cf;
pub const QUIC_MIN_INITIAL_BYTES: usize = 1200;
const QUIC_MAX_CID_LEN: usize = 20;
const RETRY_INTEGRITY_TAG_LEN: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QuicPacketKind {
    Initial, VersionNegotiation, Retry, Handshake, ZeroRtt, ShortHeader, Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuicInitialPacket {
    pub version: u32,
    pub dcid: Vec<u8>,
    pub scid: Vec<u8>,
    pub token: Vec<u8>,
    pub packet_number: u32,
    pub payload: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedQuicPacket {
    pub kind: QuicPacketKind,
    pub version: u32,
    pub dcid: Vec<u8>,
    pub scid: Vec<u8>,
    pub supported_versions: Vec<u32>,
    pub retry_token: Vec<u8>,
    pub payload_len: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuicHandshakeReport {
    pub quic_reachable: bool,
    pub supported_versions: Vec<String>,
    pub rtt_ms: Option<u64>,
    pub retry_received: bool,
    pub alt_svc_h3: Option<String>,
    pub wire_bytes_sent: usize,
    pub wire_bytes_received: usize,
    #[serde(default)]
    pub error: Option<String>,
}

pub fn write_quic_varint(out: &mut Vec<u8>, val: u64) {
    if val < 64 {
        out.push(val as u8);
    } else if val < 16_384 {
        out.extend_from_slice(&[0x40 | ((val >> 8) as u8), (val & 0xff) as u8]);
    } else if val < 1_073_741_824 {
        out.extend_from_slice(&((val as u32) | 0x8000_0000).to_be_bytes());
    } else {
        out.extend_from_slice(&(val | 0xc000_0000_0000_0000).to_be_bytes());
    }
}

pub fn read_quic_varint(data: &[u8], pos: &mut usize) -> Option<u64> {
    let first = *data.get(*pos)?;
    match first >> 6 {
        0 => { *pos += 1; Some(u64::from(first & 0x3f)) }
        1 => { let b = data.get(*pos..*pos + 2)?; *pos += 2; Some(u64::from(u16::from_be_bytes([b[0] & 0x3f, b[1]]))) }
        2 => { let b = data.get(*pos..*pos + 4)?; *pos += 4; Some(u64::from(u32::from_be_bytes([b[0] & 0x3f, b[1], b[2], b[3]]))) }
        _ => { let b = data.get(*pos..*pos + 8)?; *pos += 8; Some(u64::from_be_bytes([b[0] & 0x3f, b[1], b[2], b[3], b[4], b[5], b[6], b[7]])) }
    }
}

pub fn format_quic_version(version: u32) -> String {
    match version {
        QUIC_VERSION_1 => "v1 (0x00000001)".into(),
        QUIC_VERSION_2 => "v2 (0x6b3343cf)".into(),
        other => format!("0x{other:08x}"),
    }
}

fn encode_packet_number(pn: u32) -> Vec<u8> {
    if pn <= 0xff { vec![pn as u8] }
    else if pn <= 0xffff { (pn as u16).to_be_bytes().to_vec() }
    else if pn <= 0x00ff_ffff { let b = pn.to_be_bytes(); vec![b[1], b[2], b[3]] }
    else { pn.to_be_bytes().to_vec() }
}

fn long_header_kind(version: u32, first_byte: u8) -> QuicPacketKind {
    if version == 0 { return QuicPacketKind::VersionNegotiation; }
    match (version, (first_byte & 0x30) >> 4) {
        (QUIC_VERSION_1, 0) | (QUIC_VERSION_2, 1) => QuicPacketKind::Initial,
        (QUIC_VERSION_1, 1) | (QUIC_VERSION_2, 2) => QuicPacketKind::ZeroRtt,
        (QUIC_VERSION_1, 2) | (QUIC_VERSION_2, 3) => QuicPacketKind::Handshake,
        (QUIC_VERSION_1, 3) | (QUIC_VERSION_2, 0) => QuicPacketKind::Retry,
        _ => QuicPacketKind::Unknown,
    }
}

impl QuicInitialPacket {
    pub fn new(version: u32, dcid: Vec<u8>, scid: Vec<u8>, payload: Vec<u8>) -> Self {
        Self { version, dcid, scid, token: Vec::new(), packet_number: 0, payload }
    }

    pub fn with_token(mut self, token: Vec<u8>) -> Self { self.token = token; self }
    pub fn with_packet_number(mut self, packet_number: u32) -> Self { self.packet_number = packet_number; self }

    /// Encodes an RFC 9000 Long Header Initial packet, optionally zero-padding to 1200 bytes.
    pub fn encode(&self, pad_to_min: bool) -> Result<Vec<u8>, ApiForgeError> {
        if self.version == 0 {
            return Err(ApiForgeError::InvalidInput("Initial packet version cannot be 0".into()));
        }
        if self.dcid.len() > QUIC_MAX_CID_LEN || self.scid.len() > QUIC_MAX_CID_LEN {
            return Err(ApiForgeError::InvalidInput("QUIC connection ID exceeds 20 bytes".into()));
        }
        let pn_bytes = encode_packet_number(self.packet_number);
        let type_bits = if self.version == QUIC_VERSION_2 { 0x10 } else { 0x00 };
        let first_byte = 0xc0 | type_bits | (((pn_bytes.len() - 1) as u8) & 0x03);

        let mut prefix = Vec::with_capacity(64 + self.token.len());
        prefix.push(first_byte);
        prefix.extend_from_slice(&self.version.to_be_bytes());
        prefix.push(self.dcid.len() as u8);
        prefix.extend_from_slice(&self.dcid);
        prefix.push(self.scid.len() as u8);
        prefix.extend_from_slice(&self.scid);
        write_quic_varint(&mut prefix, self.token.len() as u64);
        prefix.extend_from_slice(&self.token);

        let mut body = Vec::with_capacity(pn_bytes.len() + self.payload.len());
        body.extend_from_slice(&pn_bytes);
        body.extend_from_slice(&self.payload);

        let mut length_bytes = Vec::new();
        write_quic_varint(&mut length_bytes, body.len() as u64);
        if pad_to_min && prefix.len() + length_bytes.len() + body.len() < QUIC_MIN_INITIAL_BYTES {
            let needed = QUIC_MIN_INITIAL_BYTES.saturating_sub(prefix.len() + 2);
            if body.len() < needed { body.resize(needed, 0x00); }
            length_bytes.clear();
            write_quic_varint(&mut length_bytes, body.len() as u64);
            let total = prefix.len() + length_bytes.len() + body.len();
            if total < QUIC_MIN_INITIAL_BYTES {
                body.resize(body.len() + (QUIC_MIN_INITIAL_BYTES - total), 0x00);
                length_bytes.clear();
                write_quic_varint(&mut length_bytes, body.len() as u64);
            }
        }

        let mut out = Vec::with_capacity(prefix.len() + length_bytes.len() + body.len());
        out.extend_from_slice(&prefix);
        out.extend_from_slice(&length_bytes);
        out.extend_from_slice(&body);
        Ok(out)
    }

    /// Parses an unprotected RFC 9000 Long Header Initial packet from wire bytes.
    pub fn parse(buf: &[u8]) -> Result<Self, ApiForgeError> {
        if buf.len() < 7 || (buf[0] & 0x80) == 0 {
            return Err(ApiForgeError::Stream("not a QUIC long-header packet".into()));
        }
        let version = u32::from_be_bytes([buf[1], buf[2], buf[3], buf[4]]);
        if long_header_kind(version, buf[0]) != QuicPacketKind::Initial {
            return Err(ApiForgeError::Stream("packet is not a QUIC Initial".into()));
        }
        let mut pos = 5usize;
        let dcid_len = usize::from(*buf.get(pos).ok_or_else(|| ApiForgeError::Stream("missing DCID length".into()))?);
        pos += 1;
        let dcid = buf.get(pos..pos + dcid_len).ok_or_else(|| ApiForgeError::Stream("truncated DCID".into()))?.to_vec();
        pos += dcid_len;
        let scid_len = usize::from(*buf.get(pos).ok_or_else(|| ApiForgeError::Stream("missing SCID length".into()))?);
        pos += 1;
        let scid = buf.get(pos..pos + scid_len).ok_or_else(|| ApiForgeError::Stream("truncated SCID".into()))?.to_vec();
        pos += scid_len;

        let tok_len = read_quic_varint(buf, &mut pos).and_then(|v| usize::try_from(v).ok())
            .ok_or_else(|| ApiForgeError::Stream("invalid Initial token length".into()))?;
        let token = buf.get(pos..pos + tok_len).ok_or_else(|| ApiForgeError::Stream("truncated Initial token".into()))?.to_vec();
        pos += tok_len;

        let rem_len = read_quic_varint(buf, &mut pos).and_then(|v| usize::try_from(v).ok())
            .ok_or_else(|| ApiForgeError::Stream("invalid Initial payload length".into()))?;
        let end = pos.checked_add(rem_len).filter(|&e| e <= buf.len())
            .ok_or_else(|| ApiForgeError::Stream("truncated Initial payload".into()))?;
        let pn_len = usize::from(buf[0] & 0x03) + 1;
        if pos + pn_len > end {
            return Err(ApiForgeError::Stream("truncated Initial packet number".into()));
        }
        let mut packet_number = 0u32;
        for &b in &buf[pos..pos + pn_len] {
            packet_number = (packet_number << 8) | u32::from(b);
        }
        Ok(Self { version, dcid, scid, token, packet_number, payload: buf[pos + pn_len..end].to_vec() })
    }
}

/// Parses any QUIC datagram header (Initial, Version Negotiation, Retry, Handshake, 0-RTT, or Short Header).
pub fn parse_quic_packet(buf: &[u8]) -> Result<ParsedQuicPacket, ApiForgeError> {
    if buf.is_empty() { return Err(ApiForgeError::Stream("empty QUIC datagram".into())); }
    if (buf[0] & 0x80) == 0 {
        return Ok(ParsedQuicPacket {
            kind: QuicPacketKind::ShortHeader, version: 0, dcid: Vec::new(), scid: Vec::new(),
            supported_versions: Vec::new(), retry_token: Vec::new(), payload_len: buf.len().saturating_sub(1),
        });
    }
    if buf.len() < 7 { return Err(ApiForgeError::Stream("QUIC long header shorter than 7 bytes".into())); }
    let version = u32::from_be_bytes([buf[1], buf[2], buf[3], buf[4]]);
    let dcid_len = usize::from(buf[5]);
    let scid_len_pos = 6usize.checked_add(dcid_len).filter(|&p| p < buf.len())
        .ok_or_else(|| ApiForgeError::Stream("truncated QUIC DCID".into()))?;
    let after_cids = scid_len_pos + 1 + usize::from(buf[scid_len_pos]);
    if after_cids > buf.len() { return Err(ApiForgeError::Stream("truncated QUIC SCID".into())); }
    let (dcid, scid) = (buf[6..scid_len_pos].to_vec(), buf[scid_len_pos + 1..after_cids].to_vec());
    let kind = long_header_kind(version, buf[0]);

    let (mut supported_versions, mut retry_token) = (Vec::new(), Vec::new());
    match kind {
        QuicPacketKind::VersionNegotiation => {
            #[allow(clippy::chunks_exact_to_as_chunks)]
            for chunk in buf[after_cids..].chunks_exact(4) {
                let v = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                if v != 0 { supported_versions.push(v); }
            }
        }
        QuicPacketKind::Retry => {
            supported_versions.push(version);
            if buf.len() > after_cids + RETRY_INTEGRITY_TAG_LEN {
                retry_token = buf[after_cids..buf.len() - RETRY_INTEGRITY_TAG_LEN].to_vec();
            }
        }
        _ if version != 0 => supported_versions.push(version),
        _ => {}
    }
    Ok(ParsedQuicPacket {
        kind, version, dcid, scid, supported_versions, retry_token,
        payload_len: buf.len().saturating_sub(after_cids),
    })
}

async fn fetch_alt_svc_h3(host: &str, port: u16, timeout: Duration) -> Option<String> {
    if port != 443 { return None; }
    let client = shared_client_with_tls(false, true).ok()?;
    let resp = client.head(format!("https://{host}/")).timeout(timeout.min(Duration::from_millis(1_500))).send().await.ok()?;
    let joined: Vec<&str> = resp.headers().get_all("alt-svc").iter().filter_map(|v| v.to_str().ok()).collect();
    if joined.is_empty() { return None; }
    let merged = joined.join(", ");
    merged.to_ascii_lowercase().contains("h3").then_some(merged)
}

/// Probes a UDP endpoint with an RFC 9000 v1 QUIC Initial packet and reports handshake/version telemetry.
pub async fn probe_quic_handshake(host: &str, port: u16, timeout_ms: u64) -> QuicHandshakeReport {
    let trimmed = host.trim();
    let empty_report = |err: String, sent: usize| QuicHandshakeReport {
        quic_reachable: false, supported_versions: Vec::new(), rtt_ms: None, retry_received: false,
        alt_svc_h3: None, wire_bytes_sent: sent, wire_bytes_received: 0, error: Some(err),
    };
    if trimmed.is_empty() || port == 0 {
        return empty_report("host and non-zero port are required".into(), 0);
    }
    let timeout = Duration::from_millis(timeout_ms.clamp(200, 30_000));
    let addrs: Vec<SocketAddr> = match tokio::time::timeout(timeout, lookup_host((trimmed, port))).await {
        Ok(Ok(it)) => it.collect(),
        Ok(Err(e)) => return empty_report(format!("DNS resolution failed: {e}"), 0),
        Err(_) => return empty_report("DNS resolution timed out".into(), 0),
    };
    let Some(&target) = addrs.iter().find(|a| a.is_ipv4()).or_else(|| addrs.first()) else {
        return empty_report("no socket address resolved".into(), 0);
    };
    let sock = match UdpSocket::bind(if target.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).await {
        Ok(s) => s,
        Err(e) => return empty_report(format!("UDP bind failed: {e}"), 0),
    };
    if let Err(e) = sock.connect(target).await {
        return empty_report(format!("UDP connect failed: {e}"), 0);
    }
    let dcid = uuid::Uuid::new_v4().as_bytes()[..8].to_vec();
    let scid = uuid::Uuid::new_v4().as_bytes()[..8].to_vec();
    let wire = match QuicInitialPacket::new(QUIC_VERSION_1, dcid, scid, vec![0x01; 16]).encode(true) {
        Ok(bytes) => bytes,
        Err(e) => return empty_report(format!("QUIC Initial encode failed: {e}"), 0),
    };
    let sent = wire.len();
    let started = Instant::now();
    if let Err(e) = sock.send(&wire).await {
        return empty_report(format!("UDP send failed: {e}"), 0);
    }

    let mut recv_buf = [0u8; 2048];
    let recv_res = tokio::time::timeout(timeout, sock.recv(&mut recv_buf)).await;
    let alt_svc_h3 = fetch_alt_svc_h3(trimmed, port, timeout).await;
    match recv_res {
        Ok(Ok(n)) if n > 0 => {
            let rtt_ms = started.elapsed().as_millis() as u64;
            let parsed = parse_quic_packet(&recv_buf[..n]).ok();
            let retry_received = parsed.as_ref().is_some_and(|p| p.kind == QuicPacketKind::Retry);
            let supported_versions = parsed
                .map(|p| p.supported_versions.into_iter().map(format_quic_version).collect())
                .unwrap_or_default();
            QuicHandshakeReport {
                quic_reachable: true, supported_versions, rtt_ms: Some(rtt_ms), retry_received,
                alt_svc_h3, wire_bytes_sent: sent, wire_bytes_received: n, error: None,
            }
        }
        Ok(Ok(_)) => QuicHandshakeReport { alt_svc_h3, ..empty_report("empty UDP reply".into(), sent) },
        Ok(Err(e)) => QuicHandshakeReport { alt_svc_h3, ..empty_report(format!("UDP recv failed: {e}"), sent) },
        Err(_) => QuicHandshakeReport { alt_svc_h3, ..empty_report("QUIC handshake probe timed out".into(), sent) },
    }
}

#[cfg(test)]
#[path = "http3_quic_wire_tests.rs"]
mod tests;
