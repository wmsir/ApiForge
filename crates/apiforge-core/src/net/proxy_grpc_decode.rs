use std::collections::HashSet;
use std::io::Read;

use flate2::read::{DeflateDecoder, GzDecoder, ZlibDecoder};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::net::proto_codec::{decode_proto_to_json, parse_proto_schema, read_varint, ProtoSchema};

const MAX_DECOMPRESSED_BYTES: usize = 16 * 1024 * 1024;
const MAX_LPM_FRAME_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcCaptureDecodeRequest {
    pub body_base64: String,
    #[serde(default)]
    pub content_encoding: Option<String>,
    #[serde(default)]
    pub proto_source: Option<String>,
    #[serde(default)]
    pub message_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcCaptureDecodeResult {
    pub ok: bool,
    pub compressed: bool,
    pub frame_count: usize,
    pub total_bytes: usize,
    pub decoded_messages: Vec<Value>,
    pub pretty_json: String,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

fn failed_result(
    compressed: bool,
    total_bytes: usize,
    warnings: Vec<String>,
    err: String,
) -> GrpcCaptureDecodeResult {
    GrpcCaptureDecodeResult {
        ok: false, compressed, frame_count: 0, total_bytes,
        decoded_messages: Vec::new(), pretty_json: "[]".into(), warnings, error: Some(err),
    }
}

fn decode_base64_strict(input: &str) -> Result<Vec<u8>, ApiForgeError> {
    let mut out = Vec::with_capacity((input.len() / 4) * 3);
    let (mut buf, mut bits, mut digits, mut pad_count) = (0u32, 0u8, 0usize, 0usize);
    for b in input.bytes() {
        if b.is_ascii_whitespace() { continue; }
        if b == b'=' {
            pad_count += 1;
            if pad_count > 2 {
                return Err(ApiForgeError::InvalidInput("invalid Base64 padding".into()));
            }
            continue;
        }
        if pad_count > 0 {
            return Err(ApiForgeError::InvalidInput("unexpected char after Base64 padding".into()));
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return Err(ApiForgeError::InvalidInput(format!("invalid Base64 byte 0x{b:02x}"))),
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        digits += 1;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    if digits % 4 == 1 {
        return Err(ApiForgeError::InvalidInput("invalid Base64 length".into()));
    }
    Ok(out)
}

fn read_capped<R: Read>(reader: R, label: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    reader
        .take((MAX_DECOMPRESSED_BYTES + 1) as u64)
        .read_to_end(&mut out)
        .map_err(|e| format!("{label} decompression failed: {e}"))?;
    if out.len() > MAX_DECOMPRESSED_BYTES {
        return Err(format!("{label} payload exceeds 16 MiB safety limit"));
    }
    Ok(out)
}

fn decompress_gzip(data: &[u8]) -> Result<Vec<u8>, String> {
    read_capped(GzDecoder::new(data), "gzip")
}

fn decompress_deflate(data: &[u8]) -> Result<Vec<u8>, String> {
    read_capped(ZlibDecoder::new(data), "zlib/deflate")
        .or_else(|_| read_capped(DeflateDecoder::new(data), "raw deflate"))
}

fn decompress_payload(data: &[u8], encoding_hint: &str) -> Result<Vec<u8>, String> {
    if encoding_hint.contains("deflate") {
        decompress_deflate(data).or_else(|err| {
            if data.starts_with(&[0x1f, 0x8b]) { decompress_gzip(data) } else { Err(err) }
        })
    } else if data.starts_with(&[0x1f, 0x8b]) || encoding_hint.contains("gzip") {
        decompress_gzip(data)
    } else {
        decompress_gzip(data).or_else(|_| decompress_deflate(data))
    }
}

fn scan_wire_field_numbers(bytes: &[u8]) -> Option<Vec<u32>> {
    let (mut pos, mut fields) = (0usize, Vec::new());
    while pos < bytes.len() {
        let tag = read_varint(bytes, &mut pos)?;
        let (fnum, wt) = ((tag >> 3) as u32, (tag & 7) as u8);
        if fnum == 0 || fnum > 536_870_911 { return None; }
        fields.push(fnum);
        match wt {
            0 => { read_varint(bytes, &mut pos)?; }
            1 => pos = pos.checked_add(8).filter(|&p| p <= bytes.len())?,
            2 => {
                let len = read_varint(bytes, &mut pos)? as usize;
                pos = pos.checked_add(len).filter(|&p| p <= bytes.len())?;
            }
            5 => pos = pos.checked_add(4).filter(|&p| p <= bytes.len())?,
            _ => return None,
        }
    }
    Some(fields)
}

fn starts_with_valid_lpm(bytes: &[u8]) -> bool {
    if bytes.len() < 5 || !matches!(bytes[0], 0x00 | 0x01 | 0x80 | 0x81) {
        return false;
    }
    let len = u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]) as usize;
    5usize.saturating_add(len) <= bytes.len()
}

fn parse_lpm_frames(
    bytes: &[u8],
    encoding_hint: &str,
    compressed: &mut bool,
    warnings: &mut Vec<String>,
) -> Result<Option<Vec<Vec<u8>>>, String> {
    if bytes.len() < 5 || !matches!(bytes[0], 0x00 | 0x01 | 0x80 | 0x81) {
        return Ok(None);
    }
    let first_len = u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]) as usize;
    if 5usize.saturating_add(first_len) > bytes.len() {
        if matches!(bytes[0], 0x80 | 0x81) { return Ok(None); }
        return Err(format!("truncated gRPC frame body: expected {first_len} bytes, got {}", bytes.len() - 5));
    }

    let (mut pos, mut frames) = (0usize, Vec::new());
    while pos < bytes.len() {
        if pos + 5 > bytes.len() {
            warnings.push(format!("Ignored truncated trailing frame header at offset {pos}."));
            break;
        }
        let flag = bytes[pos];
        let len = u32::from_be_bytes([bytes[pos + 1], bytes[pos + 2], bytes[pos + 3], bytes[pos + 4]]) as usize;
        if len > MAX_LPM_FRAME_BYTES {
            return Err(format!("gRPC frame length {len} exceeds 16 MiB limit"));
        }
        pos += 5;
        if pos.saturating_add(len) > bytes.len() {
            warnings.push(format!("Ignored truncated trailing frame body at offset {pos} (expected {len} bytes)."));
            break;
        }
        let slice = &bytes[pos..pos + len];
        pos += len;

        let payload = if (flag & 0x01) != 0 {
            *compressed = true;
            decompress_payload(slice, encoding_hint)?
        } else {
            slice.to_vec()
        };

        if (flag & 0x80) != 0 {
            let text = String::from_utf8_lossy(&payload).trim().replace("\r\n", "; ");
            if !text.is_empty() { warnings.push(format!("Embedded trailers frame: {text}")); }
        } else {
            frames.push(payload);
        }
    }
    Ok(Some(frames))
}

fn select_message_name(
    schema: &ProtoSchema,
    requested: Option<&str>,
    observed_fields: &[u32],
    warnings: &mut Vec<String>,
) -> Option<String> {
    if let Some(name) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(msg) = schema.find_message(name) {
            return Some(msg.name.clone());
        }
        warnings.push(format!("Message type '{name}' not found in .proto definition; using wire field numbers."));
        return None;
    }
    if schema.messages.is_empty() { return None; }
    if schema.messages.len() == 1 { return Some(schema.messages[0].name.clone()); }
    let observed: HashSet<u32> = observed_fields.iter().copied().collect();
    schema
        .messages
        .iter()
        .max_by_key(|m| m.fields.iter().filter(|f| observed.contains(&f.number)).count())
        .map(|m| m.name.clone())
}

fn format_pretty_json(messages: &[Value]) -> String {
    match messages {
        [] => "[]".to_string(),
        [single] => serde_json::to_string_pretty(single).unwrap_or_else(|_| "{}".to_string()),
        many => serde_json::to_string_pretty(many).unwrap_or_else(|_| "[]".to_string()),
    }
}

/// Decodes a Base64-encoded captured gRPC or raw protobuf payload into structured JSON,
/// supporting 5-byte LPM framing, gzip/deflate decompression, and optional `.proto` field mapping.
pub fn decode_captured_grpc_body(
    req: GrpcCaptureDecodeRequest,
) -> Result<GrpcCaptureDecodeResult, ApiForgeError> {
    let raw_bytes = decode_base64_strict(&req.body_base64)?;
    if raw_bytes.is_empty() {
        return Err(ApiForgeError::InvalidInput("bodyBase64 decoded to an empty payload".into()));
    }

    let total_bytes = raw_bytes.len();
    let encoding_hint = req.content_encoding.as_deref().unwrap_or("").trim().to_ascii_lowercase();
    let (mut compressed, mut warnings) = (false, Vec::new());

    let working = if raw_bytes.starts_with(&[0x1f, 0x8b]) {
        compressed = true;
        match decompress_gzip(&raw_bytes) {
            Ok(data) => data,
            Err(err) => return Ok(failed_result(compressed, total_bytes, warnings, err)),
        }
    } else if encoding_hint.contains("deflate") && !starts_with_valid_lpm(&raw_bytes) {
        match decompress_deflate(&raw_bytes) {
            Ok(data) => { compressed = true; data }
            Err(_) => raw_bytes,
        }
    } else {
        raw_bytes
    };

    let frames = match parse_lpm_frames(&working, &encoding_hint, &mut compressed, &mut warnings) {
        Ok(Some(list)) => list,
        Ok(None) => {
            if scan_wire_field_numbers(&working).is_none() {
                return Ok(failed_result(
                    compressed, total_bytes, warnings,
                    "Payload is neither a valid gRPC LPM frame nor valid protobuf wire bytes.".into(),
                ));
            }
            warnings.push("No 5-byte gRPC length-prefixed header detected; decoded as raw protobuf payload.".into());
            vec![working]
        }
        Err(err) => return Ok(failed_result(compressed, total_bytes, warnings, err)),
    };

    let schema = req.proto_source.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(parse_proto_schema);
    let mut all_field_nums = Vec::new();
    for (idx, frame) in frames.iter().enumerate() {
        match scan_wire_field_numbers(frame) {
            Some(nums) => all_field_nums.extend(nums),
            None if !frame.is_empty() => warnings.push(format!("Frame {} contained partial or malformed protobuf wire bytes.", idx + 1)),
            None => {}
        }
    }
    let resolved_msg = schema.as_ref().and_then(|s| {
        select_message_name(s, req.message_type.as_deref(), &all_field_nums, &mut warnings)
    });

    let decoded_messages: Vec<Value> = frames
        .iter()
        .map(|frame| decode_proto_to_json(frame, schema.as_ref(), resolved_msg.as_deref()))
        .collect();
    let frame_count = decoded_messages.len();
    let pretty_json = format_pretty_json(&decoded_messages);

    Ok(GrpcCaptureDecodeResult {
        ok: true, compressed, frame_count, total_bytes, decoded_messages, pretty_json, warnings, error: None,
    })
}

#[cfg(test)]
#[path = "proxy_grpc_decode_tests.rs"]
mod tests;
