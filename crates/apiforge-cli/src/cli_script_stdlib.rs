use std::sync::atomic::{AtomicU64, Ordering};

use apiforge_core::net::auth_extra::md5;
use apiforge_core::net::aws_sigv4::{hex_lower, hmac_sha256, sha256};
use apiforge_core::net::redact::now_ms;
use serde_json::{Map, Value};

use super::lex::{find_matching_delim, split_top_level, traverse_path, value_to_text};

static FAKER_SEQ: AtomicU64 = AtomicU64::new(1);

const SHA512_K: [u64; 80] = [
    0x428a2f98d728ae22, 0x7137449123ef65cd, 0xb5c0fbcfec4d3b2f, 0xe9b5dba58189dbbc, 0x3956c25bf348b538, 0x59f111f1b605d019, 0x923f82a4af194f9b, 0xab1c5ed5da6d8118,
    0xd807aa98a3030242, 0x12835b0145706fbe, 0x243185be4ee4b28c, 0x550c7dc3d5ffb4e2, 0x72be5d74f27b896f, 0x80deb1fe3b1696b1, 0x9bdc06a725c71235, 0xc19bf174cf692694,
    0xe49b69c19ef14ad2, 0xefbe4786384f25e3, 0x0fc19dc68b8cd5b5, 0x240ca1cc77ac9c65, 0x2de92c6f592b0275, 0x4a7484aa6ea6e483, 0x5cb0a9dcbd41fbd4, 0x76f988da831153b5,
    0x983e5152ee66dfab, 0xa831c66d2db43210, 0xb00327c898fb213f, 0xbf597fc7beef0ee4, 0xc6e00bf33da88fc2, 0xd5a79147930aa725, 0x06ca6351e003826f, 0x142929670a0e6e70,
    0x27b70a8546d22ffc, 0x2e1b21385c26c926, 0x4d2c6dfc5ac42aed, 0x53380d139d95b3df, 0x650a73548baf63de, 0x766a0abb3c77b2a8, 0x81c2c92e47edaee6, 0x92722c851482353b,
    0xa2bfe8a14cf10364, 0xa81a664bbc423001, 0xc24b8b70d0f89791, 0xc76c51a30654be30, 0xd192e819d6ef5218, 0xd69906245565a910, 0xf40e35855771202a, 0x106aa07032bbd1b8,
    0x19a4c116b8d2d0c8, 0x1e376c085141ab53, 0x2748774cdf8eeb99, 0x34b0bcb5e19b48a8, 0x391c0cb3c5c95a63, 0x4ed8aa4ae3418acb, 0x5b9cca4f7763e373, 0x682e6ff3d6b2b8a3,
    0x748f82ee5defb2fc, 0x78a5636f43172f60, 0x84c87814a1f0ab72, 0x8cc702081a6439ec, 0x90befffa23631e28, 0xa4506cebde82bde9, 0xbef9a3f7b2c67915, 0xc67178f2e372532b,
    0xca273eceea26619c, 0xd186b8c721c0c207, 0xeada7dd6cde0eb1e, 0xf57d4f7fee6ed178, 0x06f067aa72176fba, 0x0a637dc5a2c898a6, 0x113f9804bef90dae, 0x1b710b35131c471b,
    0x28db77f523047d84, 0x32caab7b40c72493, 0x3c9ebe0a15c9bebc, 0x431d67c49c100d4c, 0x4cc5d4becb3e42b6, 0x597f299cfc657e2a, 0x5fcb6fab3ad6faec, 0x6c44198c4a475817,
];

/// Pure-Rust FIPS 180-4 SHA-512 digest.
pub(crate) fn sha512(data: &[u8]) -> [u8; 64] {
    let mut h: [u64; 8] = [
        0x6a09e667f3bcc908, 0xbb67ae8584caa73b, 0x3c6ef372fe94f82b, 0xa54ff53a5f1d36f1,
        0x510e527fade682d1, 0x9b05688c2b3e6c1f, 0x1f83d9abfb41bd6b, 0x5be0cd19137e2179,
    ];
    let bit_len = (data.len() as u128).wrapping_mul(8);
    let mut msg = Vec::with_capacity((data.len() + 17).div_ceil(128) * 128);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while (msg.len() % 128) != 112 { msg.push(0); }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for base in (0..msg.len()).step_by(128) {
        let mut w = [0u64; 80];
        for (i, slot) in w[..16].iter_mut().enumerate() {
            let o = base + i * 8;
            *slot = u64::from_be_bytes([msg[o], msg[o + 1], msg[o + 2], msg[o + 3], msg[o + 4], msg[o + 5], msg[o + 6], msg[o + 7]]);
        }
        for i in 16..80 {
            let s0 = w[i - 15].rotate_right(1) ^ w[i - 15].rotate_right(8) ^ (w[i - 15] >> 7);
            let s1 = w[i - 2].rotate_right(19) ^ w[i - 2].rotate_right(61) ^ (w[i - 2] >> 6);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for (i, &k) in SHA512_K.iter().enumerate() {
            let s1 = e.rotate_right(14) ^ e.rotate_right(18) ^ e.rotate_right(41);
            let t1 = hh.wrapping_add(s1).wrapping_add((e & f) ^ ((!e) & g)).wrapping_add(k).wrapping_add(w[i]);
            let s0 = a.rotate_right(28) ^ a.rotate_right(34) ^ a.rotate_right(39);
            let t2 = s0.wrapping_add((a & b) ^ (a & c) ^ (b & c));
            hh = g; g = f; f = e; e = d.wrapping_add(t1); d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        for (slot, val) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) { *slot = slot.wrapping_add(val); }
    }
    let mut out = [0u8; 64];
    for (i, w) in h.iter().enumerate() { out[i * 8..i * 8 + 8].copy_from_slice(&w.to_be_bytes()); }
    out
}

pub(crate) fn b64_encode(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (if c.len() > 1 { u32::from(c[1]) << 8 } else { 0 }) | (if c.len() > 2 { u32::from(c[2]) } else { 0 });
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if c.len() > 1 { T[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if c.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}

fn b64_decode(input: &str) -> Vec<u8> {
    let (mut out, mut buf, mut bits) = (Vec::with_capacity(input.len() * 3 / 4), 0u32, 0u8);
    for b in input.bytes() {
        let v = match b { b'A'..=b'Z' => b - b'A', b'a'..=b'z' => b - b'a' + 26, b'0'..=b'9' => b - b'0' + 52, b'+' => 62, b'/' => 63, _ => continue };
        buf = (buf << 6) | u32::from(v); bits += 6;
        if bits >= 8 { bits -= 8; out.push(((buf >> bits) & 0xff) as u8); }
    }
    out
}

#[allow(clippy::chunks_exact_to_as_chunks)]
fn hex_decode(input: &str) -> Vec<u8> {
    let nib = |c: u8| match c { b'0'..=b'9' => Some(c - b'0'), b'a'..=b'f' => Some(c - b'a' + 10), b'A'..=b'F' => Some(c - b'A' + 10), _ => None };
    input.trim().as_bytes().chunks_exact(2).filter_map(|p| Some((nib(p[0])? << 4) | nib(p[1])?)).collect()
}

fn format_digest(bytes: &[u8], tail: &str) -> Value {
    if tail.trim() == ".toString(CryptoJS.enc.Base64)" { Value::String(b64_encode(bytes)) } else { Value::String(hex_lower(bytes)) }
}

fn eval_cryptojs(expr: &str, eval: &dyn Fn(&str) -> Value) -> Option<Value> {
    let rest = expr.strip_prefix("CryptoJS.")?;
    for (prefix, mode) in [("MD5(", 0u8), ("SHA256(", 1), ("SHA512(", 2), ("HmacSHA256(", 3)] {
        if rest.starts_with(prefix) {
            let open = prefix.len() - 1;
            let close = find_matching_delim(rest, open, '(', ')')?;
            let args = split_top_level(&rest[open + 1..close], ',');
            let tail = &rest[close + 1..];
            let msg = args.first().map(|a| value_to_text(&eval(a))).unwrap_or_default();
            return Some(match mode {
                0 => format_digest(&md5(msg.as_bytes()), tail),
                1 => format_digest(&sha256(msg.as_bytes()), tail),
                2 => format_digest(&sha512(msg.as_bytes()), tail),
                _ => {
                    let key = args.get(1).map(|a| value_to_text(&eval(a))).unwrap_or_default();
                    format_digest(&hmac_sha256(key.as_bytes(), msg.as_bytes()), tail)
                }
            });
        }
    }
    if let Some(enc) = rest.strip_prefix("enc.") {
        for (pfx, op) in [("Base64.stringify(", 0u8), ("Base64.parse(", 1), ("Hex.stringify(", 2), ("Hex.parse(", 3), ("Utf8.parse(", 4), ("Utf8.stringify(", 4)] {
            if let Some(inner) = enc.strip_prefix(pfx).and_then(|s| s.strip_suffix(')')) {
                let s = value_to_text(&eval(inner));
                return Some(Value::String(match op {
                    0 => b64_encode(s.as_bytes()),
                    1 => String::from_utf8_lossy(&b64_decode(&s)).into_owned(),
                    2 => hex_lower(s.as_bytes()),
                    3 => String::from_utf8_lossy(&hex_decode(&s)).into_owned(),
                    _ => s,
                }));
            }
        }
    }
    None
}

/// Formats a UTC Unix timestamp in milliseconds using dayjs tokens (`YYYY`, `YY`, `MM`, `DD`, `HH`, `mm`, `ss`, `SSS`).
pub(crate) fn format_dayjs_utc(ms: u64, fmt: &str) -> String {
    let (secs, millis) = (ms / 1000, ms % 1000);
    let (days, rem) = ((secs / 86_400) as i64, secs % 86_400);
    let (hh, mm, ss) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    fmt.replace("YYYY", &format!("{y:04}"))
        .replace("YY", &format!("{:02}", y.rem_euclid(100)))
        .replace("MM", &format!("{m:02}")).replace("DD", &format!("{d:02}"))
        .replace("HH", &format!("{hh:02}")).replace("mm", &format!("{mm:02}"))
        .replace("ss", &format!("{ss:02}")).replace("SSS", &format!("{millis:03}"))
}

fn eval_dayjs(expr: &str, eval: &dyn Fn(&str) -> Value) -> Option<Value> {
    if !expr.starts_with("dayjs(") { return None; }
    let close = find_matching_delim(expr, "dayjs".len(), '(', ')')?;
    let seed = expr["dayjs(".len()..close].trim();
    let ms = if seed.is_empty() { now_ms() } else { eval(seed).as_u64().or_else(|| value_to_text(&eval(seed)).parse::<u64>().ok()).unwrap_or_else(now_ms) };
    let tail = expr[close + 1..].trim();
    if let Some(arg) = tail.strip_prefix(".format(").and_then(|s| s.strip_suffix(')')) {
        let fmt = if arg.trim().is_empty() { "YYYY-MM-DDTHH:mm:ssZ".into() } else { value_to_text(&eval(arg)) };
        return Some(Value::String(format_dayjs_utc(ms, &fmt)));
    }
    match tail {
        ".unix()" => Some(Value::from(ms / 1000)),
        ".valueOf()" => Some(Value::from(ms)),
        ".toISOString()" | "" => Some(Value::String(format_dayjs_utc(ms, "YYYY-MM-DDTHH:mm:ss.SSSZ"))),
        _ => None,
    }
}

fn to_camel_case(input: &str) -> String {
    let (mut out, mut cap_next) = (String::new(), false);
    for ch in input.chars() {
        if !ch.is_alphanumeric() { if !out.is_empty() { cap_next = true; } }
        else if out.is_empty() { for c in ch.to_lowercase() { out.push(c); } cap_next = false; }
        else if cap_next { for c in ch.to_uppercase() { out.push(c); } cap_next = false; }
        else { out.push(ch); }
    }
    out
}

fn eval_lodash(expr: &str, eval: &dyn Fn(&str) -> Value) -> Option<Value> {
    let rest = expr.strip_prefix("_.")?;
    let open = rest.find('(')?;
    let close = find_matching_delim(rest, open, '(', ')')?;
    if close != rest.len() - 1 { return None; }
    let args = split_top_level(&rest[open + 1..close], ',');
    match &rest[..open] {
        "get" => {
            let obj = args.first().map(|a| eval(a)).unwrap_or(Value::Null);
            let path = args.get(1).map(|a| value_to_text(&eval(a))).unwrap_or_default();
            let val = traverse_path(&obj, &path);
            Some(if val.is_null() { args.get(2).map(|a| eval(a)).unwrap_or(Value::Null) } else { val })
        }
        "uniq" => {
            let Value::Array(items) = args.first().map(|a| eval(a)).unwrap_or(Value::Null) else { return Some(Value::Array(Vec::new())); };
            let mut out = Vec::new();
            for it in items { if !out.contains(&it) { out.push(it); } }
            Some(Value::Array(out))
        }
        "camelCase" => Some(Value::String(to_camel_case(&args.first().map(|a| value_to_text(&eval(a))).unwrap_or_default()))),
        "isEmpty" => {
            let empty = match args.first().map(|a| eval(a)).unwrap_or(Value::Null) {
                Value::Null => true, Value::String(s) => s.is_empty(), Value::Array(a) => a.is_empty(), Value::Object(m) => m.is_empty(), _ => false,
            };
            Some(Value::Bool(empty))
        }
        "pick" => {
            let Value::Object(src) = args.first().map(|a| eval(a)).unwrap_or(Value::Null) else { return Some(Value::Object(Map::new())); };
            let mut keys = Vec::new();
            for a in args.iter().skip(1) {
                match eval(a) { Value::Array(arr) => for k in arr { keys.push(value_to_text(&k)); }, other => keys.push(value_to_text(&other)) }
            }
            let mut picked = Map::new();
            for k in keys { if let Some(v) = src.get(&k) { picked.insert(k, v.clone()); } }
            Some(Value::Object(picked))
        }
        _ => None,
    }
}

fn next_pseudo_u64() -> u64 {
    let seq = FAKER_SEQ.fetch_add(1, Ordering::Relaxed);
    let mut x = now_ms().wrapping_mul(6_364_136_223_846_793_005).wrapping_add(seq.wrapping_mul(1_442_695_040_888_963_407));
    x ^= x >> 33; x = x.wrapping_mul(0xff51afd7ed558ccd); x ^= x >> 33; x
}

fn eval_faker(expr: &str, eval: &dyn Fn(&str) -> Value) -> Option<Value> {
    let rest = expr.strip_prefix("$faker.")?;
    const FIRST: &[&str] = &["Alice", "Bob", "Clara", "David", "Elena", "Frank", "Grace", "Henry"];
    const LAST: &[&str] = &["Chen", "Smith", "Patel", "Kim", "Garcia", "Miller", "Wang", "Brown"];
    let r = next_pseudo_u64();
    if matches!(rest, "uuid" | "uuid()") {
        let (a, b) = (r as u32, ((r >> 32) & 0xffff) as u16);
        let c = 0x4000u16 | (((next_pseudo_u64() >> 16) as u16) & 0x0fff);
        let d = 0x8000u16 | (((next_pseudo_u64() >> 8) as u16) & 0x3fff);
        let e = next_pseudo_u64() & 0x0000_ffff_ffff_ffff;
        return Some(Value::String(format!("{a:08x}-{b:04x}-{c:04x}-{d:04x}-{e:012x}")));
    }
    if matches!(rest, "email" | "email()") {
        return Some(Value::String(format!("{}.{}{}@example.com", FIRST[(r as usize) % FIRST.len()].to_ascii_lowercase(), LAST[((r >> 8) as usize) % LAST.len()].to_ascii_lowercase(), r % 1000)));
    }
    if matches!(rest, "fullName" | "fullName()") {
        return Some(Value::String(format!("{} {}", FIRST[(r as usize) % FIRST.len()], LAST[((r >> 8) as usize) % LAST.len()])));
    }
    if rest == "int" || rest == "int()" { return Some(Value::from((r % 10_000) as i64)); }
    if let Some(inner) = rest.strip_prefix("int(").and_then(|s| s.strip_suffix(')')) {
        let args = split_top_level(inner, ',');
        let lo = args.first().and_then(|a| eval(a).as_i64()).unwrap_or(0);
        let hi = args.get(1).and_then(|a| eval(a).as_i64()).unwrap_or(1000).max(lo);
        return Some(Value::from(lo + (r % ((hi - lo) as u64 + 1)) as i64));
    }
    None
}

/// Evaluates `CryptoJS`, `dayjs()`, `_` lodash helpers, `$faker`, `JSON.parse`/`JSON.stringify`,
/// JSON literals, and `.includes(...)` / `.length` on expressions.
pub(crate) fn try_eval_stdlib(expr: &str, eval: &dyn Fn(&str) -> Value) -> Option<Value> {
    let t = expr.trim();
    if let Some(v) = eval_cryptojs(t, eval) { return Some(v); }
    if let Some(v) = eval_dayjs(t, eval) { return Some(v); }
    if let Some(v) = eval_lodash(t, eval) { return Some(v); }
    if let Some(v) = eval_faker(t, eval) { return Some(v); }
    if let Some(inner) = t.strip_prefix("JSON.parse(").and_then(|s| s.strip_suffix(')')) {
        return Some(serde_json::from_str(&value_to_text(&eval(inner))).unwrap_or(Value::Null));
    }
    if let Some(inner) = t.strip_prefix("JSON.stringify(").and_then(|s| s.strip_suffix(')')) {
        return Some(Value::String(eval(inner).to_string()));
    }
    if let Some(base) = t.strip_suffix(".length") {
        return Some(match eval(base) {
            Value::Array(a) => Value::from(a.len() as u64), Value::String(s) => Value::from(s.chars().count() as u64),
            Value::Object(m) => Value::from(m.len() as u64), _ => Value::Null,
        });
    }
    if let Some(pos) = t.rfind(".includes(").filter(|&p| t.ends_with(')') && find_matching_delim(t, p + ".includes".len(), '(', ')') == Some(t.len() - 1)) {
        let (target, needle) = (eval(&t[..pos]), eval(&t[pos + ".includes(".len()..t.len() - 1]));
        let matched = match &target {
            Value::Array(arr) => arr.iter().any(|x| x == &needle || value_to_text(x) == value_to_text(&needle)),
            Value::String(s) => s.contains(&value_to_text(&needle)),
            _ => false,
        };
        return Some(Value::Bool(matched));
    }
    if (t.starts_with('[') && t.ends_with(']')) || (t.starts_with('{') && t.ends_with('}')) {
        if let Ok(v) = serde_json::from_str::<Value>(t) { return Some(v); }
        if t.starts_with('[') && t.ends_with(']') {
            return Some(Value::Array(split_top_level(&t[1..t.len() - 1], ',').into_iter().map(|p| eval(&p)).collect()));
        }
    }
    None
}

#[cfg(test)]
#[path = "cli_script_stdlib_tests.rs"]
mod tests;
