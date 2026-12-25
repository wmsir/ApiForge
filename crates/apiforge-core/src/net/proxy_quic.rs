use std::fmt::Write as _;
use std::net::SocketAddr;
use std::time::{Duration, Instant};
use ring::aead::quic::{self, HeaderProtectionKey};
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_128_GCM};
use ring::hkdf::{self, Prk, Salt, HKDF_SHA256};
use serde::{Deserialize, Serialize};
use tokio::net::{lookup_host, UdpSocket};
use crate::error::ApiForgeError;
use crate::net::http_client::shared_client_with_tls;

const QUIC_V1: u32 = 0x0000_0001;
const QUIC_V2: u32 = 0x6b33_43cf;
const QUIC_V1_SALT: [u8; 20] = [0x38, 0x76, 0x2c, 0xf7, 0xf5, 0x59, 0x34, 0xb3, 0x4d, 0x17, 0x9a, 0xe6, 0xa4, 0xc8, 0x0c, 0xad, 0xcc, 0xbb, 0x7f, 0x0a];
const QUIC_V2_SALT: [u8; 20] = [0x0d, 0xed, 0xe3, 0xde, 0xf7, 0x00, 0xa6, 0xdb, 0x81, 0x93, 0x81, 0xbe, 0x6e, 0x26, 0x9d, 0xcb, 0xf9, 0xbd, 0x2e, 0xd9];
const MIN_QUIC_INITIAL_LEN: usize = 1200;
const MAX_CRYPTO_ASSEMBLE: usize = 16 * 1024;

fn default_timeout_ms() -> u64 { 5_000 }
fn default_true() -> bool { true }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuicInitialInfo {
    pub version: String, pub dcid_hex: String, pub scid_hex: String,
    pub sni: Option<String>, pub alpn: Vec<String>, pub packet_type: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Http3ProbeRequest {
    pub url: String,
    #[serde(default = "default_timeout_ms")] pub timeout_ms: u64,
    #[serde(default = "default_true")] pub verify_tls: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Http3ProbeResponse {
    pub ok: bool, pub host: String, pub port: u16, pub alt_svc: Option<String>,
    pub supports_h3: bool, pub quic_reachable: bool, pub quic_version: String,
    pub quic_rtt_ms: Option<u64>, pub summary: String, #[serde(default)] pub error: Option<String>,
}
struct HkdfLen(usize);
impl hkdf::KeyType for HkdfLen { fn len(&self) -> usize { self.0 } }
struct InitialKeys { key: [u8; 16], iv: [u8; 12], hp: [u8; 16] }

fn read_quic_varint(data: &[u8], pos: usize) -> Option<(u64, usize)> {
    let first = *data.get(pos)?;
    match first >> 6 {
        0 => Some((u64::from(first & 0x3f), pos + 1)),
        1 => { let b = data.get(pos..pos + 2)?; Some((u64::from(u16::from_be_bytes([b[0] & 0x3f, b[1]])), pos + 2)) }
        2 => { let b = data.get(pos..pos + 4)?; Some((u64::from(u32::from_be_bytes([b[0] & 0x3f, b[1], b[2], b[3]])), pos + 4)) }
        _ => { let b = data.get(pos..pos + 8)?; Some((u64::from_be_bytes([b[0] & 0x3f, b[1], b[2], b[3], b[4], b[5], b[6], b[7]]), pos + 8)) }
    }
}

fn push_quic_varint(out: &mut Vec<u8>, val: usize) {
    if val < 64 { out.push(val as u8); }
    else if val < 16_384 { out.extend_from_slice(&[0x40 | ((val >> 8) as u8), (val & 0xff) as u8]); }
    else { out.extend_from_slice(&((val as u32) | 0x8000_0000).to_be_bytes()); }
}
fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes { let _ = write!(&mut s, "{b:02x}"); }
    s
}
fn hkdf_expand_label(prk: &Prk, label: &[u8], out: &mut [u8]) -> Option<()> {
    let (len_be, full_len) = (u16::try_from(out.len()).ok()?.to_be_bytes(), u8::try_from(6usize.checked_add(label.len())?).ok()?);
    prk.expand(&[&len_be, &[full_len], b"tls13 ", label, &[0u8]], HkdfLen(out.len())).ok()?.fill(out).ok()
}

fn derive_client_initial_keys(version: u32, dcid: &[u8]) -> Option<InitialKeys> {
    let (salt, kl, il, hl): (&[u8], &[u8], &[u8], &[u8]) = match version {
        QUIC_V1 => (&QUIC_V1_SALT, b"quic key", b"quic iv", b"quic hp"),
        QUIC_V2 => (&QUIC_V2_SALT, b"quicv2 key", b"quicv2 iv", b"quicv2 hp"),
        _ => return None,
    };
    let mut secret = [0u8; 32];
    hkdf_expand_label(&Salt::new(HKDF_SHA256, salt).extract(dcid), b"client in", &mut secret)?;
    let prk = Prk::new_less_safe(HKDF_SHA256, &secret);
    let (mut key, mut iv, mut hp) = ([0u8; 16], [0u8; 12], [0u8; 16]);
    hkdf_expand_label(&prk, kl, &mut key)?; hkdf_expand_label(&prk, il, &mut iv)?; hkdf_expand_label(&prk, hl, &mut hp)?;
    Some(InitialKeys { key, iv, hp })
}

fn packet_type_name(version: u32, first_byte: u8) -> &'static str {
    match (version, (first_byte & 0x30) >> 4) {
        (QUIC_V1, 0) | (QUIC_V2, 1) => "Initial", (QUIC_V1, 1) | (QUIC_V2, 2) => "0-RTT",
        (QUIC_V1, 2) | (QUIC_V2, 3) => "Handshake", (QUIC_V1, 3) | (QUIC_V2, 0) => "Retry", _ => "Unknown",
    }
}
fn decrypt_initial_crypto_stream(pkt: &[u8], version: u32, dcid: &[u8], after_cids: usize) -> Option<Vec<u8>> {
    let (tok_len, pos) = read_quic_varint(pkt, after_cids)?;
    let after_tok = pos.checked_add(usize::try_from(tok_len).ok()?)?;
    if after_tok > pkt.len() { return None; }
    let (payload_len, pn_offset) = read_quic_varint(pkt, after_tok)?;
    let pkt_end = pn_offset.checked_add(usize::try_from(payload_len).ok()?)?;
    if pkt_end > pkt.len() { return None; }
    let keys = derive_client_initial_keys(version, dcid)?;
    let (sample_start, sample_end) = (pn_offset.checked_add(4)?, pn_offset.checked_add(20)?);
    if sample_end > pkt_end { return None; }
    let mask = HeaderProtectionKey::new(&quic::AES_128, &keys.hp).ok()?.new_mask(pkt.get(sample_start..sample_end)?).ok()?;
    let first_unmasked = pkt[0] ^ (mask[0] & 0x0f);
    let pn_len = usize::from(first_unmasked & 0x03) + 1;
    let cipher_start = pn_offset.checked_add(pn_len)?;
    if cipher_start.checked_add(16)? > pkt_end { return None; }
    let mut aad = pkt[..cipher_start].to_vec();
    aad[0] = first_unmasked;
    let mut pn = 0u64;
    for (slot, m) in aad[pn_offset..cipher_start].iter_mut().zip(mask[1..1 + pn_len].iter()) { *slot ^= *m; pn = (pn << 8) | u64::from(*slot); }
    let mut nonce = keys.iv;
    for (n, p) in nonce[4..12].iter_mut().zip(pn.to_be_bytes()) { *n ^= p; }
    let aead = LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &keys.key).ok()?);
    let mut payload = pkt[cipher_start..pkt_end].to_vec();
    let plain = aead.open_in_place(Nonce::assume_unique_for_key(nonce), Aad::from(&aad), &mut payload).ok()?;
    extract_crypto_frames(plain)
}

fn extract_crypto_frames(plain: &[u8]) -> Option<Vec<u8>> {
    let (mut chunks, mut pos) = (Vec::new(), 0usize);
    while pos < plain.len() {
        match plain[pos] {
            0x00 | 0x01 => pos += 1,
            0x06 => {
                let (off_u64, p1) = read_quic_varint(plain, pos + 1)?;
                let (len_u64, p2) = read_quic_varint(plain, p1)?;
                let (off, len) = (usize::try_from(off_u64).ok()?, usize::try_from(len_u64).ok()?);
                let end = p2.checked_add(len)?;
                let slice = plain.get(p2..end)?;
                if off.saturating_add(len) <= MAX_CRYPTO_ASSEMBLE { chunks.push((off, slice)); }
                pos = end;
            }
            _ => break,
        }
    }
    if chunks.is_empty() { return None; }
    chunks.sort_by_key(|(off, _)| *off);
    let mut out = Vec::new();
    for (off, data) in chunks {
        if off > out.len() { break; }
        let skip = out.len() - off;
        if skip < data.len() { out.extend_from_slice(&data[skip..]); }
    }
    (!out.is_empty()).then_some(out)
}
fn parse_client_hello_sni_alpn(hs: &[u8]) -> (Option<String>, Vec<String>) {
    let (mut sni, mut alpn) = (None, Vec::new());
    if hs.len() < 4 || hs[0] != 0x01 { return (sni, alpn); }
    let hs_len = (usize::from(hs[1]) << 16) | (usize::from(hs[2]) << 8) | usize::from(hs[3]);
    let body = &hs[4..hs.len().min(4usize.saturating_add(hs_len))];
    let Some(&sid_len) = body.get(34) else { return (sni, alpn); };
    let p_cs = 35 + usize::from(sid_len);
    let Some(cs_b) = body.get(p_cs..p_cs + 2) else { return (sni, alpn); };
    let p_cmp = p_cs + 2 + usize::from(u16::from_be_bytes([cs_b[0], cs_b[1]]));
    let Some(&cmp_len) = body.get(p_cmp) else { return (sni, alpn); };
    let p_ext = p_cmp + 1 + usize::from(cmp_len);
    let Some(ext_b) = body.get(p_ext..p_ext + 2) else { return (sni, alpn); };
    let (mut pos, ext_end) = (p_ext + 2, (p_ext + 2).saturating_add(usize::from(u16::from_be_bytes([ext_b[0], ext_b[1]]))).min(body.len()));
    while pos + 4 <= ext_end {
        let (et, el) = (u16::from_be_bytes([body[pos], body[pos + 1]]), usize::from(u16::from_be_bytes([body[pos + 2], body[pos + 3]])));
        pos += 4;
        if pos.saturating_add(el) > ext_end { break; }
        let ext = &body[pos..pos + el];
        if et == 0x0000 && ext.len() >= 2 {
            let (end, mut p) = ((2 + usize::from(u16::from_be_bytes([ext[0], ext[1]]))).min(ext.len()), 2);
            while p + 3 <= end {
                let (nt, nl) = (ext[p], usize::from(u16::from_be_bytes([ext[p + 1], ext[p + 2]]))); p += 3;
                if p + nl > end { break; }
                if let Some(c) = (nt == 0x00).then(|| std::str::from_utf8(&ext[p..p + nl]).ok()).flatten().map(str::trim).filter(|v| !v.is_empty()) { sni = Some(c.into()); break; }
                p += nl;
            }
        } else if et == 0x0010 && ext.len() >= 2 {
            let (end, mut p) = ((2 + usize::from(u16::from_be_bytes([ext[0], ext[1]]))).min(ext.len()), 2);
            while p < end {
                let pl = usize::from(ext[p]); p += 1;
                if pl == 0 || p + pl > end { break; }
                if let Ok(proto) = std::str::from_utf8(&ext[p..p + pl]) { alpn.push(proto.into()); }
                p += pl;
            }
        }
        pos += el;
    }
    (sni, alpn)
}

/// Inspects an RFC 9000/9001 QUIC v1/v2 Initial packet and decrypts CRYPTO ClientHello SNI & ALPN.
pub fn inspect_quic_initial(pkt: &[u8]) -> Option<QuicInitialInfo> {
    if pkt.len() < 7 || (pkt[0] & 0x80) == 0 { return None; }
    let version = u32::from_be_bytes([pkt[1], pkt[2], pkt[3], pkt[4]]);
    let version_str = match version { QUIC_V1 => "QUIC v1", QUIC_V2 => "QUIC v2", _ => return None };
    let scid_len_pos = 6usize.checked_add(usize::from(pkt[5]))?;
    let after_cids = scid_len_pos.checked_add(1)?.checked_add(usize::from(*pkt.get(scid_len_pos)?))?;
    let (dcid, scid) = (pkt.get(6..scid_len_pos)?, pkt.get(scid_len_pos + 1..after_cids)?);
    let packet_type = packet_type_name(version, pkt[0]);
    let (sni, alpn) = if packet_type == "Initial" {
        decrypt_initial_crypto_stream(pkt, version, dcid, after_cids).map(|c| parse_client_hello_sni_alpn(&c)).unwrap_or((None, Vec::new()))
    } else { (None, Vec::new()) };
    Some(QuicInitialInfo { version: version_str.into(), dcid_hex: hex_encode(dcid), scid_hex: hex_encode(scid), sni, alpn, packet_type: packet_type.into() })
}

fn build_minimal_client_hello(host: &str, alpn_protos: &[&str]) -> Vec<u8> {
    let mut exts = Vec::new();
    if !host.is_empty() && host.parse::<std::net::IpAddr>().is_err() && host.len() <= 253 {
        let (hb, el) = (host.as_bytes(), (host.len() + 3) as u16);
        exts.extend_from_slice(&[0, 0]); exts.extend_from_slice(&(el + 2).to_be_bytes());
        exts.extend_from_slice(&el.to_be_bytes()); exts.push(0); exts.extend_from_slice(&(hb.len() as u16).to_be_bytes()); exts.extend_from_slice(hb);
    }
    let mut alpn_list = Vec::new();
    for p in alpn_protos { if !p.is_empty() && p.len() <= 255 { alpn_list.push(p.len() as u8); alpn_list.extend_from_slice(p.as_bytes()); } }
    if !alpn_list.is_empty() {
        exts.extend_from_slice(&0x0010u16.to_be_bytes()); exts.extend_from_slice(&((alpn_list.len() + 2) as u16).to_be_bytes());
        exts.extend_from_slice(&(alpn_list.len() as u16).to_be_bytes()); exts.extend_from_slice(&alpn_list);
    }
    exts.extend_from_slice(&[0x00, 0x2b, 0x00, 0x03, 0x02, 0x03, 0x04]);
    let mut body = Vec::with_capacity(48 + exts.len());
    body.extend_from_slice(&[0x03, 0x03]); body.extend_from_slice(uuid::Uuid::new_v4().as_bytes()); body.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
    body.extend_from_slice(&[0x00, 0x00, 0x02, 0x13, 0x01, 0x01, 0x00]); body.extend_from_slice(&(exts.len() as u16).to_be_bytes()); body.extend_from_slice(&exts);
    let len = body.len();
    let mut hs = vec![0x01, ((len >> 16) & 0xff) as u8, ((len >> 8) & 0xff) as u8, (len & 0xff) as u8];
    hs.extend_from_slice(&body); hs
}

fn build_quic_initial_packet(version: u32, dcid: &[u8], scid: &[u8], host: &str, alpn: &[&str]) -> Option<Vec<u8>> {
    let (keys, ch) = (derive_client_initial_keys(version, dcid)?, build_minimal_client_hello(host, alpn));
    let mut plain = Vec::with_capacity(MIN_QUIC_INITIAL_LEN);
    plain.extend_from_slice(&[0x06, 0x00]); push_quic_varint(&mut plain, ch.len()); plain.extend_from_slice(&ch);
    let hdr_prefix = 11 + dcid.len() + scid.len();
    plain.resize(MIN_QUIC_INITIAL_LEN.saturating_sub(hdr_prefix + 16).max(plain.len()), 0x00);
    let mut hdr = Vec::with_capacity(hdr_prefix);
    hdr.push(if version == QUIC_V2 { 0xd0 } else { 0xc0 }); hdr.extend_from_slice(&version.to_be_bytes());
    hdr.push(u8::try_from(dcid.len()).ok()?); hdr.extend_from_slice(dcid);
    hdr.push(u8::try_from(scid.len()).ok()?); hdr.extend_from_slice(scid); hdr.push(0x00);
    let payload_len = 1 + plain.len() + 16;
    hdr.extend_from_slice(&[0x40 | ((payload_len >> 8) as u8), (payload_len & 0xff) as u8]);
    let pn_offset = hdr.len(); hdr.push(0x00);
    LessSafeKey::new(UnboundKey::new(&AES_128_GCM, &keys.key).ok()?).seal_in_place_append_tag(Nonce::assume_unique_for_key(keys.iv), Aad::from(&hdr), &mut plain).ok()?;
    let mut pkt = hdr; pkt.extend_from_slice(&plain);
    let mask = HeaderProtectionKey::new(&quic::AES_128, &keys.hp).ok()?.new_mask(pkt.get(pn_offset + 4..pn_offset + 20)?).ok()?;
    pkt[0] ^= mask[0] & 0x0f; pkt[pn_offset] ^= mask[1]; Some(pkt)
}

fn alt_svc_supports_h3(alt_svc: &str) -> bool {
    alt_svc.split(',').any(|e| { let t = e.trim().to_ascii_lowercase(); t.starts_with("h3=") || t.starts_with("h3-") })
}
fn describe_udp_quic_reply(buf: &[u8]) -> String {
    if buf.len() < 5 || (buf[0] & 0x80) == 0 { return "QUIC (Short Header)".into(); }
    match u32::from_be_bytes([buf[1], buf[2], buf[3], buf[4]]) {
        0 => "Version Negotiation".into(), QUIC_V1 => format!("QUIC v1 ({})", packet_type_name(QUIC_V1, buf[0])),
        QUIC_V2 => format!("QUIC v2 ({})", packet_type_name(QUIC_V2, buf[0])), v => format!("QUIC 0x{v:08x}"),
    }
}
async fn probe_udp_quic(host: &str, port: u16, timeout: Duration) -> (bool, String, Option<u64>, Option<String>) {
    let fail = |msg: String| (false, "none".to_string(), None, Some(msg));
    let addrs: Vec<SocketAddr> = match tokio::time::timeout(timeout, lookup_host((host, port))).await {
        Ok(Ok(it)) => it.collect(), Ok(Err(e)) => return fail(format!("DNS error: {e}")), Err(_) => return fail("DNS timeout".into()),
    };
    let Some(&target) = addrs.iter().find(|a| a.is_ipv4()).or_else(|| addrs.first()) else { return fail("No address resolved".into()); };
    let Ok(sock) = UdpSocket::bind(if target.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }).await else { return fail("UDP bind failed".into()); };
    if let Err(e) = sock.connect(target).await { return fail(format!("UDP connect failed: {e}")); }
    let Some(probe) = build_quic_initial_packet(QUIC_V1, &uuid::Uuid::new_v4().as_bytes()[..8], &[], host, &["h3"]) else { return fail("Probe build failed".into()); };
    let started = Instant::now();
    if let Err(e) = sock.send(&probe).await { return fail(format!("UDP send failed: {e}")); }
    let mut buf = [0u8; 2048];
    match tokio::time::timeout(timeout, sock.recv(&mut buf)).await {
        Ok(Ok(n)) if n > 0 => (true, describe_udp_quic_reply(&buf[..n]), Some(started.elapsed().as_millis() as u64), None),
        Ok(Ok(_)) => fail("Empty UDP reply".into()), Ok(Err(e)) => fail(format!("UDP recv error: {e}")), Err(_) => fail("UDP QUIC timeout".into()),
    }
}
/// Probes an HTTPS endpoint for HTTP/3 (`Alt-Svc`) advertisement and direct UDP QUIC reachability.
pub async fn probe_http3_endpoint(req: Http3ProbeRequest) -> Result<Http3ProbeResponse, ApiForgeError> {
    let parsed = url::Url::parse(req.url.trim()).map_err(|e| ApiForgeError::InvalidUrl(format!("{}: {e}", req.url)))?;
    let host = parsed.host_str().ok_or_else(|| ApiForgeError::InvalidUrl("missing host".into()))?.to_string();
    let (port, timeout) = (parsed.port_or_known_default().unwrap_or(443), Duration::from_millis(req.timeout_ms.clamp(500, 30_000)));
    let (alt_svc, http_err) = match shared_client_with_tls(false, req.verify_tls)?.head(parsed.as_str()).timeout(timeout).send().await {
        Ok(res) => { let vals: Vec<&str> = res.headers().get_all("alt-svc").iter().filter_map(|v| v.to_str().ok()).collect(); ((!vals.is_empty()).then(|| vals.join(", ")), None) }
        Err(e) => (None, Some(format!("HTTPS HEAD failed: {e}"))),
    };
    let supports_h3 = alt_svc.as_deref().is_some_and(alt_svc_supports_h3);
    let (quic_reachable, quic_version, quic_rtt_ms, udp_err) = probe_udp_quic(&host, port, timeout).await;
    let ok = supports_h3 || quic_reachable;
    let summary = match (supports_h3, quic_reachable) {
        (true, true) => format!("HTTP/3 active on {host}:{port} ({quic_version}, {} ms)", quic_rtt_ms.unwrap_or(0)),
        (true, false) => format!("Alt-Svc advertises HTTP/3 on {host}:{port}, UDP QUIC got no reply"),
        (false, true) => format!("UDP QUIC reachable on {host}:{port} ({quic_version}, {} ms), no Alt-Svc h3", quic_rtt_ms.unwrap_or(0)),
        (false, false) => format!("No HTTP/3 Alt-Svc or UDP QUIC response from {host}:{port}"),
    };
    Ok(Http3ProbeResponse { ok, host, port, alt_svc, supports_h3, quic_reachable, quic_version, quic_rtt_ms, summary, error: if ok { None } else { http_err.or(udp_err) } })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_varints_client_hello_and_encrypted_quic_v1_v2() {
        assert_eq!((read_quic_varint(&[0x25], 0), read_quic_varint(&[0x7b, 0xbd], 0)), (Some((37, 1)), Some((15_293, 2))));
        assert_eq!((read_quic_varint(&[0x9d, 0x7f, 0x3e, 0x7d], 0), read_quic_varint(&[0x7b], 0)), (Some((494_878_333, 4)), None));
        assert_eq!(read_quic_varint(&[0xc2, 0x19, 0x7c, 0x5e, 0xff, 0x14, 0xe8, 0x8c], 0), Some((151_288_809_941_952_652, 8)));
        let (sni, alpn) = parse_client_hello_sni_alpn(&build_minimal_client_hello("api.example.com", &["h3", "h3-29"]));
        assert_eq!((sni.as_deref(), alpn.as_slice()), (Some("api.example.com"), &["h3".to_string(), "h3-29".to_string()][..]));
        let (dcid, scid) = ([0x83, 0x94, 0xc8, 0xf0, 0x3e, 0x51, 0x57, 0x08], [0xaa, 0xbb, 0xcc, 0xdd]);
        let pkt_v1 = build_quic_initial_packet(QUIC_V1, &dcid, &scid, "quic.fwpt.cn", &["h3"]).unwrap();
        assert_eq!(pkt_v1.len(), MIN_QUIC_INITIAL_LEN);
        let info = inspect_quic_initial(&pkt_v1).unwrap();
        assert_eq!((info.version.as_str(), info.packet_type.as_str(), info.dcid_hex.as_str(), info.scid_hex.as_str()), ("QUIC v1", "Initial", "8394c8f03e515708", "aabbccdd"));
        assert_eq!((info.sni.as_deref(), info.alpn.as_slice()), (Some("quic.fwpt.cn"), &["h3".to_string()][..]));
        let info_v2 = inspect_quic_initial(&build_quic_initial_packet(QUIC_V2, &dcid, &[], "v2.example.org", &["h3"]).unwrap()).unwrap();
        assert_eq!((info_v2.version.as_str(), info_v2.sni.as_deref()), ("QUIC v2", Some("v2.example.org")));
        let mut bad = pkt_v1; let last = bad.len() - 1; bad[last] ^= 0xff;
        assert_eq!(inspect_quic_initial(&bad).unwrap().sni, None);
        assert!(inspect_quic_initial(&[0x40, 0, 0, 0, 1, 0, 0]).is_none());
        assert!(alt_svc_supports_h3("h3=\":443\"; ma=2592000") && !alt_svc_supports_h3("h2=\":443\""));
    }
}
