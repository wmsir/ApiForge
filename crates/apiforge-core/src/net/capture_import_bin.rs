use std::collections::BTreeMap;
use std::io::Read;

use flate2::read::{DeflateDecoder, GzDecoder};

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, ProxyTrafficEntry};
use crate::net::capture_import::{import_capture_session, CaptureImportRequest, CaptureImportResult};
use crate::net::redact::{now_ms, redact_header_value};

const MAX_IMPORT_ENTRIES: usize = 2_000;
const MAX_PREVIEW_BYTES: usize = 16 * 1024;
const MAX_DECOMPRESS_BYTES: usize = 32 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES: usize = 8 * 1024 * 1024;

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes { return s.into(); }
    let mut e = max_bytes;
    while e > 0 && !s.is_char_boundary(e) { e -= 1; }
    s[..e].into()
}

/// Decodes standard or URL-safe Base64 (ignoring ASCII whitespace and optional data-URI prefix).
pub fn decode_base64_clean(input: &str) -> Result<Vec<u8>, ApiForgeError> {
    let trimmed = input.trim();
    let body = trimmed.strip_prefix("data:").and_then(|r| r.split_once(";base64,").map(|(_, b)| b)).unwrap_or(trimmed);
    let clean: Vec<u8> = body.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if clean.is_empty() { return Err(ApiForgeError::InvalidInput("base64 content is empty".into())); }
    let mut out = Vec::with_capacity((clean.len() / 4) * 3 + 3);
    let (mut buf, mut bits) = (0u32, 0u8);
    for b in clean {
        if b == b'=' { break; }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return Err(ApiForgeError::InvalidInput("invalid base64 character".into())),
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn build_bin_entry(
    method: &str, url: &str, status: u16, req_hdrs: Vec<KeyValueItem>,
    res_hdrs: Vec<KeyValueItem>, req_body: &str, res_body: &str, proc_name: &str, fmt_tag: &str,
) -> ProxyTrafficEntry {
    let parsed = url::Url::parse(url).ok();
    let host = parsed.as_ref().and_then(|u| u.host_str()).unwrap_or("").to_string();
    let protocol = parsed.as_ref().map(|u| u.scheme().to_string()).unwrap_or_else(|| "http".into());
    let content_type = res_hdrs.iter().find(|h| h.key.eq_ignore_ascii_case("content-type")).map(|h| h.value.clone()).unwrap_or_default();
    ProxyTrafficEntry {
        id: format!("imp-{}", uuid::Uuid::new_v4()), timestamp_ms: now_ms(),
        method: if method.trim().is_empty() { "GET".into() } else { method.trim().to_ascii_uppercase() },
        url: url.into(), status, duration_ms: 0, request_headers: req_hdrs, response_headers: res_hdrs,
        request_body_preview: truncate_utf8(req_body, MAX_PREVIEW_BYTES),
        response_body_preview: truncate_utf8(res_body, MAX_PREVIEW_BYTES),
        size_bytes: res_body.len(), protocol, host, content_type,
        tags: vec!["imported".into(), fmt_tag.into()], process_name: proc_name.into(), ws_frames: Vec::new(),
    }
}

fn u16_le(d: &[u8], o: usize) -> Option<u16> { d.get(o..o + 2).map(|b| u16::from_le_bytes([b[0], b[1]])) }
fn u32_le(d: &[u8], o: usize) -> Option<u32> { d.get(o..o + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])) }

fn inflate_zip_entry(method: u16, comp: &[u8]) -> Option<Vec<u8>> {
    match method {
        0 => Some(comp[..comp.len().min(MAX_ZIP_ENTRY_BYTES)].to_vec()),
        8 => {
            let mut out = Vec::new();
            DeflateDecoder::new(comp).take(MAX_ZIP_ENTRY_BYTES as u64).read_to_end(&mut out).ok()?;
            Some(out)
        }
        _ => None,
    }
}

fn extract_zip_files(data: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut files = BTreeMap::new();
    let eocd = (data.len().saturating_sub(65_557)..=data.len().saturating_sub(22))
        .rev()
        .find(|&i| data.get(i..i + 4) == Some(b"PK\x05\x06"));
    if let Some(pos) = eocd {
        let (count, mut cur) = (u16_le(data, pos + 10).unwrap_or(0) as usize, u32_le(data, pos + 16).unwrap_or(0) as usize);
        for _ in 0..count.min(MAX_IMPORT_ENTRIES * 4) {
            if data.get(cur..cur + 4) != Some(b"PK\x01\x02") { break; }
            let method = u16_le(data, cur + 10).unwrap_or(0);
            let comp_sz = u32_le(data, cur + 20).unwrap_or(0) as usize;
            let name_len = u16_le(data, cur + 28).unwrap_or(0) as usize;
            let extra_len = u16_le(data, cur + 30).unwrap_or(0) as usize;
            let comment_len = u16_le(data, cur + 32).unwrap_or(0) as usize;
            let local_off = u32_le(data, cur + 42).unwrap_or(0) as usize;
            if let Some(nb) = data.get(cur + 46..cur + 46 + name_len) {
                let name = String::from_utf8_lossy(nb).replace('\\', "/");
                if data.get(local_off..local_off + 4) == Some(b"PK\x03\x04") {
                    let start = local_off + 30 + u16_le(data, local_off + 26).unwrap_or(0) as usize + u16_le(data, local_off + 28).unwrap_or(0) as usize;
                    if let Some(raw) = data.get(start..start.saturating_add(comp_sz)).and_then(|c| inflate_zip_entry(method, c)) {
                        files.insert(name, raw);
                    }
                }
            }
            cur = cur.saturating_add(46 + name_len + extra_len + comment_len);
        }
        if !files.is_empty() { return files; }
    }
    let mut off = 0usize;
    while off + 30 <= data.len() && files.len() < MAX_IMPORT_ENTRIES * 4 {
        if data.get(off..off + 4) != Some(b"PK\x03\x04") { break; }
        let (method, comp_sz) = (u16_le(data, off + 8).unwrap_or(0), u32_le(data, off + 18).unwrap_or(0) as usize);
        let (nlen, elen) = (u16_le(data, off + 26).unwrap_or(0) as usize, u16_le(data, off + 28).unwrap_or(0) as usize);
        let start = off + 30 + nlen + elen;
        if let (Some(nb), Some(comp)) = (data.get(off + 30..off + 30 + nlen), data.get(start..start + comp_sz)) {
            if let Some(raw) = inflate_zip_entry(method, comp) {
                files.insert(String::from_utf8_lossy(nb).replace('\\', "/"), raw);
            }
        }
        off = start.saturating_add(comp_sz);
    }
    files
}

fn split_http_head_body(raw: &[u8]) -> (String, String) {
    if let Some(p) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
        return (String::from_utf8_lossy(&raw[..p]).into_owned(), String::from_utf8_lossy(&raw[p + 4..]).into_owned());
    }
    if let Some(p) = raw.windows(2).position(|w| w == b"\n\n") {
        return (String::from_utf8_lossy(&raw[..p]).into_owned(), String::from_utf8_lossy(&raw[p + 2..]).into_owned());
    }
    (String::from_utf8_lossy(raw).into_owned(), String::new())
}

fn parse_header_lines<'a>(lines: impl Iterator<Item = &'a str>) -> (Vec<KeyValueItem>, String) {
    let (mut hdrs, mut host) = (Vec::new(), String::new());
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            let (kt, vt) = (k.trim(), v.trim());
            if kt.eq_ignore_ascii_case("host") { host = vt.to_string(); }
            if !kt.is_empty() {
                hdrs.push(KeyValueItem { key: kt.into(), value: redact_header_value(kt, vt), enabled: true });
            }
        }
    }
    (hdrs, host)
}

type SazPair<'a> = (Option<&'a [u8]>, Option<&'a [u8]>);

fn parse_saz_archive(bytes: &[u8], warnings: &mut Vec<String>) -> Vec<ProxyTrafficEntry> {
    let files = extract_zip_files(bytes);
    let mut pairs: BTreeMap<String, SazPair<'_>> = BTreeMap::new();
    for (name, content) in &files {
        let lower = name.to_ascii_lowercase();
        let base = lower.rsplit('/').next().unwrap_or(&lower);
        if let Some(stem) = base.strip_suffix("_c.txt") {
            pairs.entry(stem.into()).or_default().0 = Some(content.as_slice());
        } else if let Some(stem) = base.strip_suffix("_s.txt") {
            pairs.entry(stem.into()).or_default().1 = Some(content.as_slice());
        }
    }
    let mut entries = Vec::new();
    for (_, (req_opt, res_opt)) in pairs.into_iter().take(MAX_IMPORT_ENTRIES) {
        let Some(req_bytes) = req_opt else { continue };
        let (req_head, req_body) = split_http_head_body(req_bytes);
        let mut rlines = req_head.lines();
        let mut first = rlines.next().unwrap_or("").split_whitespace();
        let (Some(method), Some(target)) = (first.next(), first.next()) else { continue };
        let (req_hdrs, host) = parse_header_lines(rlines);
        let url = if target.starts_with("http://") || target.starts_with("https://") {
            target.into()
        } else if !host.is_empty() {
            format!("http://{host}{target}")
        } else {
            format!("http://localhost{target}")
        };
        let (mut status, mut res_hdrs, mut res_body) = (0u16, Vec::new(), String::new());
        if let Some(rb) = res_opt {
            let (sh, sb) = split_http_head_body(rb);
            let mut slines = sh.lines();
            if let Some(sl) = slines.next() {
                status = sl.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
            }
            res_hdrs = parse_header_lines(slines).0;
            res_body = sb;
        }
        entries.push(build_bin_entry(method, &url, status, req_hdrs, res_hdrs, &req_body, &res_body, "Fiddler SAZ", "saz"));
    }
    if entries.is_empty() {
        warnings.push("No paired raw/<N>_c.txt + raw/<N>_s.txt entries found in SAZ archive".into());
    }
    entries
}

fn extract_java_strings(data: &[u8]) -> Vec<String> {
    let (mut out, mut i) = (Vec::new(), 0usize);
    while i < data.len() {
        if data[i] == 0x74 && i + 3 <= data.len() {
            let len = u16::from_be_bytes([data[i + 1], data[i + 2]]) as usize;
            if len > 0 && i + 3 + len <= data.len() {
                if let Ok(s) = std::str::from_utf8(&data[i + 3..i + 3 + len]) {
                    if s.bytes().all(|b| matches!(b, b'\r' | b'\n' | b'\t' | 0x20..=0x7e | 0x80..=0xff)) {
                        out.push(s.to_string());
                        i += 3 + len;
                        continue;
                    }
                }
            }
        } else if data[i] == 0x7C && i + 9 <= data.len() {
            let len = u64::from_be_bytes(data[i + 1..i + 9].try_into().unwrap_or([0; 8])) as usize;
            if len > 0 && len <= MAX_PREVIEW_BYTES && i + 9 + len <= data.len() {
                if let Ok(s) = std::str::from_utf8(&data[i + 9..i + 9 + len]) {
                    out.push(s.to_string());
                    i += 9 + len;
                    continue;
                }
            }
        }
        i += 1;
    }
    out
}

fn parse_charles_binary(data: &[u8], warnings: &mut Vec<String>) -> Vec<ProxyTrafficEntry> {
    let strings = extract_java_strings(data);
    let (mut entries, mut idx) = (Vec::new(), 0usize);
    while idx < strings.len() && entries.len() < MAX_IMPORT_ENTRIES {
        let s = strings[idx].trim();
        let is_method = matches!(s, "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS");
        if is_method && idx + 2 < strings.len() {
            let url = if matches!(strings[idx + 1].as_str(), "http" | "https") && idx + 3 < strings.len() {
                format!("{}://{}{}", strings[idx + 1], strings[idx + 2], strings[idx + 3])
            } else if strings[idx + 1].starts_with("http://") || strings[idx + 1].starts_with("https://") {
                strings[idx + 1].clone()
            } else {
                format!("https://{}{}", strings[idx + 1], strings[idx + 2])
            };
            if url::Url::parse(&url).is_ok() {
                let (mut status, mut res_body) = (200u16, String::new());
                for look in strings.iter().skip(idx + 1).take(6) {
                    if let Some(code) = look.strip_prefix("HTTP/").and_then(|r| r.split_whitespace().nth(1)).and_then(|c| c.parse().ok()) {
                        status = code;
                    } else if look.starts_with('{') || look.starts_with('[') {
                        res_body = look.clone();
                    }
                }
                entries.push(build_bin_entry(s, &url, status, Vec::new(), Vec::new(), "", &res_body, "Charles CHLS", "chls"));
                idx += 3;
                continue;
            }
        }
        if (s.starts_with("http://") || s.starts_with("https://")) && url::Url::parse(s).is_ok() {
            entries.push(build_bin_entry("GET", s, 200, Vec::new(), Vec::new(), "", "", "Charles CHLS", "chls"));
        }
        idx += 1;
    }
    if entries.is_empty() { warnings.push("No HTTP records extracted from Charles binary stream".into()); }
    entries
}

/// Imports binary capture archives (`.saz` ZIP, `.chls` GZIP/Java serialization) or delegates UTF-8 text.
pub fn import_capture_binary(format: &str, filename: &str, content_base64: &str) -> Result<CaptureImportResult, ApiForgeError> {
    let raw_bytes = decode_base64_clean(content_base64)?;
    let (lower_name, lower_fmt) = (filename.trim().to_ascii_lowercase(), format.trim().to_ascii_lowercase());
    if raw_bytes.starts_with(b"PK\x03\x04") || raw_bytes.starts_with(b"PK\x05\x06") || lower_name.ends_with(".saz") || lower_fmt == "saz" {
        let mut warnings = Vec::new();
        let entries = parse_saz_archive(&raw_bytes, &mut warnings);
        let imported_count = entries.len();
        return Ok(CaptureImportResult { ok: imported_count > 0, detected_format: "saz".into(), imported_count, entries, warnings });
    }
    let decoded = if raw_bytes.starts_with(&[0x1F, 0x8B]) {
        let mut out = Vec::new();
        GzDecoder::new(raw_bytes.as_slice()).take(MAX_DECOMPRESS_BYTES as u64).read_to_end(&mut out)
            .map_err(|e| ApiForgeError::InvalidInput(format!("failed to gunzip capture: {e}")))?;
        out
    } else {
        raw_bytes
    };
    if decoded.starts_with(&[0xAC, 0xED, 0x00, 0x05]) || ((lower_name.ends_with(".chls") || lower_fmt == "chls") && std::str::from_utf8(&decoded).is_err()) {
        let mut warnings = Vec::new();
        let entries = parse_charles_binary(&decoded, &mut warnings);
        let imported_count = entries.len();
        return Ok(CaptureImportResult { ok: imported_count > 0, detected_format: "chls".into(), imported_count, entries, warnings });
    }
    let text = String::from_utf8(decoded).map_err(|_| ApiForgeError::InvalidInput("unsupported binary capture format".into()))?;
    import_capture_session(CaptureImportRequest {
        format: if lower_fmt.is_empty() { "auto".into() } else { lower_fmt },
        content: text,
    })
}

#[cfg(test)]
#[path = "capture_import_bin_tests.rs"]
mod tests;
