use std::io::Write;

use flate2::write::{DeflateEncoder, GzEncoder};
use flate2::Compression;

use super::*;

fn b64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let (chunks, rem) = bytes.as_chunks::<3>();
    for c in chunks {
        let t = (u32::from(c[0]) << 16) | (u32::from(c[1]) << 8) | u32::from(c[2]);
        out.push(TABLE[((t >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((t >> 12) & 0x3F) as usize] as char);
        out.push(TABLE[((t >> 6) & 0x3F) as usize] as char);
        out.push(TABLE[(t & 0x3F) as usize] as char);
    }
    if !rem.is_empty() {
        let b0 = u32::from(rem[0]);
        let b1 = if rem.len() > 1 { u32::from(rem[1]) } else { 0 };
        let t = (b0 << 16) | (b1 << 8);
        out.push(TABLE[((t >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((t >> 12) & 0x3F) as usize] as char);
        out.push(if rem.len() > 1 { TABLE[((t >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push('=');
    }
    out
}

fn build_test_zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    let mut zip = Vec::new();
    let mut central = Vec::new();
    for &(name, data, deflate) in entries {
        let local_off = zip.len() as u32;
        let (method, payload) = if deflate {
            let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
            enc.write_all(data).expect("deflate");
            (8u16, enc.finish().expect("finish"))
        } else {
            (0u16, data.to_vec())
        };
        let nb = name.as_bytes();
        zip.extend_from_slice(b"PK\x03\x04");
        zip.extend_from_slice(&20u16.to_le_bytes());
        zip.extend_from_slice(&0u16.to_le_bytes());
        zip.extend_from_slice(&method.to_le_bytes());
        zip.extend_from_slice(&0u32.to_le_bytes());
        zip.extend_from_slice(&0u32.to_le_bytes());
        zip.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        zip.extend_from_slice(&(data.len() as u32).to_le_bytes());
        zip.extend_from_slice(&(nb.len() as u16).to_le_bytes());
        zip.extend_from_slice(&0u16.to_le_bytes());
        zip.extend_from_slice(nb);
        zip.extend_from_slice(&payload);

        central.extend_from_slice(b"PK\x01\x02");
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&method.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(nb.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u32.to_le_bytes());
        central.extend_from_slice(&local_off.to_le_bytes());
        central.extend_from_slice(nb);
    }
    let cd_off = zip.len() as u32;
    let cd_len = central.len() as u32;
    zip.extend_from_slice(&central);
    zip.extend_from_slice(b"PK\x05\x06");
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    zip.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    zip.extend_from_slice(&cd_len.to_le_bytes());
    zip.extend_from_slice(&cd_off.to_le_bytes());
    zip.extend_from_slice(&0u16.to_le_bytes());
    zip
}

#[test]
fn imports_saz_zip_with_store_and_deflate_entries() {
    let req1 = b"POST https://api.saz.test/v1/orders HTTP/1.1\r\nHost: api.saz.test\r\nAuthorization: Bearer topsecret\r\n\r\n{\"id\":1}";
    let res1 = b"HTTP/1.1 201 Created\r\nContent-Type: application/json\r\n\r\n{\"created\":true}";
    let zip = build_test_zip(&[
        ("raw/0001_c.txt", req1, true),
        ("raw/0001_s.txt", res1, false),
    ]);
    let res = import_capture_binary("auto", "session.saz", &b64_encode(&zip)).expect("saz");
    assert!(res.ok);
    assert_eq!(res.detected_format, "saz");
    assert_eq!(res.imported_count, 1);
    assert_eq!(res.entries[0].method, "POST");
    assert_eq!(res.entries[0].status, 201);
    assert_eq!(res.entries[0].response_body_preview, "{\"created\":true}");
    let auth = res.entries[0].request_headers.iter().find(|h| h.key == "Authorization").expect("auth");
    assert_eq!(auth.value, "[REDACTED]");
}

#[test]
fn imports_gzipped_charles_java_serialization_stream() {
    let mut ser = vec![0xAC, 0xED, 0x00, 0x05];
    for s in ["POST", "https", "api.chls.test", "/v2/checkout", "HTTP/1.1 202 Accepted", "{\"queued\":true}"] {
        ser.push(0x74);
        ser.extend_from_slice(&(s.len() as u16).to_be_bytes());
        ser.extend_from_slice(s.as_bytes());
    }
    let mut gz = GzEncoder::new(Vec::new(), Compression::default());
    gz.write_all(&ser).expect("gz");
    let compressed = gz.finish().expect("finish");
    let res = import_capture_binary("chls", "capture.chls", &b64_encode(&compressed)).expect("chls");
    assert!(res.ok);
    assert_eq!(res.detected_format, "chls");
    assert_eq!(res.imported_count, 1);
    assert_eq!(res.entries[0].url, "https://api.chls.test/v2/checkout");
    assert_eq!(res.entries[0].status, 202);
    assert_eq!(res.entries[0].response_body_preview, "{\"queued\":true}");
}

#[test]
fn falls_back_to_utf8_text_capture_import() {
    let har = r#"{"log":{"version":"1.2","entries":[{"request":{"method":"GET","url":"https://text.test/ping"},"response":{"status":200,"content":{"text":"ok"}}}]}}"#;
    let res = import_capture_binary("auto", "trace.har", &b64_encode(har.as_bytes())).expect("har");
    assert!(res.ok);
    assert_eq!(res.detected_format, "har");
    assert_eq!(res.imported_count, 1);
    assert_eq!(res.entries[0].url, "https://text.test/ping");
}
