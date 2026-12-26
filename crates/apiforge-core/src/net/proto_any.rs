use serde_json::{json, Map, Value};
use crate::error::ApiForgeError;
use crate::net::{aws_sigv4::hex_lower, proto_codec::{decode_proto_to_json, encode_json_to_proto, ProtoSchema}};

const MAX_EXPAND_DEPTH: u8 = 16;

/// Returns `true` when `field_type` refers to `google.protobuf.Any`.
pub fn is_any_type(field_type: &str) -> bool {
    matches!(field_type.trim().trim_start_matches('.'), "google.protobuf.Any" | "Any")
}

/// Strips `type.googleapis.com/` or any `<domain>/` prefix from an Any `type_url`.
pub fn resolve_any_type_name(type_url: &str) -> &str {
    type_url.trim().rsplit('/').next().unwrap_or("").trim_start_matches('.')
}

fn write_varint(mut v: u64, out: &mut Vec<u8>) {
    loop {
        let b = (v & 0x7f) as u8;
        v >>= 7;
        out.push(if v != 0 { b | 0x80 } else { b });
        if v == 0 { break; }
    }
}

fn read_varint(bytes: &[u8], pos: &mut usize) -> Option<u64> {
    let (mut res, mut shift) = (0u64, 0u32);
    while *pos < bytes.len() && shift < 64 {
        let b = bytes[*pos];
        *pos += 1;
        res |= u64::from(b & 0x7f) << shift;
        if (b & 0x80) == 0 { return Some(res); }
        shift += 7;
    }
    None
}

fn write_ld_field(field_num: u32, payload: &[u8], out: &mut Vec<u8>) {
    write_varint((u64::from(field_num) << 3) | 2, out);
    write_varint(payload.len() as u64, out);
    out.extend_from_slice(payload);
}

fn parse_any_wire(raw: &[u8]) -> (String, Vec<u8>) {
    let (mut type_url, mut value, mut pos) = (String::new(), Vec::new(), 0usize);
    while pos < raw.len() {
        let Some(tag) = read_varint(raw, &mut pos) else { break };
        match ((tag >> 3) as u32, (tag & 7) as u8) {
            (_, 0) => if read_varint(raw, &mut pos).is_none() { break },
            (_, 1) if pos.saturating_add(8) <= raw.len() => pos += 8,
            (fnum, 2) => {
                let Some(len) = read_varint(raw, &mut pos).and_then(|n| usize::try_from(n).ok()) else { break };
                let Some(end) = pos.checked_add(len).filter(|&e| e <= raw.len()) else { break };
                let sl = &raw[pos..end];
                pos = end;
                if fnum == 1 { type_url = String::from_utf8_lossy(sl).into_owned(); }
                else if fnum == 2 { value = sl.to_vec(); }
            }
            (_, 5) if pos.saturating_add(4) <= raw.len() => pos += 4,
            _ => break,
        }
    }
    (type_url, value)
}

fn decode_hex(raw: &str) -> Result<Vec<u8>, ApiForgeError> {
    let clean: String = raw.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    let hex = clean.strip_prefix("0x").or_else(|| clean.strip_prefix("0X")).unwrap_or(&clean);
    if !hex.len().is_multiple_of(2) {
        return Err(ApiForgeError::InvalidInput("rawHex must have even length".into()));
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    for pair in hex.as_bytes().as_chunks::<2>().0 {
        let s = std::str::from_utf8(pair).map_err(|_| ApiForgeError::InvalidInput("rawHex invalid UTF-8".into()))?;
        out.push(u8::from_str_radix(s, 16).map_err(|_| ApiForgeError::InvalidInput(format!("invalid hex byte: {s}")))?);
    }
    Ok(out)
}

fn decode_b64(s: &str) -> Option<Vec<u8>> {
    let (mut out, mut buf, mut bits) = (Vec::with_capacity(s.len() * 3 / 4), 0u32, 0u8);
    for b in s.bytes() {
        if b == b'=' || b.is_ascii_whitespace() { continue; }
        let v = match b {
            b'A'..=b'Z' => b - b'A', b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52, b'+' | b'-' => 62, b'/' | b'_' => 63,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 { bits -= 8; out.push(((buf >> bits) & 0xff) as u8); }
    }
    Some(out)
}

fn unpack_any_parts(type_url: String, value_bytes: &[u8], schema: Option<&ProtoSchema>, depth: u8) -> Value {
    let type_name = resolve_any_type_name(&type_url);
    if !type_name.is_empty() && crate::net::proto_wkt::is_wkt_type(type_name)
        && (type_name.starts_with("google.protobuf.") || schema.is_none_or(|s| s.find_message(type_name).is_none()))
    {
        return json!({ "@type": type_url, "value": crate::net::proto_wkt::decode_wkt(type_name, value_bytes) });
    }
    let resolved = if type_name.is_empty() { None } else { schema.and_then(|s| s.find_message(type_name).map(|m| (s, m))) };
    if let Some((sc, msg)) = resolved {
        let decoded = expand_any_rec(decode_proto_to_json(value_bytes, Some(sc), Some(&msg.name)), Some(sc), depth.saturating_add(1));
        return match decoded {
            Value::Object(mut map) => { map.insert("@type".into(), Value::String(type_url)); Value::Object(map) }
            other => json!({ "@type": type_url, "value": other }),
        };
    }
    json!({ "@type": type_url, "rawHex": hex_lower(value_bytes), "decodedUnknown": decode_proto_to_json(value_bytes, None, None) })
}

/// Unpacks raw `google.protobuf.Any` wire bytes into JSON with `@type` resolution.
pub fn unpack_protobuf_any(raw_any_bytes: &[u8], schema: Option<&ProtoSchema>) -> Value {
    let (type_url, value_bytes) = parse_any_wire(raw_any_bytes);
    unpack_any_parts(type_url, &value_bytes, schema, 0)
}

/// Packs a JSON object containing `@type` (or `type_url`/`typeUrl`) into `google.protobuf.Any` wire bytes.
pub fn pack_protobuf_any(json_obj: &Map<String, Value>, schema: Option<&ProtoSchema>) -> Result<Vec<u8>, ApiForgeError> {
    let type_url = json_obj.get("@type").or_else(|| json_obj.get("type_url")).or_else(|| json_obj.get("typeUrl"))
        .and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
        .ok_or_else(|| ApiForgeError::InvalidInput("Any object requires non-empty @type or type_url".into()))?;
    let value_bytes = if let Some(raw_hex) = json_obj.get("rawHex").or_else(|| json_obj.get("raw_hex")).and_then(Value::as_str) {
        decode_hex(raw_hex)?
    } else {
        let type_name = resolve_any_type_name(type_url);
        let target = if type_name.is_empty() { None } else { schema.and_then(|s| s.find_message(type_name).map(|m| (s, m))) };
        if !type_name.is_empty() && crate::net::proto_wkt::is_wkt_type(type_name)
            && (type_name.starts_with("google.protobuf.") || target.is_none())
        {
            let wkt_val = json_obj.get("value").cloned().unwrap_or_else(|| {
                Value::Object(json_obj.iter().filter(|(k, _)| !matches!(k.as_str(), "@type" | "type_url" | "typeUrl")).map(|(k, v)| (k.clone(), v.clone())).collect())
            });
            crate::net::proto_wkt::encode_wkt(type_name, &wkt_val)?
        } else if let Some((sc, msg)) = target {
            let inner: Map<String, Value> = json_obj.iter()
                .filter(|(k, _)| !matches!(k.as_str(), "@type" | "type_url" | "typeUrl" | "rawHex" | "raw_hex" | "decodedUnknown"))
                .map(|(k, v)| (k.clone(), v.clone())).collect();
            let has_value_field = msg.fields.iter().any(|f| f.name == "value");
            let inner_val = match (!has_value_field && inner.len() == 1, inner.get("value")) {
                (true, Some(Value::Object(nested))) => Value::Object(nested.clone()),
                _ => Value::Object(inner),
            };
            encode_json_to_proto(sc, &msg.name, &inner_val)?
        } else if let Some(b64) = json_obj.get("value").and_then(Value::as_str) {
            decode_b64(b64).ok_or_else(|| ApiForgeError::InvalidInput("invalid base64 Any value".into()))?
        } else {
            return Err(ApiForgeError::InvalidInput(format!("protobuf Any message not found in schema: {type_name}")));
        }
    };
    let mut out = Vec::with_capacity(type_url.len() + value_bytes.len() + 8);
    write_ld_field(1, type_url.as_bytes(), &mut out);
    if !value_bytes.is_empty() { write_ld_field(2, &value_bytes, &mut out); }
    Ok(out)
}

fn try_extract_any_wrapper(map: &Map<String, Value>) -> Option<(String, Vec<u8>)> {
    if map.contains_key("@type") || map.len() > 2 { return None; }
    let type_url = map.get("type_url").or_else(|| map.get("typeUrl")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
    if let Some(val) = map.get("value") {
        let bytes = match val { Value::String(s) => decode_b64(s)?, Value::Null => Vec::new(), _ => return None };
        return Some((type_url.to_string(), bytes));
    }
    (map.len() == 1 && type_url.contains('/')).then(|| (type_url.to_string(), Vec::new()))
}

fn expand_any_rec(val: Value, schema: Option<&ProtoSchema>, depth: u8) -> Value {
    if depth >= MAX_EXPAND_DEPTH { return val; }
    match val {
        Value::Object(map) => {
            if let Some((type_url, bytes)) = try_extract_any_wrapper(&map) {
                return unpack_any_parts(type_url, &bytes, schema, depth + 1);
            }
            Value::Object(map.into_iter().map(|(k, v)| (k, expand_any_rec(v, schema, depth + 1))).collect())
        }
        Value::Array(items) => Value::Array(items.into_iter().map(|i| expand_any_rec(i, schema, depth + 1)).collect()),
        other => other,
    }
}

/// Recursively locates `{ type_url, value }` Any wrapper objects in JSON and expands them.
pub fn expand_any_fields_in_json(val: Value, schema: Option<&ProtoSchema>) -> Value { expand_any_rec(val, schema, 0) }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::proto_codec::parse_proto_schema;

    #[test]
    fn recognizes_any_types_and_strips_domain_prefix() {
        assert!(is_any_type("google.protobuf.Any") && is_any_type(".google.protobuf.Any") && is_any_type("Any") && !is_any_type("demo.v1.User"));
        assert_eq!(resolve_any_type_name("type.googleapis.com/demo.v1.User"), "demo.v1.User");
        assert_eq!(resolve_any_type_name("https://types.example.com/pkg/Order"), "Order");
        assert_eq!(resolve_any_type_name(".demo.Item"), "demo.Item");
    }

    #[test]
    fn roundtrips_pack_unpack_unknown_fallback_and_recursive_expand() {
        let schema = parse_proto_schema(
            "syntax=\"proto3\"; package demo.v1; message User { string name = 1; int32 level = 2; } \
             message Any { string type_url = 1; bytes value = 2; } message Envelope { string id = 1; Any detail = 2; }",
        );
        let obj = json!({"@type":"type.googleapis.com/demo.v1.User","name":"Ada","level":9}).as_object().cloned().expect("obj");
        let packed = pack_protobuf_any(&obj, Some(&schema)).expect("pack");
        let unpacked = unpack_protobuf_any(&packed, Some(&schema));
        assert_eq!((&unpacked["@type"], &unpacked["name"], &unpacked["level"]), (&json!("type.googleapis.com/demo.v1.User"), &json!("Ada"), &json!(9)));

        let unknown = unpack_protobuf_any(&packed, None);
        assert_eq!(unknown["decodedUnknown"]["field_1"], "Ada");
        let raw_obj = json!({"@type":"type.googleapis.com/custom.Opaque","rawHex":unknown["rawHex"]}).as_object().cloned().expect("raw");
        let raw_packed = pack_protobuf_any(&raw_obj, None).expect("pack rawHex");
        assert_eq!(unpack_protobuf_any(&raw_packed, None)["decodedUnknown"]["field_1"], "Ada");

        let mut env_wire = Vec::new();
        write_ld_field(1, b"env-1", &mut env_wire);
        write_ld_field(2, &packed, &mut env_wire);
        let expanded = expand_any_fields_in_json(decode_proto_to_json(&env_wire, Some(&schema), Some("Envelope")), Some(&schema));
        assert_eq!((&expanded["id"], &expanded["detail"]["@type"], &expanded["detail"]["name"]), (&json!("env-1"), &json!("type.googleapis.com/demo.v1.User"), &json!("Ada")));
        assert!(pack_protobuf_any(&Map::new(), Some(&schema)).is_err());
        assert!(pack_protobuf_any(json!({"@type":"type.googleapis.com/x","rawHex":"abc"}).as_object().expect("m"), None).is_err());
        let ts_any = json!({"@type":"type.googleapis.com/google.protobuf.Timestamp","value":"2026-01-02T03:04:05Z"}).as_object().cloned().expect("ts");
        let ts_packed = pack_protobuf_any(&ts_any, None).expect("pack wkt");
        assert_eq!(unpack_protobuf_any(&ts_packed, None)["value"], json!("2026-01-02T03:04:05Z"));
    }
}
