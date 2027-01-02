use std::fmt::Write as _;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::time::{SystemTime, UNIX_EPOCH};

use ring::digest::{digest, SHA256};

use super::TlsCertDetail;

const TAG_BOOLEAN: u8 = 0x01;
const TAG_INTEGER: u8 = 0x02;
const TAG_OCTET_STRING: u8 = 0x04;
const TAG_OID: u8 = 0x06;
const TAG_UTC_TIME: u8 = 0x17;
const TAG_GENERALIZED_TIME: u8 = 0x18;
const TAG_BMP_STRING: u8 = 0x1E;
const TAG_SEQUENCE: u8 = 0x30;
const TAG_SET: u8 = 0x31;
const TAG_CTX_VERSION: u8 = 0xA0;
const TAG_CTX_EXTENSIONS: u8 = 0xA3;
const TAG_SAN_DNS: u8 = 0x82;
const TAG_SAN_IP: u8 = 0x87;

pub(crate) fn sha256_fingerprint_colon(der: &[u8]) -> String {
    let hash = digest(&SHA256, der);
    let mut out = String::with_capacity(hash.as_ref().len() * 3);
    for (idx, b) in hash.as_ref().iter().enumerate() {
        if idx > 0 { out.push(':'); }
        let _ = write!(&mut out, "{b:02X}");
    }
    out
}

pub(crate) fn parse_x509_der(der: &[u8]) -> TlsCertDetail {
    let mut detail = TlsCertDetail {
        subject: String::new(), issuer: String::new(), sans: Vec::new(),
        not_before: String::new(), not_after: String::new(),
        days_remaining: None, expired: false, serial_hex: String::new(),
        sha256_fingerprint: sha256_fingerprint_colon(der),
        signature_algorithm: String::new(), is_ca: false,
    };
    let Some((TAG_SEQUENCE, cert_body, _)) = read_tlv(der) else { return detail; };
    let Some((TAG_SEQUENCE, tbs, after_tbs)) = read_tlv(cert_body) else { return detail; };
    let outer_sig = read_tlv(after_tbs).filter(|(t, _, _)| *t == TAG_SEQUENCE).and_then(|(_, b, _)| parse_alg_id(b));

    let Some((first_tag, first_val, mut cur)) = read_tlv(tbs) else { return detail; };
    let serial_bytes = if first_tag == TAG_CTX_VERSION {
        let Some((TAG_INTEGER, ser, rest)) = read_tlv(cur) else { return detail; };
        cur = rest;
        ser
    } else if first_tag == TAG_INTEGER { first_val } else { return detail; };
    detail.serial_hex = format_serial_hex(serial_bytes);

    let Some((TAG_SEQUENCE, tbs_sig, cur)) = read_tlv(cur) else { return detail; };
    detail.signature_algorithm = outer_sig.or_else(|| parse_alg_id(tbs_sig)).unwrap_or_default();
    let Some((TAG_SEQUENCE, issuer_bytes, cur)) = read_tlv(cur) else { return detail; };
    detail.issuer = decode_dn(issuer_bytes);
    let Some((TAG_SEQUENCE, validity_bytes, cur)) = read_tlv(cur) else { return detail; };
    parse_validity(validity_bytes, &mut detail);
    let Some((TAG_SEQUENCE, subject_bytes, cur)) = read_tlv(cur) else { return detail; };
    detail.subject = decode_dn(subject_bytes);
    let Some((TAG_SEQUENCE, _spki, mut ext_cur)) = read_tlv(cur) else { return detail; };
    while let Some((tag, val, rest)) = read_tlv(ext_cur) {
        ext_cur = rest;
        if tag == TAG_CTX_EXTENSIONS { parse_extensions(val, &mut detail.sans, &mut detail.is_ca); break; }
    }
    detail
}

fn read_tlv(input: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    if input.len() < 2 { return None; }
    let (tag, lb) = (input[0], input[1]);
    let (len, hdr) = if lb & 0x80 == 0 {
        (usize::from(lb), 2usize)
    } else {
        let count = usize::from(lb & 0x7F);
        if count == 0 || count > 4 || input.len() < 2 + count { return None; }
        let mut acc = 0u32;
        for &b in &input[2..2 + count] { acc = (acc << 8) | u32::from(b); }
        (usize::try_from(acc).ok()?, 2 + count)
    };
    let end = hdr.checked_add(len)?;
    (end <= input.len()).then(|| (tag, &input[hdr..end], &input[end..]))
}

fn read_vlq(bytes: &[u8], idx: &mut usize) -> Option<u64> {
    let (mut val, mut steps) = (0u64, 0usize);
    while *idx < bytes.len() && steps < 9 {
        let b = bytes[*idx];
        *idx += 1;
        steps += 1;
        val = (val << 7) | u64::from(b & 0x7F);
        if b & 0x80 == 0 { return Some(val); }
    }
    None
}

fn decode_oid(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() { return None; }
    let mut idx = 0usize;
    let first = read_vlq(bytes, &mut idx)?;
    let (a0, a1) = if first < 40 { (0, first) } else if first < 80 { (1, first - 40) } else { (2, first - 80) };
    let mut out = format!("{a0}.{a1}");
    while idx < bytes.len() {
        let arc = read_vlq(bytes, &mut idx)?;
        let _ = write!(&mut out, ".{arc}");
    }
    Some(out)
}

fn parse_alg_id(seq_body: &[u8]) -> Option<String> {
    let (TAG_OID, oid_bytes, _) = read_tlv(seq_body)? else { return None; };
    let oid = decode_oid(oid_bytes)?;
    Some(match oid.as_str() {
        "1.2.840.113549.1.1.5" => "sha1WithRSAEncryption",
        "1.2.840.113549.1.1.10" => "RSASSA-PSS",
        "1.2.840.113549.1.1.11" => "sha256WithRSAEncryption",
        "1.2.840.113549.1.1.12" => "sha384WithRSAEncryption",
        "1.2.840.113549.1.1.13" => "sha512WithRSAEncryption",
        "1.2.840.10045.4.3.2" => "ecdsa-with-SHA256",
        "1.2.840.10045.4.3.3" => "ecdsa-with-SHA384",
        "1.2.840.10045.4.3.4" => "ecdsa-with-SHA512",
        "1.3.101.112" => "Ed25519",
        "1.3.101.113" => "Ed448",
        _ => return Some(oid),
    }.to_string())
}

fn format_serial_hex(raw: &[u8]) -> String {
    let trimmed = if raw.len() > 1 && raw[0] == 0 { &raw[1..] } else { raw };
    let mut out = String::with_capacity(trimmed.len() * 2);
    for &b in trimmed { let _ = write!(&mut out, "{b:02X}"); }
    out
}

fn decode_dn(name_bytes: &[u8]) -> String {
    let (mut parts, mut cur) = (Vec::<(u8, String)>::new(), name_bytes);
    while let Some((tag, set_val, rest)) = read_tlv(cur) {
        cur = rest;
        if tag != TAG_SET { continue; }
        let mut set_cur = set_val;
        while let Some((st, atv, srest)) = read_tlv(set_cur) {
            set_cur = srest;
            if st != TAG_SEQUENCE { continue; }
            let Some((TAG_OID, oid_b, after_oid)) = read_tlv(atv) else { continue; };
            let Some((vtag, vbytes, _)) = read_tlv(after_oid) else { continue; };
            let Some(oid) = decode_oid(oid_b) else { continue; };
            let value = if vtag == TAG_BMP_STRING {
                let u16s: Vec<u16> = vbytes.as_chunks::<2>().0.iter().map(|c| u16::from_be_bytes(*c)).collect();
                String::from_utf16_lossy(&u16s)
            } else { String::from_utf8_lossy(vbytes).into_owned() };
            let label = match oid.as_str() {
                "2.5.4.3" => Some((0, "CN")), "2.5.4.10" => Some((1, "O")), "2.5.4.11" => Some((2, "OU")),
                "2.5.4.7" => Some((3, "L")), "2.5.4.8" => Some((4, "ST")), "2.5.4.6" => Some((5, "C")),
                "1.2.840.113549.1.9.1" => Some((6, "E")), _ => None,
            };
            if let Some((rank, k)) = label { parts.push((rank, format!("{k}={value}"))); }
        }
    }
    parts.sort_by_key(|(rank, _)| *rank);
    parts.into_iter().map(|(_, kv)| kv).collect::<Vec<_>>().join(", ")
}

fn parse_validity(bytes: &[u8], detail: &mut TlsCertDetail) {
    let Some((t1, v1, rest)) = read_tlv(bytes) else { return; };
    let Some((t2, v2, _)) = read_tlv(rest) else { return; };
    if let Some((iso, _)) = parse_asn1_time(t1, v1) { detail.not_before = iso; }
    if let Some((iso, end_secs)) = parse_asn1_time(t2, v2) {
        detail.not_after = iso;
        if let Ok(dur) = SystemTime::now().duration_since(UNIX_EPOCH) {
            let now_secs = dur.as_secs() as i64;
            detail.expired = now_secs > end_secs;
            detail.days_remaining = Some((end_secs - now_secs).div_euclid(86_400));
        }
    }
}

fn parse_asn1_time(tag: u8, bytes: &[u8]) -> Option<(String, i64)> {
    let core = std::str::from_utf8(bytes).ok()?.strip_suffix('Z')?.split('.').next()?;
    if !core.bytes().all(|b| b.is_ascii_digit()) { return None; }
    let (year, rest) = match tag {
        TAG_UTC_TIME if core.len() == 12 => {
            let yy: i64 = core[0..2].parse().ok()?;
            (if yy >= 50 { 1900 + yy } else { 2000 + yy }, &core[2..])
        }
        TAG_GENERALIZED_TIME if core.len() == 14 => (core[0..4].parse::<i64>().ok()?, &core[4..]),
        _ => return None,
    };
    let (month, day, hour, min, sec): (i64, i64, i64, i64, i64) = (
        rest[0..2].parse().ok()?, rest[2..4].parse().ok()?,
        rest[4..6].parse().ok()?, rest[6..8].parse().ok()?, rest[8..10].parse().ok()?,
    );
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || min > 59 || sec > 60 { return None; }
    let secs = days_from_civil(year, month, day) * 86_400 + hour * 3_600 + min * 60 + sec;
    Some((format!("{year:04}-{month:02}-{day:02}T{hour:02}:{min:02}:{sec:02}Z"), secs))
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn parse_extensions(ctx_body: &[u8], sans: &mut Vec<String>, is_ca: &mut bool) {
    let Some((TAG_SEQUENCE, mut cur, _)) = read_tlv(ctx_body) else { return; };
    while let Some((tag, ext, rest)) = read_tlv(cur) {
        cur = rest;
        if tag != TAG_SEQUENCE { continue; }
        let Some((TAG_OID, oid_b, next)) = read_tlv(ext) else { continue; };
        let Some(oid) = decode_oid(oid_b) else { continue; };
        let Some((nt, nv, after_n)) = read_tlv(next) else { continue; };
        let ext_val = if nt == TAG_BOOLEAN {
            match read_tlv(after_n) { Some((TAG_OCTET_STRING, v, _)) => v, _ => continue }
        } else if nt == TAG_OCTET_STRING { nv } else { continue };
        if oid == "2.5.29.17" { parse_san_extension(ext_val, sans); }
        else if oid == "2.5.29.19" && parse_basic_constraints_is_ca(ext_val) { *is_ca = true; }
    }
}

fn parse_basic_constraints_is_ca(ext_val: &[u8]) -> bool {
    let Some((TAG_SEQUENCE, bc_body, _)) = read_tlv(ext_val) else { return false; };
    matches!(read_tlv(bc_body), Some((TAG_BOOLEAN, bval, _)) if bval.first().is_some_and(|&b| b != 0))
}

fn parse_san_extension(octet_bytes: &[u8], sans: &mut Vec<String>) {
    let Some((TAG_SEQUENCE, mut cur, _)) = read_tlv(octet_bytes) else { return; };
    while let Some((tag, val, rest)) = read_tlv(cur) {
        cur = rest;
        if tag == TAG_SAN_DNS { sans.push(String::from_utf8_lossy(val).into_owned()); }
        else if tag == TAG_SAN_IP {
            if let Ok(arr) = <[u8; 4]>::try_from(val) { sans.push(Ipv4Addr::from(arr).to_string()); }
            else if let Ok(arr) = <[u8; 16]>::try_from(val) { sans.push(Ipv6Addr::from(arr).to_string()); }
        }
    }
}
