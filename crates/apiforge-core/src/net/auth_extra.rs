use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::ApiForgeError;
use crate::net::aws_sigv4::{hex_lower, hmac_sha256, sha256};

const MD5_K: [u32; 64] = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];
const MD5_S: [u32; 64] = [
    7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22, 5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
    4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23, 6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21,
];

fn md_pad_le(data: &[u8]) -> Vec<u8> {
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity((data.len() + 9).div_ceil(64) * 64);
    msg.extend_from_slice(data); msg.push(0x80);
    while msg.len() % 64 != 56 { msg.push(0); }
    msg.extend_from_slice(&bit_len.to_le_bytes());
    msg
}

fn read_u32_block(msg: &[u8], base: usize) -> [u32; 16] {
    let mut m = [0u32; 16];
    for (i, slot) in m.iter_mut().enumerate() {
        let o = base + i * 4;
        *slot = u32::from_le_bytes([msg[o], msg[o + 1], msg[o + 2], msg[o + 3]]);
    }
    m
}

/// RFC 1321 MD5 message digest.
pub fn md5(data: &[u8]) -> [u8; 16] {
    let msg = md_pad_le(data);
    let mut s = [0x67452301u32, 0xefcdab89, 0x98badcfe, 0x10325476];
    for base in (0..msg.len()).step_by(64) {
        let m = read_u32_block(&msg, base);
        let [mut a, mut b, mut c, mut d] = s;
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let t = a.wrapping_add(f).wrapping_add(MD5_K[i]).wrapping_add(m[g]);
            a = d; d = c; c = b; b = b.wrapping_add(t.rotate_left(MD5_S[i]));
        }
        for (slot, delta) in s.iter_mut().zip([a, b, c, d]) { *slot = slot.wrapping_add(delta); }
    }
    let mut out = [0u8; 16];
    for (i, w) in s.iter().enumerate() { out[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes()); }
    out
}

/// RFC 1320 MD4 message digest (used for NTLMv2 NT hash).
pub fn md4(data: &[u8]) -> [u8; 16] {
    const R2: [usize; 16] = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15];
    const R3: [usize; 16] = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
    const S: [[u32; 4]; 3] = [[3, 7, 11, 19], [3, 5, 9, 13], [3, 9, 11, 15]];
    let msg = md_pad_le(data);
    let mut s = [0x67452301u32, 0xefcdab89, 0x98badcfe, 0x10325476];
    for base in (0..msg.len()).step_by(64) {
        let m = read_u32_block(&msg, base);
        let [mut a, mut b, mut c, mut d] = s;
        for (i, &w) in m.iter().enumerate() {
            let t = a.wrapping_add((b & c) | ((!b) & d)).wrapping_add(w).rotate_left(S[0][i % 4]);
            a = d; d = c; c = b; b = t;
        }
        for (i, &k) in R2.iter().enumerate() {
            let t = a.wrapping_add((b & c) | (b & d) | (c & d)).wrapping_add(m[k]).wrapping_add(0x5a827999).rotate_left(S[1][i % 4]);
            a = d; d = c; c = b; b = t;
        }
        for (i, &k) in R3.iter().enumerate() {
            let t = a.wrapping_add(b ^ c ^ d).wrapping_add(m[k]).wrapping_add(0x6ed9eba1).rotate_left(S[2][i % 4]);
            a = d; d = c; c = b; b = t;
        }
        for (slot, delta) in s.iter_mut().zip([a, b, c, d]) { *slot = slot.wrapping_add(delta); }
    }
    let mut out = [0u8; 16];
    for (i, w) in s.iter().enumerate() { out[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes()); }
    out
}

/// RFC 2104 HMAC-MD5.
pub fn hmac_md5(key: &[u8], msg: &[u8]) -> [u8; 16] {
    let mut k = [0u8; 64];
    if key.len() > 64 { k[..16].copy_from_slice(&md5(key)); } else { k[..key.len()].copy_from_slice(key); }
    let mut inner_in = Vec::with_capacity(64 + msg.len());
    for b in k { inner_in.push(b ^ 0x36); }
    inner_in.extend_from_slice(msg);
    let inner = md5(&inner_in);
    let mut outer_in = [0u8; 80];
    for (i, b) in k.iter().enumerate() { outer_in[i] = b ^ 0x5c; }
    outer_in[64..].copy_from_slice(&inner);
    md5(&outer_in)
}

fn b64_enc(bytes: &[u8]) -> String {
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

fn b64_dec(input: &str) -> Result<Vec<u8>, ApiForgeError> {
    let (mut out, mut buf, mut bits) = (Vec::with_capacity(input.len() * 3 / 4), 0u32, 0u8);
    for b in input.bytes() {
        if b == b'=' || b.is_ascii_whitespace() { continue; }
        let v = match b { b'A'..=b'Z' => b - b'A', b'a'..=b'z' => b - b'a' + 26, b'0'..=b'9' => b - b'0' + 52, b'+' => 62, b'/' => 63, _ => return Err(ApiForgeError::InvalidInput("invalid base64 character".into())) };
        buf = (buf << 6) | u32::from(v); bits += 6;
        if bits >= 8 { bits -= 8; out.push(((buf >> bits) & 0xff) as u8); }
    }
    Ok(out)
}

fn parse_digest_challenge(header: &str) -> HashMap<String, String> {
    let rest = header.trim();
    let body = if rest.len() >= 6 && rest[..6].eq_ignore_ascii_case("digest") { rest[6..].trim() } else { rest };
    let (mut map, bytes, mut i) = (HashMap::new(), body.as_bytes(), 0usize);
    while i < bytes.len() {
        while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b',') { i += 1; }
        let ks = i;
        while i < bytes.len() && bytes[i] != b'=' && bytes[i] != b',' { i += 1; }
        let key = body[ks..i].trim().to_ascii_lowercase();
        if i >= bytes.len() || bytes[i] != b'=' { break; }
        i += 1;
        while i < bytes.len() && matches!(bytes[i], b' ' | b'\t') { i += 1; }
        let mut val = String::new();
        if i < bytes.len() && bytes[i] == b'"' {
            i += 1;
            while i < bytes.len() && bytes[i] != b'"' {
                if bytes[i] == b'\\' && i + 1 < bytes.len() { i += 1; }
                val.push(bytes[i] as char); i += 1;
            }
            if i < bytes.len() { i += 1; }
        } else {
            let vs = i;
            while i < bytes.len() && bytes[i] != b',' { i += 1; }
            val.push_str(body[vs..i].trim());
        }
        if !key.is_empty() { map.insert(key, val); }
    }
    map
}

fn esc_q(s: &str) -> String { s.replace('\\', "\\\\").replace('"', "\\\"") }

/// Builds an RFC 7616 HTTP Digest `Authorization` header (MD5, MD5-sess, SHA-256, qop=auth).
pub fn build_digest_auth_header(
    www_authenticate: &str, method: &str, uri: &str, username: &str, password: &str,
) -> Result<String, ApiForgeError> {
    let cnonce = uuid::Uuid::new_v4().simple().to_string()[..16].to_string();
    build_digest_with_cnonce(www_authenticate, method, uri, username, password, &cnonce)
}

fn build_digest_with_cnonce(
    www_authenticate: &str, method: &str, uri: &str, username: &str, password: &str, cnonce: &str,
) -> Result<String, ApiForgeError> {
    let params = parse_digest_challenge(www_authenticate);
    let realm = params.get("realm").map(String::as_str).unwrap_or("");
    let nonce = params.get("nonce").map(String::as_str).filter(|s| !s.is_empty())
        .ok_or_else(|| ApiForgeError::InvalidInput("Digest challenge missing nonce".into()))?;
    let alg = params.get("algorithm").map(String::as_str).unwrap_or("MD5");
    let alg_up = alg.to_ascii_uppercase();
    let hash_hex = |s: &str| if alg_up.starts_with("SHA-256") { hex_lower(&sha256(s.as_bytes())) } else { hex_lower(&md5(s.as_bytes())) };
    let mut ha1 = hash_hex(&format!("{username}:{realm}:{password}"));
    if alg_up.ends_with("-SESS") { ha1 = hash_hex(&format!("{ha1}:{nonce}:{cnonce}")); }
    let ha2 = hash_hex(&format!("{}:{uri}", method.trim().to_ascii_uppercase()));
    let qop_auth = params.get("qop").is_some_and(|q| q.split(',').any(|p| p.trim().eq_ignore_ascii_case("auth")));
    let nc = "00000001";
    let resp = if qop_auth { hash_hex(&format!("{ha1}:{nonce}:{nc}:{cnonce}:auth:{ha2}")) } else { hash_hex(&format!("{ha1}:{nonce}:{ha2}")) };
    let mut parts = vec![
        format!("username=\"{}\"", esc_q(username)), format!("realm=\"{}\"", esc_q(realm)),
        format!("nonce=\"{}\"", esc_q(nonce)), format!("uri=\"{}\"", esc_q(uri)),
        format!("algorithm={alg}"), format!("response=\"{resp}\""),
    ];
    if qop_auth { parts.extend(["qop=auth".into(), format!("nc={nc}"), format!("cnonce=\"{}\"", esc_q(cnonce))]); }
    if let Some(op) = params.get("opaque").filter(|s| !s.is_empty()) { parts.push(format!("opaque=\"{}\"", esc_q(op))); }
    Ok(format!("Digest {}", parts.join(", ")))
}

/// Builds a Hawk `Authorization` header (HMAC-SHA256).
pub fn build_hawk_auth_header(
    id: &str, key: &str, algorithm: &str, method: &str, url_str: &str, ext: &str,
) -> Result<String, ApiForgeError> {
    if id.trim().is_empty() || key.is_empty() { return Err(ApiForgeError::InvalidInput("Hawk id and key are required".into())); }
    if !algorithm.trim().is_empty() && !algorithm.trim().eq_ignore_ascii_case("sha256") {
        return Err(ApiForgeError::InvalidInput(format!("unsupported Hawk algorithm: {algorithm}")));
    }
    let parsed = url::Url::parse(url_str).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid Hawk URL: {e}")))?;
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let port = parsed.port_or_known_default().unwrap_or(80);
    let resource = parsed.query().map(|q| format!("{}?{q}", parsed.path())).unwrap_or_else(|| parsed.path().into());
    let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let nonce = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
    let norm = format!("hawk.1.header\n{ts}\n{nonce}\n{}\n{resource}\n{host}\n{port}\n\n{ext}\n", method.trim().to_ascii_uppercase());
    let mac = b64_enc(&hmac_sha256(key.as_bytes(), norm.as_bytes()));
    let mut hdr = format!("Hawk id=\"{}\", ts=\"{ts}\", nonce=\"{nonce}\", mac=\"{mac}\"", esc_q(id.trim()));
    if !ext.is_empty() { hdr.push_str(&format!(", ext=\"{}\"", esc_q(ext))); }
    Ok(hdr)
}

fn utf16le(s: &str) -> Vec<u8> { s.encode_utf16().flat_map(u16::to_le_bytes).collect() }

fn push_sbuf(buf: &mut Vec<u8>, len: usize, off: usize) {
    let l = (len as u16).to_le_bytes();
    buf.extend_from_slice(&l); buf.extend_from_slice(&l); buf.extend_from_slice(&(off as u32).to_le_bytes());
}

/// Builds an NTLM Type 1 (Negotiate) `Authorization` header.
pub fn build_ntlm_type1_header(domain: &str, workstation: &str) -> String {
    let (dom, ws) = (domain.trim().as_bytes(), workstation.trim().as_bytes());
    let flags: u32 = 0x0008_8207 | if dom.is_empty() { 0 } else { 0x1000 } | if ws.is_empty() { 0 } else { 0x2000 };
    let mut msg = Vec::with_capacity(32 + dom.len() + ws.len());
    msg.extend_from_slice(b"NTLMSSP\0");
    msg.extend_from_slice(&1u32.to_le_bytes());
    msg.extend_from_slice(&flags.to_le_bytes());
    push_sbuf(&mut msg, dom.len(), 32);
    push_sbuf(&mut msg, ws.len(), 32 + dom.len());
    msg.extend_from_slice(dom); msg.extend_from_slice(ws);
    format!("NTLM {}", b64_enc(&msg))
}

/// Builds an NTLMv2 Type 3 (Authenticate) `Authorization` header from a server Type 2 challenge.
pub fn build_ntlm_type3_header(
    challenge_b64: &str, username: &str, password: &str, domain: &str, workstation: &str,
) -> Result<String, ApiForgeError> {
    let trimmed = challenge_b64.trim();
    let ch = b64_dec(trimmed.strip_prefix("NTLM ").or_else(|| trimmed.strip_prefix("ntlm ")).unwrap_or(trimmed))?;
    if ch.len() < 32 || &ch[0..8] != b"NTLMSSP\0" || u32::from_le_bytes([ch[8], ch[9], ch[10], ch[11]]) != 2 {
        return Err(ApiForgeError::InvalidInput("invalid NTLM Type 2 challenge message".into()));
    }
    let srv_ch = &ch[24..32];
    let target_info: &[u8] = if ch.len() >= 48 {
        let len = u16::from_le_bytes([ch[40], ch[41]]) as usize;
        let off = u32::from_le_bytes([ch[44], ch[45], ch[46], ch[47]]) as usize;
        if off.saturating_add(len) <= ch.len() { &ch[off..off + len] } else { &[] }
    } else { &[] };

    let ntlmv2_hash = hmac_md5(&md4(&utf16le(password)), &utf16le(&format!("{}{}", username.to_uppercase(), domain)));
    let cc_full = *uuid::Uuid::new_v4().as_bytes();
    let cc = &cc_full[..8];
    let filetime = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
        .saturating_add(11_644_473_600).saturating_mul(10_000_000);
    let mut blob = Vec::with_capacity(32 + target_info.len());
    blob.extend_from_slice(&[1, 1, 0, 0, 0, 0, 0, 0]); blob.extend_from_slice(&filetime.to_le_bytes());
    blob.extend_from_slice(cc); blob.extend_from_slice(&[0, 0, 0, 0]);
    blob.extend_from_slice(target_info); blob.extend_from_slice(&[0, 0, 0, 0]);

    let mut nt_in = Vec::with_capacity(8 + blob.len());
    nt_in.extend_from_slice(srv_ch); nt_in.extend_from_slice(&blob);
    let mut nt_resp = hmac_md5(&ntlmv2_hash, &nt_in).to_vec();
    nt_resp.extend_from_slice(&blob);
    let mut lm_in = [0u8; 16];
    lm_in[..8].copy_from_slice(srv_ch); lm_in[8..].copy_from_slice(cc);
    let mut lm_resp = hmac_md5(&ntlmv2_hash, &lm_in).to_vec();
    lm_resp.extend_from_slice(cc);

    let (dom_u, usr_u, ws_u) = (utf16le(domain), utf16le(username), utf16le(workstation));
    let (dom_o, usr_o) = (64, 64 + dom_u.len());
    let (ws_o, lm_o) = (usr_o + usr_u.len(), usr_o + usr_u.len() + ws_u.len());
    let (nt_o, sess_o) = (lm_o + lm_resp.len(), lm_o + lm_resp.len() + nt_resp.len());
    let mut msg = Vec::with_capacity(sess_o);
    msg.extend_from_slice(b"NTLMSSP\0"); msg.extend_from_slice(&3u32.to_le_bytes());
    push_sbuf(&mut msg, lm_resp.len(), lm_o); push_sbuf(&mut msg, nt_resp.len(), nt_o);
    push_sbuf(&mut msg, dom_u.len(), dom_o); push_sbuf(&mut msg, usr_u.len(), usr_o);
    push_sbuf(&mut msg, ws_u.len(), ws_o); push_sbuf(&mut msg, 0, sess_o);
    msg.extend_from_slice(&0x0008_8205u32.to_le_bytes());
    msg.extend_from_slice(&dom_u); msg.extend_from_slice(&usr_u); msg.extend_from_slice(&ws_u);
    msg.extend_from_slice(&lm_resp); msg.extend_from_slice(&nt_resp);
    Ok(format!("NTLM {}", b64_enc(&msg)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifies_rfc_md5_md4_hmac_md5_vectors() {
        assert_eq!(hex_lower(&md5(b"")), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(hex_lower(&md5(b"abc")), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(hex_lower(&md5(b"message digest")), "f96b697d7cb7938d525a2f31aaf161d0");
        assert_eq!(hex_lower(&md4(b"")), "31d6cfe0d16ae931b73c59d7e0c089c0");
        assert_eq!(hex_lower(&md4(b"abc")), "a448017aaf21d8525fc10ae87aa6729d");
        assert_eq!(hex_lower(&md4(b"message digest")), "d9130a8164549fe818874806e1c7014b");
        assert_eq!(hex_lower(&hmac_md5(&[0x0b; 16], b"Hi There")), "9294727a3638bb1c13f48ef8158bfc9d");
    }

    #[test]
    fn builds_digest_hawk_and_ntlm_headers() {
        let ch = r#"Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41""#;
        let d = build_digest_with_cnonce(ch, "GET", "/dir/index.html", "Mufasa", "Circle Of Life", "0a4f113b").expect("digest");
        assert!(d.contains("response=\"6629fae49393a05397450978507c4ef1\""));
        assert!(build_digest_auth_header(r#"Digest realm="api", nonce="abc", algorithm=SHA-256, qop="auth""#, "POST", "/v1", "u", "p").expect("sha").contains("algorithm=SHA-256"));
        let h = build_hawk_auth_header("dh37", "secret", "sha256", "GET", "https://example.com:8000/r/1?a=2", "ext1").expect("hawk");
        assert!(h.starts_with("Hawk id=\"dh37\"") && h.contains("mac=\"") && h.contains("ext=\"ext1\""));
        assert!(build_ntlm_type1_header("CORP", "DEV").starts_with("NTLM "));
        let mut t2 = vec![0u8; 48];
        t2[..8].copy_from_slice(b"NTLMSSP\0"); t2[8..12].copy_from_slice(&2u32.to_le_bytes()); t2[24..32].copy_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);
        let t3 = build_ntlm_type3_header(&format!("NTLM {}", b64_enc(&t2)), "alice", "pw", "CORP", "DEV").expect("t3");
        let b = b64_dec(t3.strip_prefix("NTLM ").expect("pfx")).expect("dec");
        assert_eq!((&b[..8], u32::from_le_bytes([b[8], b[9], b[10], b[11]])), (b"NTLMSSP\0".as_slice(), 3));
    }
}
