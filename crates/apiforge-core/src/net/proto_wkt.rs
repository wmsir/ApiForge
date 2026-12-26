use serde_json::{Map, Number, Value};
use crate::error::ApiForgeError;
use crate::net::proto_codec::{b64_dec, b64_enc, read_varint, write_varint};

const MAX_WKT_DEPTH: u8 = 32;

/// Maps a Protobuf Well-Known Type name (with or without `google.protobuf.` prefix) to its canonical name.
pub fn canonical_wkt(ft: &str) -> Option<&'static str> {
    let t = ft.trim().trim_start_matches('.');
    match t.strip_prefix("google.protobuf.").unwrap_or(t) {
        "Timestamp" => Some("google.protobuf.Timestamp"), "Duration" => Some("google.protobuf.Duration"),
        "Struct" => Some("google.protobuf.Struct"), "Value" => Some("google.protobuf.Value"),
        "ListValue" => Some("google.protobuf.ListValue"), "StringValue" => Some("google.protobuf.StringValue"),
        "Int64Value" => Some("google.protobuf.Int64Value"), "UInt64Value" => Some("google.protobuf.UInt64Value"),
        "Int32Value" => Some("google.protobuf.Int32Value"), "UInt32Value" => Some("google.protobuf.UInt32Value"),
        "BoolValue" => Some("google.protobuf.BoolValue"), "FloatValue" => Some("google.protobuf.FloatValue"),
        "DoubleValue" => Some("google.protobuf.DoubleValue"), "BytesValue" => Some("google.protobuf.BytesValue"),
        "Empty" => Some("google.protobuf.Empty"), _ => None,
    }
}
pub fn is_wkt_type(ft: &str) -> bool { canonical_wkt(ft).is_some() }

/// Extracts `(key_type, value_type)` from a synthetic `map<K,V>` field type string.
pub fn parse_map_type(ft: &str) -> Option<(&str, &str)> {
    let (k, v) = ft.trim().strip_prefix("map<")?.strip_suffix('>')?.split_once(',')?;
    let (kt, vt) = (k.trim(), v.trim().trim_start_matches('.'));
    (!kt.is_empty() && !vt.is_empty()).then_some((kt, vt))
}
pub fn map_key_to_json(kt: &str, raw: &str) -> Value {
    match kt {
        "bool" => Value::Bool(matches!(raw.trim(), "true" | "1")),
        "int32" | "int64" | "sint32" | "sint64" | "sfixed32" | "sfixed64" => Value::from(raw.trim().parse::<i64>().unwrap_or(0)),
        "uint32" | "uint64" | "fixed32" | "fixed64" => Value::from(raw.trim().parse::<u64>().unwrap_or(0)),
        _ => Value::String(raw.to_string()),
    }
}
pub fn map_key_from_json(v: &Value) -> String {
    match v { Value::String(s) => s.clone(), Value::Bool(b) => b.to_string(), Value::Number(n) => n.to_string(), _ => String::new() }
}
pub fn default_scalar_value(ft: &str) -> Value {
    match ft {
        "string" | "bytes" => Value::String(String::new()), "bool" => Value::Bool(false), "float" | "double" => Value::from(0.0),
        "int32" | "int64" | "uint32" | "uint64" | "sint32" | "sint64" | "fixed32" | "fixed64" | "sfixed32" | "sfixed64" => Value::from(0),
        _ => Value::Object(Map::new()),
    }
}
fn write_ld(num: u32, data: &[u8], out: &mut Vec<u8>) { write_varint((u64::from(num) << 3) | 2, out); write_varint(data.len() as u64, out); out.extend_from_slice(data); }
fn read_ld<'a>(b: &'a [u8], pos: &mut usize) -> Option<&'a [u8]> { let l = read_varint(b, pos)? as usize; let e = pos.checked_add(l).filter(|&e| e <= b.len())?; let sl = &b[*pos..e]; *pos = e; Some(sl) }
fn skip_wire(b: &[u8], wt: u8, pos: &mut usize) -> bool {
    match wt { 0 => read_varint(b, pos).is_some(), 1 if *pos + 8 <= b.len() => { *pos += 8; true } 2 => read_ld(b, pos).is_some(), 5 if *pos + 4 <= b.len() => { *pos += 4; true } _ => false }
}
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let (era, m_adj) = (y.div_euclid(400), u64::from(if m > 2 { m - 3 } else { m + 9 }));
    let yoe = (y - era * 400) as u64;
    era * 146_097 + (yoe * 365 + yoe / 4 - yoe / 100 + (153 * m_adj + 2) / 5 + u64::from(d) - 1) as i64 - 719_468
}
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468; let era = z.div_euclid(146_097); let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    (yoe as i64 + era * 400 + i64::from(m <= 2), m as u32, d as u32)
}
fn parse_frac_nanos(frac: &str) -> Result<i32, ApiForgeError> {
    if frac.is_empty() || !frac.bytes().all(|b| b.is_ascii_digit()) { return Err(ApiForgeError::InvalidInput(format!("invalid fractional seconds: {frac}"))); }
    let mut pad = [b'0'; 9];
    for (dst, &b) in pad.iter_mut().zip(frac.as_bytes().iter().take(9)) { *dst = b; }
    std::str::from_utf8(&pad).ok().and_then(|s| s.parse().ok()).ok_or_else(|| ApiForgeError::InvalidInput("invalid nanos".into()))
}
pub fn parse_rfc3339(raw: &str) -> Result<(i64, i32), ApiForgeError> {
    let (s, b) = (raw.trim(), raw.trim().as_bytes());
    if !b.is_ascii() || b.len() < 20 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' || b[16] != b':' {
        return Err(ApiForgeError::InvalidInput(format!("invalid RFC 3339 timestamp: {raw}")));
    }
    let pu = |r: &str| r.parse::<u32>().map_err(|_| ApiForgeError::InvalidInput(format!("invalid timestamp: {raw}")));
    let (yr, mo, dy) = (s[0..4].parse::<i64>().map_err(|_| ApiForgeError::InvalidInput(format!("invalid year: {raw}")))?, pu(&s[5..7])?, pu(&s[8..10])?);
    let (hh, mm, ss) = (pu(&s[11..13])?, pu(&s[14..16])?, pu(&s[17..19])?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&dy) || hh > 23 || mm > 59 || ss > 60 { return Err(ApiForgeError::InvalidInput(format!("timestamp out of range: {raw}"))); }
    let mut rest = &s[19..];
    let nanos = if let Some(ad) = rest.strip_prefix('.') { let end = ad.find(|c: char| !c.is_ascii_digit()).unwrap_or(ad.len()); rest = &ad[end..]; parse_frac_nanos(&ad[..end])? } else { 0 };
    let tz: i64 = if matches!(rest, "Z" | "z") { 0 } else if (rest.starts_with('+') || rest.starts_with('-')) && rest.len() == 6 && rest.as_bytes()[3] == b':' {
        (if rest.starts_with('-') { -1 } else { 1 }) * (i64::from(pu(&rest[1..3])?) * 3600 + i64::from(pu(&rest[4..6])?) * 60)
    } else { return Err(ApiForgeError::InvalidInput(format!("invalid timestamp timezone: {raw}"))); };
    Ok((days_from_civil(yr, mo, dy) * 86_400 + i64::from(hh) * 3600 + i64::from(mm) * 60 + i64::from(ss) - tz, nanos))
}
pub fn format_rfc3339(secs: i64, nanos: i32) -> String {
    let total = secs.saturating_add(i64::from(nanos.div_euclid(1_000_000_000)));
    let (n, (y, m, d), tod) = (nanos.rem_euclid(1_000_000_000), civil_from_days(total.div_euclid(86_400)), total.rem_euclid(86_400) as u32);
    let (hh, mm, ss) = (tod / 3600, (tod % 3600) / 60, tod % 60);
    if n == 0 { format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z") }
    else { format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{}Z", format!("{n:09}").trim_end_matches('0')) }
}
fn parse_duration(raw: &str) -> Result<(i64, i32), ApiForgeError> {
    let body = raw.trim().strip_suffix(['s', 'S']).ok_or_else(|| ApiForgeError::InvalidInput(format!("duration must end with 's': {raw}")))?;
    let (neg, body) = match body.strip_prefix('-') { Some(r) => (true, r), None => (false, body.strip_prefix('+').unwrap_or(body)) };
    let (ss, fs) = match body.split_once('.') { Some((a, b)) => (a, Some(b)), None => (body, None) };
    let secs = ss.parse::<i64>().map_err(|_| ApiForgeError::InvalidInput(format!("invalid duration: {raw}")))?;
    let nanos = match fs { Some(f) => parse_frac_nanos(f)?, None => 0 };
    Ok(if neg { (-secs, -nanos) } else { (secs, nanos) })
}
fn format_duration(secs: i64, nanos: i32) -> String {
    let (sign, s, n) = (if secs < 0 || nanos < 0 { "-" } else { "" }, secs.unsigned_abs(), nanos.unsigned_abs());
    if n == 0 { format!("{sign}{s}s") } else { format!("{sign}{s}.{}s", format!("{n:09}").trim_end_matches('0')) }
}
fn encode_sec_nanos(s: i64, n: i32) -> Vec<u8> {
    let mut out = Vec::with_capacity(16);
    if s != 0 { write_varint(1 << 3, &mut out); write_varint(s as u64, &mut out); }
    if n != 0 { write_varint(2 << 3, &mut out); write_varint(n as u64, &mut out); }
    out
}
fn decode_sec_nanos(bytes: &[u8]) -> (i64, i32) {
    let (mut secs, mut nanos, mut pos) = (0i64, 0i32, 0usize);
    while pos < bytes.len() {
        let Some(tag) = read_varint(bytes, &mut pos) else { break };
        match ((tag >> 3) as u32, (tag & 7) as u8) {
            (1, 0) => if let Some(v) = read_varint(bytes, &mut pos) { secs = v as i64; } else { break },
            (2, 0) => if let Some(v) = read_varint(bytes, &mut pos) { nanos = v as i32; } else { break },
            (_, wt) => if !skip_wire(bytes, wt, &mut pos) { break },
        }
    }
    (secs, nanos)
}
fn encode_val(v: &Value, depth: u8) -> Result<Vec<u8>, ApiForgeError> {
    if depth >= MAX_WKT_DEPTH { return Err(ApiForgeError::InvalidInput("protobuf Value nesting limit exceeded".into())); }
    let mut out = Vec::new();
    match v {
        Value::Null => { write_varint(1 << 3, &mut out); write_varint(0, &mut out); }
        Value::Number(n) => { write_varint((2 << 3) | 1, &mut out); out.extend_from_slice(&n.as_f64().unwrap_or(0.0).to_le_bytes()); }
        Value::String(s) => write_ld(3, s.as_bytes(), &mut out),
        Value::Bool(b) => { write_varint(4 << 3, &mut out); write_varint(u64::from(*b), &mut out); }
        Value::Object(m) => write_ld(5, &encode_struct(m, depth + 1)?, &mut out),
        Value::Array(a) => write_ld(6, &encode_list(a, depth + 1)?, &mut out),
    }
    Ok(out)
}
fn encode_struct(map: &Map<String, Value>, d: u8) -> Result<Vec<u8>, ApiForgeError> {
    let mut out = Vec::new();
    for (k, v) in map { let mut e = Vec::new(); write_ld(1, k.as_bytes(), &mut e); write_ld(2, &encode_val(v, d + 1)?, &mut e); write_ld(1, &e, &mut out); }
    Ok(out)
}
fn encode_list(items: &[Value], d: u8) -> Result<Vec<u8>, ApiForgeError> {
    let mut out = Vec::new();
    for item in items { write_ld(1, &encode_val(item, d + 1)?, &mut out); }
    Ok(out)
}
fn decode_val(bytes: &[u8], d: u8) -> Value {
    if d >= MAX_WKT_DEPTH { return Value::Null; }
    let mut pos = 0usize;
    while pos < bytes.len() {
        let Some(tag) = read_varint(bytes, &mut pos) else { break };
        match ((tag >> 3) as u32, (tag & 7) as u8) {
            (1, 0) => { let _ = read_varint(bytes, &mut pos); return Value::Null; }
            (2, 1) if pos + 8 <= bytes.len() => {
                let n = f64::from_le_bytes(bytes[pos..pos + 8].try_into().unwrap_or([0; 8]));
                if n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_992.0 { return Value::from(n as i64); }
                return Number::from_f64(n).map(Value::Number).unwrap_or(Value::Null);
            }
            (3, 2) => return read_ld(bytes, &mut pos).map(|s| Value::String(String::from_utf8_lossy(s).into_owned())).unwrap_or(Value::Null),
            (4, 0) => return Value::Bool(read_varint(bytes, &mut pos).unwrap_or(0) != 0),
            (5, 2) => return read_ld(bytes, &mut pos).map(|s| decode_struct(s, d + 1)).unwrap_or(Value::Null),
            (6, 2) => return read_ld(bytes, &mut pos).map(|s| decode_list(s, d + 1)).unwrap_or(Value::Null),
            (_, wt) => if !skip_wire(bytes, wt, &mut pos) { break },
        }
    }
    Value::Null
}
fn decode_struct(bytes: &[u8], d: u8) -> Value {
    let (mut map, mut pos) = (Map::new(), 0usize);
    while pos < bytes.len() {
        let Some(tag) = read_varint(bytes, &mut pos) else { break };
        if (tag >> 3) == 1 && (tag & 7) == 2 {
            let Some(entry) = read_ld(bytes, &mut pos) else { break };
            let (mut k, mut v, mut ep) = (String::new(), Value::Null, 0usize);
            while ep < entry.len() {
                let Some(et) = read_varint(entry, &mut ep) else { break };
                if (et & 7) != 2 { break; }
                let Some(sl) = read_ld(entry, &mut ep) else { break };
                if (et >> 3) == 1 { k = String::from_utf8_lossy(sl).into_owned(); } else if (et >> 3) == 2 { v = decode_val(sl, d + 1); }
            }
            map.insert(k, v);
        } else if !skip_wire(bytes, (tag & 7) as u8, &mut pos) { break; }
    }
    Value::Object(map)
}
fn decode_list(bytes: &[u8], d: u8) -> Value {
    let (mut items, mut pos) = (Vec::new(), 0usize);
    while pos < bytes.len() {
        let Some(tag) = read_varint(bytes, &mut pos) else { break };
        if (tag >> 3) == 1 && (tag & 7) == 2 { if let Some(sl) = read_ld(bytes, &mut pos) { items.push(decode_val(sl, d + 1)); } else { break; } }
        else if !skip_wire(bytes, (tag & 7) as u8, &mut pos) { break; }
    }
    Value::Array(items)
}

/// Encodes a JSON value into Protobuf wire bytes for a `google.protobuf.*` Well-Known Type.
pub fn encode_wkt(ft: &str, v: &Value) -> Result<Vec<u8>, ApiForgeError> {
    let wkt = canonical_wkt(ft).ok_or_else(|| ApiForgeError::InvalidInput(format!("unsupported WKT: {ft}")))?;
    let u = v.as_object().and_then(|o| (o.len() == 1).then(|| o.get("value")).flatten()).unwrap_or(v);
    let mut out = Vec::new();
    match wkt {
        "google.protobuf.Timestamp" => { let (s, n) = match v { Value::String(r) => parse_rfc3339(r)?, Value::Object(o) => (o.get("seconds").and_then(Value::as_i64).unwrap_or(0), o.get("nanos").and_then(Value::as_i64).unwrap_or(0) as i32), _ => return Err(ApiForgeError::InvalidInput("Timestamp expects RFC 3339 string or {seconds, nanos}".into())) }; return Ok(encode_sec_nanos(s, n)); }
        "google.protobuf.Duration" => { let (s, n) = match v { Value::String(r) => parse_duration(r)?, Value::Object(o) => (o.get("seconds").and_then(Value::as_i64).unwrap_or(0), o.get("nanos").and_then(Value::as_i64).unwrap_or(0) as i32), _ => return Err(ApiForgeError::InvalidInput("Duration expects '<secs>s' string or {seconds, nanos}".into())) }; return Ok(encode_sec_nanos(s, n)); }
        "google.protobuf.Struct" => return encode_struct(v.as_object().ok_or_else(|| ApiForgeError::InvalidInput("Struct expects JSON object".into()))?, 0),
        "google.protobuf.Value" => return encode_val(v, 0),
        "google.protobuf.ListValue" => return encode_list(v.as_array().ok_or_else(|| ApiForgeError::InvalidInput("ListValue expects JSON array".into()))?, 0),
        "google.protobuf.Empty" => return Ok(Vec::new()),
        "google.protobuf.StringValue" => { let s = u.as_str().map(str::to_string).unwrap_or_else(|| u.to_string()); if !s.is_empty() { write_ld(1, s.as_bytes(), &mut out); } }
        "google.protobuf.Int64Value" | "google.protobuf.Int32Value" => { let n = u.as_i64().or_else(|| u.as_str().and_then(|s| s.parse().ok())).unwrap_or(0); if n != 0 { write_varint(1 << 3, &mut out); write_varint(n as u64, &mut out); } }
        "google.protobuf.UInt64Value" | "google.protobuf.UInt32Value" => { let n = u.as_u64().or_else(|| u.as_str().and_then(|s| s.parse().ok())).unwrap_or(0); if n != 0 { write_varint(1 << 3, &mut out); write_varint(n, &mut out); } }
        "google.protobuf.BoolValue" => if u.as_bool().unwrap_or(false) { write_varint(1 << 3, &mut out); write_varint(1, &mut out); },
        "google.protobuf.DoubleValue" => { let n = u.as_f64().unwrap_or(0.0); if n != 0.0 { write_varint((1 << 3) | 1, &mut out); out.extend_from_slice(&n.to_le_bytes()); } }
        "google.protobuf.FloatValue" => { let n = u.as_f64().unwrap_or(0.0) as f32; if n != 0.0 { write_varint((1 << 3) | 5, &mut out); out.extend_from_slice(&n.to_le_bytes()); } }
        "google.protobuf.BytesValue" => { let raw = u.as_str().map(|s| b64_dec(s).unwrap_or_else(|| s.as_bytes().to_vec())).or_else(|| u.as_array().map(|a| a.iter().filter_map(|x| x.as_u64().map(|b| b as u8)).collect())).unwrap_or_default(); if !raw.is_empty() { write_ld(1, &raw, &mut out); } }
        _ => {}
    }
    Ok(out)
}

/// Decodes Protobuf wire bytes of a `google.protobuf.*` Well-Known Type into canonical JSON.
pub fn decode_wkt(ft: &str, bytes: &[u8]) -> Value {
    let Some(wkt) = canonical_wkt(ft) else { return Value::Null; };
    match wkt {
        "google.protobuf.Timestamp" => { let (s, n) = decode_sec_nanos(bytes); Value::String(format_rfc3339(s, n)) }
        "google.protobuf.Duration" => { let (s, n) = decode_sec_nanos(bytes); Value::String(format_duration(s, n)) }
        "google.protobuf.Struct" => decode_struct(bytes, 0),
        "google.protobuf.Value" => decode_val(bytes, 0),
        "google.protobuf.ListValue" => decode_list(bytes, 0),
        "google.protobuf.Empty" => Value::Object(Map::new()),
        _ => {
            let mut pos = 0usize;
            if let Some(tag) = read_varint(bytes, &mut pos) {
                match (wkt, (tag >> 3) as u32, (tag & 7) as u8) {
                    ("google.protobuf.StringValue", 1, 2) => if let Some(s) = read_ld(bytes, &mut pos) { return Value::String(String::from_utf8_lossy(s).into_owned()); },
                    ("google.protobuf.BytesValue", 1, 2) => if let Some(s) = read_ld(bytes, &mut pos) { return Value::String(b64_enc(s)); },
                    ("google.protobuf.Int64Value", 1, 0) => if let Some(v) = read_varint(bytes, &mut pos) { return Value::from(v as i64); },
                    ("google.protobuf.Int32Value", 1, 0) => if let Some(v) = read_varint(bytes, &mut pos) { return Value::from(v as i32); },
                    ("google.protobuf.UInt64Value", 1, 0) => if let Some(v) = read_varint(bytes, &mut pos) { return Value::from(v); },
                    ("google.protobuf.UInt32Value", 1, 0) => if let Some(v) = read_varint(bytes, &mut pos) { return Value::from(v as u32); },
                    ("google.protobuf.BoolValue", 1, 0) => if let Some(v) = read_varint(bytes, &mut pos) { return Value::Bool(v != 0); },
                    ("google.protobuf.DoubleValue", 1, 1) if pos + 8 <= bytes.len() => return Number::from_f64(f64::from_le_bytes(bytes[pos..pos + 8].try_into().unwrap_or([0; 8]))).map(Value::Number).unwrap_or(Value::Null),
                    ("google.protobuf.FloatValue", 1, 5) if pos + 4 <= bytes.len() => return Number::from_f64(f64::from(f32::from_le_bytes(bytes[pos..pos + 4].try_into().unwrap_or([0; 4])))).map(Value::Number).unwrap_or(Value::Null),
                    _ => {}
                }
            }
            match wkt { "google.protobuf.StringValue" | "google.protobuf.BytesValue" => Value::String(String::new()), "google.protobuf.BoolValue" => Value::Bool(false), "google.protobuf.DoubleValue" | "google.protobuf.FloatValue" => Value::from(0.0), _ => Value::from(0) }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn roundtrips_timestamp_duration_struct_value_list_and_wrappers() {
        let ts = encode_wkt("google.protobuf.Timestamp", &json!("2025-03-15T18:30:45.25+08:00")).expect("ts");
        assert_eq!(decode_wkt("google.protobuf.Timestamp", &ts), json!("2025-03-15T10:30:45.25Z"));
        assert_eq!(decode_wkt("Timestamp", &encode_wkt("Timestamp", &json!({"seconds": 0, "nanos": 0})).expect("ep")), json!("1970-01-01T00:00:00Z"));
        assert_eq!(decode_wkt("google.protobuf.Duration", &encode_wkt("google.protobuf.Duration", &json!("-1.5s")).expect("d")), json!("-1.5s"));
        let st = json!({"name":"ApiForge","count":7,"pi":3.5,"ok":true,"nil":null,"tags":["h3",2]});
        assert_eq!(decode_wkt("google.protobuf.Struct", &encode_wkt("google.protobuf.Struct", &st).expect("st")), st);
        assert_eq!(decode_wkt("google.protobuf.ListValue", &encode_wkt("google.protobuf.ListValue", &json!([1,"a",false])).expect("lv")), json!([1,"a",false]));
        for (ty, v) in [("StringValue", json!("hi")), ("Int64Value", json!(-99)), ("Int32Value", json!(42)), ("BoolValue", json!(true)), ("DoubleValue", json!(2.25)), ("BytesValue", json!("aGVsbG8="))] {
            assert_eq!(decode_wkt(ty, &encode_wkt(ty, &v).expect(ty)), v);
        }
        assert_eq!(parse_map_type("map<string, .demo.User>"), Some(("string", "demo.User")));
    }
}
