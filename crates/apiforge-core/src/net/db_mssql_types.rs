use serde_json::Value;

use crate::net::aws_sigv4::hex_lower;

const MAX_COLS: usize = 1024;
const DAYS_1900_FROM_0001: i64 = 693_595;

#[derive(Clone, Debug)]
pub struct TdsCol { pub name: String, pub type_id: u8, pub max_len: usize, pub scale: u8 }

pub fn utf16le_bytes(s: &str) -> Vec<u8> { s.encode_utf16().flat_map(u16::to_le_bytes).collect() }
pub fn decode_utf16le(b: &[u8]) -> String {
    String::from_utf16_lossy(&b.as_chunks::<2>().0.iter().map(|&c| u16::from_le_bytes(c)).collect::<Vec<_>>())
}

pub fn ru8(b: &[u8], p: &mut usize) -> Option<u8> { let &v = b.get(*p)?; *p += 1; Some(v) }
pub fn ru16(b: &[u8], p: &mut usize) -> Option<u16> { let s = b.get(*p..*p + 2)?; *p += 2; Some(u16::from_le_bytes([s[0], s[1]])) }
pub fn ru32(b: &[u8], p: &mut usize) -> Option<u32> { let s = b.get(*p..*p + 4)?; *p += 4; Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]])) }
pub fn ru64(b: &[u8], p: &mut usize) -> Option<u64> { let s = b.get(*p..*p + 8)?; *p += 8; Some(u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]])) }

pub fn read_plp(b: &[u8], p: &mut usize) -> Option<Option<Vec<u8>>> {
    if ru64(b, p)? == u64::MAX { return Some(None); }
    let mut data = Vec::new();
    loop {
        let clen = ru32(b, p)? as usize;
        if clen == 0 { break; }
        let end = p.checked_add(clen)?;
        data.extend_from_slice(b.get(*p..end)?);
        *p = end;
    }
    Some(Some(data))
}

fn fmt_date_days(days: i64) -> String {
    let z = days + 306;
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

fn read_le_u64(slice: &[u8]) -> u64 {
    slice.iter().enumerate().take(8).fold(0u64, |acc, (i, &x)| acc | (u64::from(x) << (i * 8)))
}

fn fmt_time_ticks(ticks: u64, scale: u8) -> String {
    let sc = scale.min(7);
    let div = 10u64.pow(u32::from(sc));
    let (secs, frac) = (ticks / div, ticks % div);
    let (hh, mm, ss) = (secs / 3600, (secs % 3600) / 60, secs % 60);
    if sc == 0 { format!("{hh:02}:{mm:02}:{ss:02}") } else { format!("{hh:02}:{mm:02}:{ss:02}.{frac:0w$}", w = usize::from(sc)) }
}

fn fmt_money_scaled(raw: i64) -> String {
    let abs = raw.unsigned_abs();
    let (whole, frac) = (abs / 10_000, abs % 10_000);
    if raw < 0 { format!("-{whole}.{frac:04}") } else { format!("{whole}.{frac:04}") }
}

fn decode_smalldatetime(b: &[u8], p: &mut usize) -> Option<Value> {
    let (days, mins) = (i64::from(ru16(b, p)?), u32::from(ru16(b, p)?));
    Some(Value::String(format!("{}T{:02}:{:02}:00", fmt_date_days(DAYS_1900_FROM_0001 + days), mins / 60, mins % 60)))
}

fn decode_datetime(b: &[u8], p: &mut usize) -> Option<Value> {
    let (days, ticks) = (i64::from(ru32(b, p)? as i32), u64::from(ru32(b, p)?));
    let ms = ((ticks.saturating_mul(1000) + 150) / 300).min(86_399_999);
    let (secs, rem_ms) = (ms / 1000, ms % 1000);
    Some(Value::String(format!("{}T{:02}:{:02}:{:02}.{rem_ms:03}", fmt_date_days(DAYS_1900_FROM_0001 + days), secs / 3600, (secs % 3600) / 60, secs % 60)))
}

fn decode_datetimeoffset(b: &[u8], p: &mut usize, scale: u8) -> Option<Value> {
    let len = usize::from(ru8(b, p)?);
    if len == 0 { return Some(Value::Null); }
    if !(8..=10).contains(&len) { return None; }
    let s = b.get(*p..*p + len)?;
    *p += len;
    let tlen = len - 5;
    let (ticks, utc_days, off_min) = (read_le_u64(&s[..tlen]), read_le_u64(&s[tlen..tlen + 3]) as i64, i16::from_le_bytes([s[len - 2], s[len - 1]]));
    let sc = scale.min(7);
    let div = 10u64.pow(u32::from(sc));
    let (utc_secs, frac) = ((ticks / div) as i64, ticks % div);
    let total_local = utc_secs + i64::from(off_min) * 60;
    let date = fmt_date_days(utc_days + total_local.div_euclid(86_400));
    let time = fmt_time_ticks((total_local.rem_euclid(86_400) as u64) * div + frac, sc);
    let (sign, abs_m) = (if off_min < 0 { '-' } else { '+' }, off_min.unsigned_abs());
    Some(Value::String(format!("{date}T{time}{sign}{:02}:{:02}", abs_m / 60, abs_m % 60)))
}

pub fn parse_colmetadata(b: &[u8], p: &mut usize) -> Option<Vec<TdsCol>> {
    let count = ru16(b, p)?;
    if count == 0xFFFF { return Some(Vec::new()); }
    let mut cols = Vec::with_capacity(usize::from(count).min(MAX_COLS));
    for i in 0..usize::from(count).min(MAX_COLS) {
        let (_, _, tid) = (ru32(b, p)?, ru16(b, p)?, ru8(b, p)?);
        let (mut max_len, mut scale) = (0usize, 0u8);
        match tid {
            0x1F | 0x28 | 0x30 | 0x32 | 0x34 | 0x38 | 0x3A..=0x3E | 0x7A | 0x7F => {}
            0x24..=0x27 | 0x2F | 0x68 | 0x6D..=0x6F => { max_len = usize::from(ru8(b, p)?); }
            0x29..=0x2B => { scale = ru8(b, p)?; }
            0x6A | 0x6C => { max_len = usize::from(ru8(b, p)?); let _ = ru8(b, p)?; scale = ru8(b, p)?; }
            0xA5 | 0xAD => { max_len = usize::from(ru16(b, p)?); }
            0xA7 | 0xAF | 0xE7 | 0xEF => { max_len = usize::from(ru16(b, p)?); if *p + 5 > b.len() { return None; } *p += 5; }
            0xF1 => {
                if ru8(b, p)? != 0 {
                    let db_len = usize::from(ru8(b, p)?) * 2; *p = p.checked_add(db_len)?;
                    let sch_len = usize::from(ru8(b, p)?) * 2; *p = p.checked_add(sch_len)?;
                    let col_len = usize::from(ru16(b, p)?) * 2; *p = p.checked_add(col_len)?;
                    if *p > b.len() { return None; }
                }
            }
            _ => return None,
        }
        let nlen = usize::from(ru8(b, p)?) * 2;
        let raw = decode_utf16le(b.get(*p..*p + nlen)?);
        *p += nlen;
        cols.push(TdsCol { name: if raw.is_empty() { format!("col_{i}") } else { raw }, type_id: tid, max_len, scale });
    }
    Some(cols)
}

pub fn decode_tds_value(col: &TdsCol, b: &[u8], p: &mut usize) -> Option<Value> {
    let flt = |v: f64| serde_json::Number::from_f64(v).map_or(Value::Null, Value::Number);
    match col.type_id {
        0x1F => Some(Value::Null),
        0x30 => Some(Value::from(ru8(b, p)?)),
        0x32 => Some(Value::from(ru8(b, p)? != 0)),
        0x34 => Some(Value::from(ru16(b, p)? as i16)),
        0x38 => Some(Value::from(ru32(b, p)? as i32)),
        0x7F => Some(Value::from(ru64(b, p)? as i64)),
        0x3B => Some(flt(f64::from(f32::from_bits(ru32(b, p)?)))),
        0x3E => Some(flt(f64::from_bits(ru64(b, p)?))),
        0x26 => match ru8(b, p)? { 0 => Some(Value::Null), 1 => Some(Value::from(ru8(b, p)?)), 2 => Some(Value::from(ru16(b, p)? as i16)), 4 => Some(Value::from(ru32(b, p)? as i32)), 8 => Some(Value::from(ru64(b, p)? as i64)), _ => None },
        0x68 => match ru8(b, p)? { 0 => Some(Value::Null), _ => Some(Value::from(ru8(b, p)? != 0)) },
        0x6D => match ru8(b, p)? { 0 => Some(Value::Null), 4 => Some(flt(f64::from(f32::from_bits(ru32(b, p)?)))), 8 => Some(flt(f64::from_bits(ru64(b, p)?))), _ => None },
        0x28 => match ru8(b, p)? {
            0 => Some(Value::Null),
            3 => { let s = b.get(*p..*p + 3)?; *p += 3; Some(Value::String(fmt_date_days(read_le_u64(s) as i64))) }
            _ => None,
        },
        0x29 => match ru8(b, p)? {
            0 => Some(Value::Null),
            n @ 3..=5 => { let s = b.get(*p..*p + usize::from(n))?; *p += usize::from(n); Some(Value::String(fmt_time_ticks(read_le_u64(s), col.scale))) }
            _ => None,
        },
        0x2A => match ru8(b, p)? {
            0 => Some(Value::Null),
            n @ 6..=8 => {
                let len = usize::from(n);
                let s = b.get(*p..*p + len)?; *p += len;
                Some(Value::String(format!("{}T{}", fmt_date_days(read_le_u64(&s[len - 3..]) as i64), fmt_time_ticks(read_le_u64(&s[..len - 3]), col.scale))))
            }
            _ => None,
        },
        0x2B => decode_datetimeoffset(b, p, col.scale),
        0x3A => decode_smalldatetime(b, p),
        0x3D => decode_datetime(b, p),
        0x6F => match ru8(b, p)? { 0 => Some(Value::Null), 4 => decode_smalldatetime(b, p), 8 => decode_datetime(b, p), _ => None },
        0x7A => Some(Value::String(fmt_money_scaled(i64::from(ru32(b, p)? as i32)))),
        0x3C => { let hi = ru32(b, p)? as i32; let lo = ru32(b, p)?; Some(Value::String(fmt_money_scaled((i64::from(hi) << 32) | i64::from(lo)))) }
        0x6E => match ru8(b, p)? {
            0 => Some(Value::Null),
            4 => Some(Value::String(fmt_money_scaled(i64::from(ru32(b, p)? as i32)))),
            8 => { let hi = ru32(b, p)? as i32; let lo = ru32(b, p)?; Some(Value::String(fmt_money_scaled((i64::from(hi) << 32) | i64::from(lo)))) }
            _ => None,
        },
        0xF1 => Some(read_plp(b, p)?.map_or(Value::Null, |d| Value::String(decode_utf16le(&d).trim_start_matches('\u{feff}').to_string()))),
        0x24 => match ru8(b, p)? {
            0 => Some(Value::Null),
            16 => { let s = b.get(*p..*p + 16)?; *p += 16; Some(Value::String(format!("{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}", u32::from_le_bytes([s[0], s[1], s[2], s[3]]), u16::from_le_bytes([s[4], s[5]]), u16::from_le_bytes([s[6], s[7]]), s[8], s[9], s[10], s[11], s[12], s[13], s[14], s[15]))) }
            n => { *p = p.saturating_add(usize::from(n)).min(b.len()); Some(Value::Null) }
        },
        0xE7 | 0xEF | 0xA7 | 0xAF | 0xA5 | 0xAD => {
            let opt = if col.max_len == 0xFFFF { read_plp(b, p)? } else {
                let l = ru16(b, p)?;
                if l == 0xFFFF { None } else { let end = p.checked_add(usize::from(l))?; let s = b.get(*p..end)?.to_vec(); *p = end; Some(s) }
            };
            Some(opt.map_or(Value::Null, |d| Value::String(match col.type_id {
                0xE7 | 0xEF => decode_utf16le(&d), 0xA5 | 0xAD => format!("0x{}", hex_lower(&d)), _ => String::from_utf8_lossy(&d).into_owned(),
            })))
        }
        0x6A | 0x6C => {
            let l = usize::from(ru8(b, p)?);
            if l == 0 { return Some(Value::Null); }
            let raw = b.get(*p..*p + l)?; *p += l;
            let (d, sc) = (raw[1..].iter().enumerate().take(16).fold(0u128, |a, (i, &x)| a | (u128::from(x) << (i * 8))).to_string(), usize::from(col.scale));
            let txt = if sc == 0 { d } else if d.len() <= sc { format!("0.{}{}", "0".repeat(sc - d.len()), d) } else { format!("{}.{}", &d[..d.len() - sc], &d[d.len() - sc..]) };
            Some(Value::String(if raw[0] == 0 { format!("-{txt}") } else { txt }))
        }
        _ => None,
    }
}

fn b64_enc_raw(bytes: &[u8]) -> String {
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

fn b64_dec_raw(input: &str) -> Result<Vec<u8>, crate::error::ApiForgeError> {
    let (mut out, mut buf, mut bits) = (Vec::with_capacity(input.len() * 3 / 4), 0u32, 0u8);
    for b in input.bytes() {
        if b == b'=' || b.is_ascii_whitespace() { continue; }
        let v = match b {
            b'A'..=b'Z' => b - b'A', b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52, b'+' => 62, b'/' => 63,
            _ => return Err(crate::error::ApiForgeError::Stream("invalid base64 in NTLM token".into())),
        };
        buf = (buf << 6) | u32::from(v); bits += 6;
        if bits >= 8 { bits -= 8; out.push(((buf >> bits) & 0xff) as u8); }
    }
    Ok(out)
}

/// Detects NTLM/SSPI credentials (`DOMAIN\user` or `ntlm:...`) and returns `(domain, username)`.
pub fn parse_ntlm_identity(raw_user: &str) -> Option<(String, String)> {
    let t = raw_user.trim();
    if let Some(rest) = t.strip_prefix("ntlm:").or_else(|| t.strip_prefix("NTLM:")) {
        let (dom, usr) = rest.split_once('\\').unwrap_or(("", rest));
        return Some((dom.trim().to_string(), usr.trim().to_string()));
    }
    t.split_once('\\').map(|(d, u)| (d.trim().to_string(), u.trim().to_string()))
}

/// Builds raw NTLM Type 1 (Negotiate) bytes via `auth_extra`.
pub fn ntlm_type1_bytes(domain: &str) -> Result<Vec<u8>, crate::error::ApiForgeError> {
    let hdr = crate::net::auth_extra::build_ntlm_type1_header(domain, "ApiForge");
    b64_dec_raw(hdr.strip_prefix("NTLM ").unwrap_or(&hdr))
}

/// Builds raw NTLMv2 Type 3 (Authenticate) bytes from a TDS `0xED` Type 2 challenge.
pub fn ntlm_type3_bytes(
    challenge: &[u8], user: &str, pass: &str, domain: &str,
) -> Result<Vec<u8>, crate::error::ApiForgeError> {
    let hdr = crate::net::auth_extra::build_ntlm_type3_header(
        &format!("NTLM {}", b64_enc_raw(challenge)), user, pass, domain, "ApiForge",
    )?;
    b64_dec_raw(hdr.strip_prefix("NTLM ").unwrap_or(&hdr))
}
