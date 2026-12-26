use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};
use crate::error::ApiForgeError;
use crate::net::{proto_any, proto_wkt};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProtoField { pub number: u32, pub name: String, pub field_type: String, pub repeated: bool }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProtoMessage { pub name: String, pub fields: Vec<ProtoField> }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProtoMethod { pub name: String, pub input_type: String, pub output_type: String, pub client_streaming: bool, pub server_streaming: bool }
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProtoService { pub name: String, pub methods: Vec<ProtoMethod> }
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProtoSchema { pub package: String, pub services: Vec<ProtoService>, pub messages: Vec<ProtoMessage> }

impl ProtoSchema {
    pub fn find_message(&self, name: &str) -> Option<&ProtoMessage> {
        let t = name.trim().trim_start_matches('.');
        let s = t.rsplit('.').next().unwrap_or(t);
        self.messages.iter().find(|m| m.name == t).or_else(|| self.messages.iter().find(|m| m.name.rsplit('.').next() == Some(s)))
    }
}
fn strip_comments(src: &str) -> String {
    let (b, mut out, mut i) = (src.as_bytes(), String::with_capacity(src.len()), 0);
    while i < b.len() {
        if i + 1 < b.len() && b[i] == b'/' && b[i + 1] == b'/' { i += 2; while i < b.len() && b[i] != b'\n' { i += 1; } }
        else if i + 1 < b.len() && b[i] == b'/' && b[i + 1] == b'*' { i += 2; while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') { i += 1; } i = (i + 2).min(b.len()); out.push(' '); }
        else { out.push(b[i] as char); i += 1; }
    }
    out
}
fn match_brace(s: &str, open: usize) -> usize {
    let mut depth = 0usize;
    for (off, ch) in s[open..].char_indices() {
        if ch == '{' { depth += 1; } else if ch == '}' { depth = depth.saturating_sub(1); if depth == 0 { return open + off; } }
    }
    s.len()
}
fn starts_kw(s: &str, kw: &str) -> bool { s.strip_prefix(kw).is_some_and(|r| r.starts_with(|c: char| c.is_whitespace())) }
fn parse_field(raw: &str) -> Option<ProtoField> {
    let s = raw.trim();
    if s.is_empty() || s.starts_with("reserved ") || s.starts_with("option ") || s.starts_with("extensions ") { return None; }
    let (lhs, rhs) = s.split_once('=')?;
    let number: u32 = rhs.split(['[', ';', ' ', '\t', '\r', '\n']).find(|p| !p.is_empty())?.parse().ok()?;
    let lhs = lhs.trim();
    if lhs.starts_with("map<") || starts_kw(lhs, "map") {
        let (types_part, name_part) = lhs.split_once('<')?.1.rsplit_once('>')?;
        let (kt, vt) = types_part.split_once(',')?;
        return Some(ProtoField { number, name: name_part.trim().into(), field_type: format!("map<{},{}>", kt.trim(), vt.trim().trim_start_matches('.')), repeated: true });
    }
    let parts: Vec<&str> = lhs.split_whitespace().collect();
    let (repeated, ti, ni) = match parts.as_slice() { ["repeated", _, _] => (true, 1, 2), ["optional" | "required", _, _] => (false, 1, 2), [_, _] => (false, 0, 1), _ => return None };
    Some(ProtoField { number, name: parts[ni].into(), field_type: parts[ti].trim_start_matches('.').into(), repeated })
}
fn parse_msg_body(prefix: &str, body: &str, out: &mut Vec<ProtoMessage>) {
    let (mut fields, mut pos) = (Vec::new(), 0);
    while pos < body.len() {
        let rest = body[pos..].trim_start(); pos = body.len() - rest.len();
        if rest.is_empty() { break; }
        if starts_kw(rest, "message") || starts_kw(rest, "enum") || starts_kw(rest, "oneof") {
            if let Some(rel) = rest.find('{') {
                let (hdr, open) = (rest[..rel].trim(), pos + rel);
                let close = match_brace(body, open);
                let inner = &body[open + 1..close];
                if let Some(sub) = hdr.strip_prefix("message").map(str::trim) {
                    parse_msg_body(&if prefix.is_empty() { sub.into() } else { format!("{prefix}.{sub}") }, inner, out);
                } else if starts_kw(hdr, "oneof") {
                    for stmt in inner.split(';') { if let Some(f) = parse_field(stmt) { fields.push(f); } }
                }
                pos = (close + 1).min(body.len()); continue;
            }
        }
        if let Some(semi) = rest.find(';') { if let Some(f) = parse_field(&rest[..semi]) { fields.push(f); } pos += semi + 1; } else { break; }
    }
    if !prefix.is_empty() { out.push(ProtoMessage { name: prefix.into(), fields }); }
}
pub fn parse_proto_schema(src: &str) -> ProtoSchema {
    let clean = strip_comments(src);
    let mut schema = ProtoSchema::default();
    if let Ok(re) = regex::Regex::new(r"(?m)\bpackage\s+([A-Za-z0-9_.]+)\s*;") {
        if let Some(cap) = re.captures(&clean) { schema.package = cap[1].into(); }
    }
    let rpc_re = regex::Regex::new(r"rpc\s+([A-Za-z0-9_]+)\s*\(([^)]+)\)\s*returns\s*\(([^)]+)\)").ok();
    let parse_io = |s: &str| match s.trim().strip_prefix("stream ") {
        Some(r) => (r.trim().trim_start_matches('.').to_string(), true), None => (s.trim().trim_start_matches('.').to_string(), false),
    };
    let mut pos = 0;
    while pos < clean.len() {
        let rest = clean[pos..].trim_start(); pos = clean.len() - rest.len();
        if rest.is_empty() { break; }
        if starts_kw(rest, "service") || starts_kw(rest, "message") || starts_kw(rest, "enum") {
            if let Some(rel) = rest.find('{') {
                let (hdr, open) = (rest[..rel].trim(), pos + rel);
                let close = match_brace(&clean, open);
                let body = &clean[open + 1..close];
                if let Some(name) = hdr.strip_prefix("service").map(str::trim) {
                    let methods = rpc_re.as_ref().map(|re| re.captures_iter(body).map(|c| {
                        let ((input_type, client_streaming), (output_type, server_streaming)) = (parse_io(&c[2]), parse_io(&c[3]));
                        ProtoMethod { name: c[1].into(), input_type, output_type, client_streaming, server_streaming }
                    }).collect()).unwrap_or_default();
                    schema.services.push(ProtoService { name: name.into(), methods });
                } else if let Some(name) = hdr.strip_prefix("message").map(str::trim) { parse_msg_body(name, body, &mut schema.messages); }
                pos = (close + 1).min(clean.len()); continue;
            }
        }
        if let Some(semi) = rest.find(';') { pos += semi + 1; } else { break; }
    }
    schema
}
pub(crate) fn write_varint(mut v: u64, out: &mut Vec<u8>) {
    loop { let b = (v & 0x7f) as u8; v >>= 7; out.push(if v != 0 { b | 0x80 } else { b }); if v == 0 { break; } }
}
pub(crate) fn read_varint(bytes: &[u8], pos: &mut usize) -> Option<u64> {
    let (mut res, mut shift) = (0u64, 0u32);
    while *pos < bytes.len() && shift < 64 {
        let b = bytes[*pos]; *pos += 1; res |= u64::from(b & 0x7f) << shift;
        if (b & 0x80) == 0 { return Some(res); }
        shift += 7;
    }
    None
}
pub(crate) fn b64_enc(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (if c.len() > 1 { u32::from(c[1]) << 8 } else { 0 }) | (if c.len() > 2 { u32::from(c[2]) } else { 0 });
        out.push(T[((n >> 18) & 63) as usize] as char); out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if c.len() > 1 { T[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if c.len() > 2 { T[(n & 63) as usize] as char } else { '=' });
    }
    out
}
pub(crate) fn b64_dec(s: &str) -> Option<Vec<u8>> {
    let (mut out, mut buf, mut bits) = (Vec::with_capacity(s.len() * 3 / 4), 0u32, 0u8);
    for b in s.bytes() {
        if b == b'=' || b.is_ascii_whitespace() { continue; }
        let v = match b { b'A'..=b'Z' => b - b'A', b'a'..=b'z' => b - b'a' + 26, b'0'..=b'9' => b - b'0' + 52, b'+' | b'-' => 62, b'/' | b'_' => 63, _ => return None };
        buf = (buf << 6) | u32::from(v); bits += 6;
        if bits >= 8 { bits -= 8; out.push(((buf >> bits) & 0xff) as u8); }
    }
    Some(out)
}
fn snake_to_camel(s: &str) -> String {
    let (mut out, mut up) = (String::with_capacity(s.len()), false);
    for ch in s.chars() { if ch == '_' { up = true; } else if up { out.push(ch.to_ascii_uppercase()); up = false; } else { out.push(ch); } }
    out
}
fn is_effective_wkt(schema: Option<&ProtoSchema>, ft: &str) -> bool {
    proto_wkt::is_wkt_type(ft) && (ft.trim_start_matches('.').starts_with("google.protobuf.") || schema.is_none_or(|s| s.find_message(ft).is_none()))
}
fn write_ld_bytes(num: u32, data: &[u8], out: &mut Vec<u8>) {
    write_varint((u64::from(num) << 3) | 2, out); write_varint(data.len() as u64, out); out.extend_from_slice(data);
}
fn encode_field(schema: &ProtoSchema, f: &ProtoField, v: &Value, out: &mut Vec<u8>) -> Result<(), ApiForgeError> {
    if v.is_null() { return Ok(()); }
    let tag = |wt: u64| (u64::from(f.number) << 3) | wt;
    let as_i = || v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0);
    let as_u = || v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())).unwrap_or(0);
    match f.field_type.as_str() {
        "int32" | "int64" => { write_varint(tag(0), out); write_varint(as_i() as u64, out); }
        "uint32" | "uint64" => { write_varint(tag(0), out); write_varint(as_u(), out); }
        "sint32" => { let n = as_i() as i32; write_varint(tag(0), out); write_varint(u64::from(((n << 1) ^ (n >> 31)) as u32), out); }
        "sint64" => { let n = as_i(); write_varint(tag(0), out); write_varint(((n << 1) ^ (n >> 63)) as u64, out); }
        "bool" => { write_varint(tag(0), out); write_varint(u64::from(v.as_bool().unwrap_or(false)), out); }
        "double" => { write_varint(tag(1), out); out.extend_from_slice(&v.as_f64().unwrap_or(0.0).to_le_bytes()); }
        "fixed64" => { write_varint(tag(1), out); out.extend_from_slice(&as_u().to_le_bytes()); }
        "sfixed64" => { write_varint(tag(1), out); out.extend_from_slice(&as_i().to_le_bytes()); }
        "float" => { write_varint(tag(5), out); out.extend_from_slice(&(v.as_f64().unwrap_or(0.0) as f32).to_le_bytes()); }
        "fixed32" => { write_varint(tag(5), out); out.extend_from_slice(&(as_u() as u32).to_le_bytes()); }
        "sfixed32" => { write_varint(tag(5), out); out.extend_from_slice(&(as_i() as i32).to_le_bytes()); }
        "string" => { let s = v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()); write_ld_bytes(f.number, s.as_bytes(), out); }
        "bytes" => { let raw = v.as_str().map(|s| b64_dec(s).unwrap_or_else(|| s.as_bytes().to_vec())).or_else(|| v.as_array().map(|a| a.iter().filter_map(|x| x.as_u64().map(|n| n as u8)).collect())).unwrap_or_default(); write_ld_bytes(f.number, &raw, out); }
        other if proto_any::is_any_type(other) => if let Some(obj) = v.as_object() { write_ld_bytes(f.number, &proto_any::pack_protobuf_any(obj, Some(schema))?, out); },
        other if is_effective_wkt(Some(schema), other) => write_ld_bytes(f.number, &proto_wkt::encode_wkt(other, v)?, out),
        other => if schema.find_message(other).is_some() { write_ld_bytes(f.number, &encode_json_to_proto(schema, other, v)?, out); }
            else if let Some(n) = v.as_i64() { write_varint(tag(0), out); write_varint(n as u64, out); }
            else if let Some(s) = v.as_str() { write_ld_bytes(f.number, s.as_bytes(), out); }
    }
    Ok(())
}
fn encode_map(schema: &ProtoSchema, num: u32, kt: &str, vt: &str, val: &Value, out: &mut Vec<u8>) -> Result<(), ApiForgeError> {
    let kf = ProtoField { number: 1, name: "key".into(), field_type: kt.into(), repeated: false };
    let vf = ProtoField { number: 2, name: "value".into(), field_type: vt.into(), repeated: false };
    let mut put = |kv: &Value, vv: &Value| -> Result<(), ApiForgeError> {
        let mut entry = Vec::new();
        encode_field(schema, &kf, kv, &mut entry)?; encode_field(schema, &vf, vv, &mut entry)?;
        write_ld_bytes(num, &entry, out); Ok(())
    };
    if let Some(obj) = val.as_object() { for (k, v) in obj { put(&proto_wkt::map_key_to_json(kt, k), v)?; } }
    else if let Some(arr) = val.as_array() { for item in arr { if let Some(eo) = item.as_object() { put(eo.get("key").unwrap_or(&Value::Null), eo.get("value").unwrap_or(&Value::Null))?; } } }
    Ok(())
}
pub fn encode_json_to_proto(schema: &ProtoSchema, msg_name: &str, json_val: &Value) -> Result<Vec<u8>, ApiForgeError> {
    if is_effective_wkt(Some(schema), msg_name) { return proto_wkt::encode_wkt(msg_name, json_val); }
    let msg = schema.find_message(msg_name).ok_or_else(|| ApiForgeError::InvalidInput(format!("proto message not found: {msg_name}")))?;
    let obj = json_val.as_object().ok_or_else(|| ApiForgeError::InvalidInput("protobuf body must be a JSON object".into()))?;
    let mut out = Vec::new();
    for f in &msg.fields {
        let Some(val) = obj.get(&f.name).or_else(|| obj.get(&snake_to_camel(&f.name))) else { continue };
        if let Some((kt, vt)) = proto_wkt::parse_map_type(&f.field_type) { encode_map(schema, f.number, kt, vt, val, &mut out)?; continue; }
        if f.repeated { if let Some(items) = val.as_array() { for item in items { encode_field(schema, f, item, &mut out)?; } continue; } }
        encode_field(schema, f, val, &mut out)?;
    }
    Ok(out)
}
fn push_val(map: &mut Map<String, Value>, key: String, val: Value, force_arr: bool) {
    if let Some(ex) = map.get_mut(&key) {
        if let Value::Array(arr) = ex { arr.push(val); } else {
            let prev = std::mem::replace(ex, Value::Array(Vec::new()));
            if let Value::Array(arr) = ex { arr.push(prev); arr.push(val); }
        }
    } else if force_arr { map.insert(key, Value::Array(vec![val])); } else { map.insert(key, val); }
}
fn dec_varint(v: u64, ft: Option<&str>) -> Value {
    match ft { Some("bool") => Value::Bool(v != 0), Some("int32") => Value::from(v as i32), Some("int64") => Value::from(v as i64), Some("sint32") => { let u = v as u32; Value::from(((u >> 1) as i32) ^ -((u & 1) as i32)) } Some("sint64") => Value::from(((v >> 1) as i64) ^ -((v & 1) as i64)), _ => Value::from(v) }
}
fn dec_fixed32(b: [u8; 4], ft: Option<&str>) -> Value {
    match ft { Some("float") => Number::from_f64(f64::from(f32::from_le_bytes(b))).map(Value::Number).unwrap_or(Value::Null), Some("sfixed32") => Value::from(i32::from_le_bytes(b)), _ => Value::from(u32::from_le_bytes(b)) }
}
fn dec_fixed64(b: [u8; 8], ft: Option<&str>) -> Value {
    match ft { Some("double") => Number::from_f64(f64::from_le_bytes(b)).map(Value::Number).unwrap_or(Value::Null), Some("sfixed64") => Value::from(i64::from_le_bytes(b)), _ => Value::from(u64::from_le_bytes(b)) }
}
fn decode_packed(sl: &[u8], ft: &str) -> Option<Vec<Value>> {
    let (mut vals, mut pos) = (Vec::new(), 0);
    match ft {
        "int32" | "int64" | "uint32" | "uint64" | "sint32" | "sint64" | "bool" => while pos < sl.len() { vals.push(dec_varint(read_varint(sl, &mut pos)?, Some(ft))); },
        "fixed32" | "sfixed32" | "float" if sl.len().is_multiple_of(4) => for c in sl.as_chunks::<4>().0 { vals.push(dec_fixed32(*c, Some(ft))); },
        "fixed64" | "sfixed64" | "double" if sl.len().is_multiple_of(8) => for c in sl.as_chunks::<8>().0 { vals.push(dec_fixed64(*c, Some(ft))); },
        _ => return None,
    }
    Some(vals)
}
fn decode_wire(bytes: &[u8], schema: Option<&ProtoSchema>, msg_name: Option<&str>, depth: u8) -> (Map<String, Value>, bool) {
    decode_wire_msg(bytes, schema, schema.and_then(|s| msg_name.and_then(|n| s.find_message(n))), depth)
}
fn decode_wire_msg(bytes: &[u8], schema: Option<&ProtoSchema>, msg: Option<&ProtoMessage>, depth: u8) -> (Map<String, Value>, bool) {
    let (mut map, mut pos) = (Map::new(), 0usize);
    while pos < bytes.len() {
        let Some(tag) = read_varint(bytes, &mut pos) else { return (map, false); };
        let (fnum, wt) = ((tag >> 3) as u32, (tag & 7) as u8);
        if fnum == 0 || fnum > 536_870_911 { return (map, false); }
        let field = msg.and_then(|m| m.fields.iter().find(|f| f.number == fnum));
        let key = field.map(|f| f.name.clone()).unwrap_or_else(|| format!("field_{fnum}"));
        let (ft, rep) = (field.map(|f| f.field_type.as_str()), field.is_some_and(|f| f.repeated));
        match wt {
            0 => { let Some(v) = read_varint(bytes, &mut pos) else { return (map, false); }; push_val(&mut map, key, dec_varint(v, ft), rep); }
            1 if pos + 8 <= bytes.len() => { let b: [u8; 8] = bytes[pos..pos + 8].try_into().unwrap_or([0; 8]); pos += 8; push_val(&mut map, key, dec_fixed64(b, ft), rep); }
            2 => {
                let Some(len) = read_varint(bytes, &mut pos).map(|n| n as usize) else { return (map, false); };
                if pos.saturating_add(len) > bytes.len() { return (map, false); }
                let sl = &bytes[pos..pos + len]; pos += len;
                if let Some((kt, vt)) = ft.and_then(proto_wkt::parse_map_type) {
                    if depth < 16 {
                        let em = ProtoMessage { name: String::new(), fields: vec![ProtoField { number: 1, name: "key".into(), field_type: kt.into(), repeated: false }, ProtoField { number: 2, name: "value".into(), field_type: vt.into(), repeated: false }] };
                        let (entry, _) = decode_wire_msg(sl, schema, Some(&em), depth + 1);
                        let mk = entry.get("key").map(proto_wkt::map_key_from_json).unwrap_or_default();
                        let mv = entry.get("value").cloned().unwrap_or_else(|| proto_wkt::default_scalar_value(vt));
                        if let Value::Object(mo) = map.entry(key).or_insert_with(|| Value::Object(Map::new())) { mo.insert(mk, mv); }
                    }
                    continue;
                }
                if rep { if let Some(packed) = ft.and_then(|t| decode_packed(sl, t)) { for item in packed { push_val(&mut map, key.clone(), item, true); } continue; } }
                let val = match ft {
                    Some("string") => Value::String(String::from_utf8_lossy(sl).into_owned()),
                    Some("bytes") => Value::String(b64_enc(sl)),
                    Some(other) if proto_any::is_any_type(other) && depth < 16 => proto_any::unpack_protobuf_any(sl, schema),
                    Some(other) if is_effective_wkt(schema, other) => proto_wkt::decode_wkt(other, sl),
                    Some(other) if schema.is_some_and(|s| s.find_message(other).is_some()) && depth < 16 => Value::Object(decode_wire(sl, schema, Some(other), depth + 1).0),
                    _ => decode_raw_ld(sl, depth),
                };
                push_val(&mut map, key, val, rep);
            }
            5 if pos + 4 <= bytes.len() => { let b: [u8; 4] = bytes[pos..pos + 4].try_into().unwrap_or([0; 4]); pos += 4; push_val(&mut map, key, dec_fixed32(b, ft), rep); }
            _ => return (map, false),
        }
    }
    (map, pos == bytes.len())
}
fn decode_raw_ld(sl: &[u8], depth: u8) -> Value {
    if !sl.is_empty() && depth < 8 && sl.iter().any(|&b| b < 0x20 && !matches!(b, b'\t' | b'\r' | b'\n')) {
        let (nested, ok) = decode_wire(sl, None, None, depth + 1);
        if ok && !nested.is_empty() { return Value::Object(nested); }
    }
    if let Ok(s) = std::str::from_utf8(sl) { if s.chars().all(|c| !c.is_control() || matches!(c, '\t' | '\r' | '\n')) { return Value::String(s.into()); } }
    Value::String(b64_enc(sl))
}
pub fn decode_proto_to_json(bytes: &[u8], schema: Option<&ProtoSchema>, msg_name: Option<&str>) -> Value {
    if let Some(n) = msg_name { if is_effective_wkt(schema, n) { return proto_wkt::decode_wkt(n, bytes); } }
    Value::Object(decode_wire(bytes, schema, msg_name, 0).0)
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_proto_roundtrips_json_map_oneof_wkt_and_schemaless() {
        let src = "syntax=\"proto3\"; package demo.v1; // svc\n service UserSvc { rpc Get(Req) returns (Req); rpc Stream(stream Req) returns (stream Req); } message Meta { string src = 1; int32 v = 2; } message Req { string name = 1; int32 age = 2; sint32 delta = 3; bool ok = 4; double score = 5; float ratio = 6; bytes raw = 7; Meta meta = 8; repeated string tags = 9; map<string, int32> counts = 10; oneof payload { string note = 11; int32 code = 12; } google.protobuf.Timestamp at = 13; google.protobuf.Duration ttl = 14; google.protobuf.Struct extra = 15; google.protobuf.StringValue alias = 16; }";
        let schema = parse_proto_schema(src);
        assert_eq!(schema.package, "demo.v1");
        assert!(schema.services[0].methods[1].client_streaming && schema.services[0].methods[1].server_streaming);
        let input = json!({"name":"Alice","age":31,"delta":-12,"ok":true,"score":98.5,"ratio":0.5,"raw":"aGVsbG8=","meta":{"src":"cli","v":2},"tags":["a","b"],"counts":{"x":3,"y":9},"note":"hello","at":"2025-05-01T12:00:00Z","ttl":"2.5s","extra":{"k":"v","n":1},"alias":"ali"});
        let wire = encode_json_to_proto(&schema, "Req", &input).expect("encode");
        let dec = decode_proto_to_json(&wire, Some(&schema), Some("Req"));
        assert_eq!((&dec["name"], &dec["delta"], &dec["ok"], &dec["meta"]["src"], &dec["tags"]), (&json!("Alice"), &json!(-12), &json!(true), &json!("cli"), &json!(["a", "b"])));
        assert_eq!((&dec["counts"]["x"], &dec["counts"]["y"], &dec["note"], &dec["at"], &dec["ttl"], &dec["extra"]["k"], &dec["alias"]), (&json!(3), &json!(9), &json!("hello"), &json!("2025-05-01T12:00:00Z"), &json!("2.5s"), &json!("v"), &json!("ali")));
        let raw = decode_proto_to_json(&wire, None, None);
        assert_eq!((&raw["field_1"], &raw["field_8"]["field_1"]), (&json!("Alice"), &json!("cli")));
    }
}
