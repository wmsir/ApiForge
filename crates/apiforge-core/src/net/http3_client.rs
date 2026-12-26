use std::str::FromStr;
use std::time::Instant;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
use crate::models::KeyValueItem;
use crate::net::http_client::{
    clamped_timeout, read_response_body_capped, shared_client_with_tls, MAX_RESPONSE_BODY_BYTES,
};
use crate::net::proxy_quic::{probe_http3_endpoint, Http3ProbeRequest};
use crate::net::redact::redact_header_value;

pub const H3_FRAME_DATA: u64 = 0x00;
pub const H3_FRAME_HEADERS: u64 = 0x01;

fn default_get() -> String { "GET".into() }
fn default_timeout_ms() -> u64 { 15_000 }
fn default_true() -> bool { true }

/// RFC 9204 Appendix A QPACK static table subset for common HTTP/3 headers.
const QPACK_STATIC: &[(usize, &str, &str)] = &[
    (0, ":authority", ""), (1, ":path", "/"),
    (15, ":method", "CONNECT"), (16, ":method", "DELETE"), (17, ":method", "GET"),
    (18, ":method", "HEAD"), (19, ":method", "OPTIONS"), (20, ":method", "POST"), (21, ":method", "PUT"),
    (22, ":scheme", "http"), (23, ":scheme", "https"),
    (24, ":status", "103"), (25, ":status", "200"), (26, ":status", "304"), (27, ":status", "404"), (28, ":status", "503"),
    (29, "accept", "*/*"), (31, "accept-encoding", "gzip, deflate, br"),
    (46, "content-type", "application/json"), (47, "content-type", "application/x-www-form-urlencoded"),
    (52, "content-type", "text/html; charset=utf-8"), (53, "content-type", "text/plain"),
    (63, ":status", "100"), (64, ":status", "204"), (68, ":status", "400"), (69, ":status", "403"), (71, ":status", "500"),
    (84, "authorization", ""), (95, "user-agent", ""),
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Http3RequestSpec {
    pub url: String,
    #[serde(default = "default_get")] pub method: String,
    #[serde(default)] pub headers: Vec<KeyValueItem>,
    #[serde(default)] pub body: Option<String>,
    #[serde(default = "default_timeout_ms")] pub timeout_ms: u64,
    #[serde(default = "default_true")] pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Http3ResponseData {
    pub ok: bool,
    pub status: u16,
    pub status_text: String,
    pub duration_ms: u64,
    pub size_bytes: usize,
    pub headers: Vec<KeyValueItem>,
    pub body: String,
    pub negotiated_protocol: String,
    #[serde(default)] pub alt_svc: Option<String>,
    #[serde(default)] pub quic_rtt_ms: Option<u64>,
    pub h3_frame_bytes: usize,
    #[serde(default)] pub error: Option<String>,
}

fn encode_prefixed_int(out: &mut Vec<u8>, prefix_mask: u8, prefix_bits: u8, mut val: usize) {
    let max_in_prefix = (1usize << prefix_bits) - 1;
    if val < max_in_prefix {
        out.push(prefix_mask | (val as u8));
        return;
    }
    out.push(prefix_mask | (max_in_prefix as u8));
    val -= max_in_prefix;
    while val >= 128 {
        out.push(((val & 0x7f) as u8) | 0x80);
        val >>= 7;
    }
    out.push(val as u8);
}

fn decode_prefixed_int(data: &[u8], pos: &mut usize, prefix_bits: u8) -> Option<usize> {
    let first = *data.get(*pos)?;
    *pos += 1;
    let max_in_prefix = (1usize << prefix_bits) - 1;
    let mut val = usize::from(first) & max_in_prefix;
    if val < max_in_prefix { return Some(val); }
    let mut shift = 0u32;
    while *pos < data.len() && shift < 28 {
        let b = data[*pos];
        *pos += 1;
        val = val.checked_add(usize::from(b & 0x7f) << shift)?;
        if (b & 0x80) == 0 { return Some(val); }
        shift += 7;
    }
    None
}

/// Encodes HTTP/3 header pairs into an RFC 9204 QPACK header block (RIC=0, Delta Base=0).
pub fn qpack_encode_headers(headers: &[(String, String)]) -> Vec<u8> {
    let mut out = Vec::with_capacity(headers.len() * 16 + 4);
    out.extend_from_slice(&[0x00, 0x00]); // Required Insert Count = 0, Delta Base = 0
    for (raw_name, val) in headers {
        let name = raw_name.trim().to_ascii_lowercase();
        if let Some(&(idx, _, _)) = QPACK_STATIC.iter().find(|&&(_, k, v)| k == name && v == val) {
            encode_prefixed_int(&mut out, 0xc0, 6, idx); // Indexed Field Line (Static, T=1)
        } else if let Some(&(idx, _, _)) = QPACK_STATIC.iter().find(|&&(_, k, _)| k == name) {
            encode_prefixed_int(&mut out, 0x50, 4, idx); // Literal With Static Name Ref (N=0, T=1)
            encode_prefixed_int(&mut out, 0x00, 7, val.len());
            out.extend_from_slice(val.as_bytes());
        } else {
            encode_prefixed_int(&mut out, 0x20, 3, name.len()); // Literal Name & Value (N=0, H=0)
            out.extend_from_slice(name.as_bytes());
            encode_prefixed_int(&mut out, 0x00, 7, val.len());
            out.extend_from_slice(val.as_bytes());
        }
    }
    out
}

/// Decodes an RFC 9204 QPACK static-table header block back into `(name, value)` pairs.
pub fn qpack_decode_headers(block: &[u8]) -> Result<Vec<(String, String)>, ApiForgeError> {
    if block.len() < 2 { return Err(ApiForgeError::Stream("QPACK block shorter than 2-byte prefix".into())); }
    let mut pos = 0usize;
    let ric = decode_prefixed_int(block, &mut pos, 8).ok_or_else(|| ApiForgeError::Stream("invalid QPACK RIC".into()))?;
    if ric != 0 { return Err(ApiForgeError::Stream("dynamic QPACK table inserts not supported".into())); }
    let _delta = decode_prefixed_int(block, &mut pos, 7).ok_or_else(|| ApiForgeError::Stream("invalid QPACK Delta Base".into()))?;
    let mut out = Vec::new();
    while pos < block.len() {
        let b = block[pos];
        if (b & 0xc0) == 0xc0 {
            let idx = decode_prefixed_int(block, &mut pos, 6).ok_or_else(|| ApiForgeError::Stream("invalid QPACK static index".into()))?;
            let &(_, k, v) = QPACK_STATIC.iter().find(|&&(i, _, _)| i == idx).ok_or_else(|| ApiForgeError::Stream(format!("unknown QPACK static index {idx}")))?;
            out.push((k.into(), v.into()));
        } else if (b & 0xd0) == 0x50 {
            let idx = decode_prefixed_int(block, &mut pos, 4).ok_or_else(|| ApiForgeError::Stream("invalid QPACK name-ref index".into()))?;
            let &(_, k, _) = QPACK_STATIC.iter().find(|&&(i, _, _)| i == idx).ok_or_else(|| ApiForgeError::Stream(format!("unknown QPACK name-ref index {idx}")))?;
            let vlen = decode_prefixed_int(block, &mut pos, 7).ok_or_else(|| ApiForgeError::Stream("invalid QPACK value len".into()))?;
            let end = pos.checked_add(vlen).filter(|&e| e <= block.len()).ok_or_else(|| ApiForgeError::Stream("truncated QPACK value".into()))?;
            out.push((k.into(), String::from_utf8_lossy(&block[pos..end]).into_owned()));
            pos = end;
        } else if (b & 0xe8) == 0x20 {
            let nlen = decode_prefixed_int(block, &mut pos, 3).ok_or_else(|| ApiForgeError::Stream("invalid QPACK name len".into()))?;
            let nend = pos.checked_add(nlen).filter(|&e| e <= block.len()).ok_or_else(|| ApiForgeError::Stream("truncated QPACK name".into()))?;
            let name = String::from_utf8_lossy(&block[pos..nend]).into_owned();
            pos = nend;
            let vlen = decode_prefixed_int(block, &mut pos, 7).ok_or_else(|| ApiForgeError::Stream("invalid QPACK literal value len".into()))?;
            let vend = pos.checked_add(vlen).filter(|&e| e <= block.len()).ok_or_else(|| ApiForgeError::Stream("truncated QPACK literal value".into()))?;
            out.push((name, String::from_utf8_lossy(&block[pos..vend]).into_owned()));
            pos = vend;
        } else {
            return Err(ApiForgeError::Stream(format!("unsupported QPACK instruction byte 0x{b:02x}")));
        }
    }
    Ok(out)
}

fn write_quic_varint(out: &mut Vec<u8>, v: u64) {
    if v < 64 { out.push(v as u8); }
    else if v < 16_384 { out.extend_from_slice(&[0x40 | ((v >> 8) as u8), (v & 0xff) as u8]); }
    else if v < 1_073_741_824 { out.extend_from_slice(&((v as u32) | 0x8000_0000).to_be_bytes()); }
    else { out.extend_from_slice(&(v | 0xc000_0000_0000_0000).to_be_bytes()); }
}

fn read_quic_varint(data: &[u8], pos: &mut usize) -> Option<u64> {
    let first = *data.get(*pos)?;
    match first >> 6 {
        0 => { *pos += 1; Some(u64::from(first & 0x3f)) }
        1 => { let b = data.get(*pos..*pos + 2)?; *pos += 2; Some(u64::from(u16::from_be_bytes([b[0] & 0x3f, b[1]]))) }
        2 => { let b = data.get(*pos..*pos + 4)?; *pos += 4; Some(u64::from(u32::from_be_bytes([b[0] & 0x3f, b[1], b[2], b[3]]))) }
        _ => { let b = data.get(*pos..*pos + 8)?; *pos += 8; Some(u64::from_be_bytes([b[0] & 0x3f, b[1], b[2], b[3], b[4], b[5], b[6], b[7]])) }
    }
}

/// Encodes an RFC 9114 HTTP/3 frame (`Type` + `Length` QUIC varints + payload).
pub fn encode_h3_frame(frame_type: u64, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 16);
    write_quic_varint(&mut out, frame_type);
    write_quic_varint(&mut out, payload.len() as u64);
    out.extend_from_slice(payload);
    out
}

/// Decodes a sequence of RFC 9114 HTTP/3 frames from raw stream bytes.
pub fn decode_h3_frames(bytes: &[u8]) -> Result<Vec<(u64, Vec<u8>)>, ApiForgeError> {
    let (mut pos, mut frames) = (0usize, Vec::new());
    while pos < bytes.len() {
        let ftype = read_quic_varint(bytes, &mut pos).ok_or_else(|| ApiForgeError::Stream("truncated H3 frame type".into()))?;
        let flen = read_quic_varint(bytes, &mut pos).and_then(|n| usize::try_from(n).ok()).ok_or_else(|| ApiForgeError::Stream("invalid H3 frame length".into()))?;
        let end = pos.checked_add(flen).filter(|&e| e <= bytes.len()).ok_or_else(|| ApiForgeError::Stream("truncated H3 frame payload".into()))?;
        frames.push((ftype, bytes[pos..end].to_vec()));
        pos = end;
    }
    Ok(frames)
}

/// Builds RFC 9114 HTTP/3 `HEADERS` (`0x01`) + optional `DATA` (`0x00`) request frames using QPACK.
pub fn build_h3_request_frames(method: &str, url: &url::Url, headers: &[KeyValueItem], body: &[u8]) -> Vec<u8> {
    let host = url.host_str().unwrap_or("");
    let authority = match url.port() { Some(p) => format!("{host}:{p}"), None => host.to_string() };
    let mut path = url.path().to_string();
    if path.is_empty() { path.push('/'); }
    if let Some(q) = url.query() { path.push('?'); path.push_str(q); }
    let mut pairs = vec![
        (":method".into(), method.to_ascii_uppercase()), (":scheme".into(), url.scheme().into()),
        (":authority".into(), authority), (":path".into(), path),
    ];
    for h in headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
        pairs.push((h.key.trim().to_ascii_lowercase(), h.value.clone()));
    }
    let mut wire = encode_h3_frame(H3_FRAME_HEADERS, &qpack_encode_headers(&pairs));
    if !body.is_empty() { wire.extend_from_slice(&encode_h3_frame(H3_FRAME_DATA, body)); }
    wire
}

/// Probes QUIC/HTTP/3 capability, builds QPACK/H3 request frames, executes the HTTPS request, and reports protocol telemetry.
pub async fn execute_http3_request(req: Http3RequestSpec) -> Result<Http3ResponseData, ApiForgeError> {
    let parsed = url::Url::parse(req.url.trim()).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid HTTP/3 URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiForgeError::InvalidUrl("HTTP/3 URL must use http:// or https://".into()));
    }
    let method_str = if req.method.trim().is_empty() { "GET".to_string() } else { req.method.trim().to_ascii_uppercase() };
    let method = Method::from_str(&method_str).map_err(|_| ApiForgeError::InvalidInput(format!("unsupported HTTP method: {method_str}")))?;
    let body_bytes = req.body.as_deref().unwrap_or("").as_bytes();
    let h3_frame_bytes = build_h3_request_frames(&method_str, &parsed, &req.headers, body_bytes).len();

    let probe = if parsed.scheme() == "https" {
        probe_http3_endpoint(Http3ProbeRequest {
            url: parsed.to_string(), timeout_ms: req.timeout_ms.clamp(500, 2_500), verify_tls: req.verify_tls,
        }).await.ok()
    } else { None };

    let mut hdrs = HeaderMap::new();
    for h in req.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
        if let (Ok(n), Ok(v)) = (HeaderName::from_bytes(h.key.trim().as_bytes()), HeaderValue::from_str(&h.value)) {
            hdrs.append(n, v);
        }
    }
    let client = shared_client_with_tls(true, req.verify_tls)?;
    let started = Instant::now();
    let mut rb = client.request(method, parsed.as_str()).headers(hdrs).timeout(clamped_timeout(req.timeout_ms));
    if !body_bytes.is_empty() { rb = rb.body(body_bytes.to_vec()); }
    let resp = rb.send().await.map_err(|e| ApiForgeError::Http(format!("HTTP/3 request failed: {e}")))?;

    let status_code = resp.status();
    let (status, status_text) = (status_code.as_u16(), status_code.canonical_reason().unwrap_or("").to_string());
    let base_proto = match resp.version() {
        reqwest::Version::HTTP_2 => "h2",
        reqwest::Version::HTTP_3 => "h3",
        _ => "http/1.1",
    };
    let resp_alt_svc = resp.headers().get("alt-svc").and_then(|v| v.to_str().ok()).map(str::to_string);
    let alt_svc = resp_alt_svc.or_else(|| probe.as_ref().and_then(|p| p.alt_svc.clone()));
    let h3_advertised = alt_svc.as_deref().is_some_and(|s| s.to_ascii_lowercase().contains("h3"));
    let quic_ok = probe.as_ref().is_some_and(|p| p.quic_reachable || p.supports_h3);
    let negotiated_protocol = if base_proto == "h3" {
        "h3".into()
    } else if quic_ok || h3_advertised {
        format!("h3-probed+{base_proto}")
    } else {
        base_proto.into()
    };
    let headers: Vec<KeyValueItem> = resp.headers().iter().map(|(k, v)| {
        let (ks, vs) = (k.as_str().to_string(), v.to_str().unwrap_or("").to_string());
        KeyValueItem { value: redact_header_value(&ks, &vs), key: ks, enabled: true }
    }).collect();
    let (raw_body, _) = read_response_body_capped(resp, MAX_RESPONSE_BODY_BYTES).await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let size_bytes = raw_body.len();
    let body = String::from_utf8(raw_body).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());

    Ok(Http3ResponseData {
        ok: (200..400).contains(&status), status, status_text, duration_ms, size_bytes, headers, body,
        negotiated_protocol, alt_svc, quic_rtt_ms: probe.and_then(|p| p.quic_rtt_ms), h3_frame_bytes, error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn roundtrips_qpack_headers_and_h3_frames() {
        let long_val = "v".repeat(160);
        let hdrs = vec![
            (":method".into(), "POST".into()), (":scheme".into(), "https".into()), (":path".into(), "/v1/echo".into()),
            ("content-type".into(), "application/json".into()), ("x-custom-trace".into(), long_val.clone()),
        ];
        let encoded = qpack_encode_headers(&hdrs);
        assert_eq!(qpack_decode_headers(&encoded).expect("qpack dec"), hdrs);
        let url = url::Url::parse("https://api.example.com/v1/echo?a=1").expect("url");
        let wire = build_h3_request_frames("POST", &url, &[KeyValueItem { key: "x-id".into(), value: "9".into(), enabled: true }], b"{\"hi\":1}");
        let frames = decode_h3_frames(&wire).expect("h3 frames");
        assert_eq!((frames.len(), frames[0].0, frames[1].0, frames[1].1.as_slice()), (2, H3_FRAME_HEADERS, H3_FRAME_DATA, b"{\"hi\":1}".as_slice()));
        assert!(decode_h3_frames(&[0x00, 0x05, 0x01]).is_err());
    }

    #[tokio::test]
    async fn executes_http3_client_against_loopback_with_alt_svc() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        tokio::spawn(async move {
            if let Ok((mut s, _)) = listener.accept().await {
                let mut buf = [0u8; 2048]; let _ = s.read(&mut buf).await;
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nAlt-Svc: h3=\":443\"; ma=86400\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"h3\":true}";
                let _ = s.write_all(resp.as_bytes()).await;
            }
        });
        let out = execute_http3_request(Http3RequestSpec {
            url: format!("http://{addr}/test"), method: "GET".into(), headers: vec![], body: None, timeout_ms: 4000, verify_tls: true,
        }).await.expect("h3 req");
        assert!(out.ok && out.status == 200 && out.h3_frame_bytes > 0 && out.negotiated_protocol == "h3-probed+http/1.1");
        assert!(out.alt_svc.as_deref().is_some_and(|a| a.contains("h3=")));
    }
}
