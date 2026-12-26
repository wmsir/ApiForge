use std::future::Future;
use std::io::Read;
use std::time::Duration;

use flate2::read::GzDecoder;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::error::ApiForgeError;
use crate::net::db_client::db_mongo::scram_sha256_client_final;
use crate::net::db_tls::DbStream;
use super::KafkaMessageItem;

pub const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;
const CLIENT_ID: &[u8] = b"apiforge";

pub async fn io_to<T, E: std::fmt::Display>(t: Duration, f: impl Future<Output = Result<T, E>>, ctx: &str) -> Result<T, ApiForgeError> {
    tokio::time::timeout(t, f).await
        .map_err(|_| ApiForgeError::Stream(format!("{ctx} timed out")))?
        .map_err(|e| ApiForgeError::Stream(format!("{ctx} failed: {e}")))
}

pub fn push_i32s(out: &mut Vec<u8>, vals: &[i32]) {
    for &n in vals { out.extend_from_slice(&n.to_be_bytes()); }
}

pub fn push_str(out: &mut Vec<u8>, s: &str) {
    let b = &s.as_bytes()[..s.len().min(i16::MAX as usize)];
    out.extend_from_slice(&(b.len() as i16).to_be_bytes());
    out.extend_from_slice(b);
}

pub fn push_bytes(out: &mut Vec<u8>, bytes: Option<&[u8]>) {
    match bytes {
        None => out.extend_from_slice(&(-1i32).to_be_bytes()),
        Some(b) => { out.extend_from_slice(&(b.len() as i32).to_be_bytes()); out.extend_from_slice(b); }
    }
}

pub fn take<'a>(b: &'a [u8], p: &mut usize, n: usize, label: &str) -> Result<&'a [u8], ApiForgeError> {
    let end = p.checked_add(n).filter(|&e| e <= b.len())
        .ok_or_else(|| ApiForgeError::Stream(format!("truncated Kafka {label}")))?;
    let s = &b[*p..end];
    *p = end;
    Ok(s)
}

pub fn read_i16(b: &[u8], p: &mut usize) -> Result<i16, ApiForgeError> {
    let s = take(b, p, 2, "i16")?;
    Ok(i16::from_be_bytes([s[0], s[1]]))
}

pub fn read_i32(b: &[u8], p: &mut usize) -> Result<i32, ApiForgeError> {
    let s = take(b, p, 4, "i32")?;
    Ok(i32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

pub fn read_i64(b: &[u8], p: &mut usize) -> Result<i64, ApiForgeError> {
    let s = take(b, p, 8, "i64")?;
    Ok(i64::from_be_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
}

pub fn read_str(b: &[u8], p: &mut usize) -> Result<String, ApiForgeError> {
    let len = read_i16(b, p)?;
    if len < 0 { return Ok(String::new()); }
    Ok(String::from_utf8_lossy(take(b, p, len as usize, "string")?).into_owned())
}

pub fn read_bytes<'a>(b: &'a [u8], p: &mut usize) -> Result<&'a [u8], ApiForgeError> {
    let len = read_i32(b, p)?;
    if len < 0 { return Ok(&[]); }
    take(b, p, len as usize, "bytes")
}

pub async fn send_rpc_v(
    stream: &mut DbStream, api_key: i16, api_version: i16, corr_id: i32, body: &[u8], timeout: Duration,
) -> Result<Vec<u8>, ApiForgeError> {
    let total = 10 + CLIENT_ID.len() + body.len();
    let mut frame = Vec::with_capacity(4 + total);
    push_i32s(&mut frame, &[total as i32]);
    frame.extend_from_slice(&api_key.to_be_bytes());
    frame.extend_from_slice(&api_version.to_be_bytes());
    push_i32s(&mut frame, &[corr_id]);
    frame.extend_from_slice(&(CLIENT_ID.len() as i16).to_be_bytes());
    frame.extend_from_slice(CLIENT_ID);
    frame.extend_from_slice(body);
    io_to(timeout, stream.write_all(&frame), "Kafka write").await?;
    let mut lb = [0u8; 4];
    io_to(timeout, stream.read_exact(&mut lb), "Kafka size").await?;
    let resp_len = usize::try_from(i32::from_be_bytes(lb)).unwrap_or(0);
    if !(4..=MAX_FRAME_BYTES).contains(&resp_len) {
        return Err(ApiForgeError::Stream(format!("invalid Kafka frame size: {resp_len}")));
    }
    let mut resp = vec![0u8; resp_len];
    io_to(timeout, stream.read_exact(&mut resp), "Kafka body").await?;
    let mut p = 0usize;
    if read_i32(&resp, &mut p)? != corr_id {
        return Err(ApiForgeError::Stream("Kafka correlation ID mismatch".into()));
    }
    Ok(resp)
}

async fn sasl_auth_round(stream: &mut DbStream, corr_id: i32, payload: &[u8], timeout: Duration) -> Result<Vec<u8>, ApiForgeError> {
    let mut body = Vec::with_capacity(4 + payload.len());
    push_bytes(&mut body, Some(payload));
    let resp = send_rpc_v(stream, 36, 0, corr_id, &body, timeout).await?;
    let mut p = 4usize;
    let ec = read_i16(&resp, &mut p)?;
    let errmsg = read_str(&resp, &mut p)?;
    let auth_bytes = read_bytes(&resp, &mut p)?.to_vec();
    if ec != 0 {
        let detail = if errmsg.is_empty() { format!("Kafka SASL auth failed (code {ec})") } else { format!("Kafka SASL auth failed ({ec}): {errmsg}") };
        return Err(ApiForgeError::Stream(detail));
    }
    Ok(auth_bytes)
}

/// Performs Kafka `SaslHandshake` (api_key 17) + `SaslAuthenticate` (api_key 36) for `PLAIN` or `SCRAM-SHA-256`.
pub async fn authenticate_kafka_sasl(
    stream: &mut DbStream, mechanism: &str, username: &str, password: &str, timeout: Duration,
) -> Result<(), ApiForgeError> {
    let mech = if mechanism.trim().is_empty() { "PLAIN".to_string() } else { mechanism.trim().to_ascii_uppercase() };
    if mech != "PLAIN" && mech != "SCRAM-SHA-256" {
        return Err(ApiForgeError::InvalidInput(format!("unsupported Kafka SASL mechanism: {mech}")));
    }
    let mut hs_body = Vec::new();
    push_str(&mut hs_body, &mech);
    let hs = send_rpc_v(stream, 17, 1, 90, &hs_body, timeout).await?;
    let mut p = 4usize;
    let ec = read_i16(&hs, &mut p)?;
    let cnt = read_i32(&hs, &mut p)?.clamp(0, 64) as usize;
    let mut supported = Vec::with_capacity(cnt);
    for _ in 0..cnt { supported.push(read_str(&hs, &mut p)?); }
    if ec != 0 {
        return Err(ApiForgeError::Stream(format!("Kafka SaslHandshake rejected {mech} (code {ec}, broker supports: {})", supported.join(", "))));
    }

    if mech == "PLAIN" {
        let mut token = Vec::with_capacity(2 + username.len() + password.len());
        token.push(0); token.extend_from_slice(username.as_bytes());
        token.push(0); token.extend_from_slice(password.as_bytes());
        let _ = sasl_auth_round(stream, 91, &token, timeout).await?;
        return Ok(());
    }

    let esc_user = username.replace('=', "=3D").replace(',', "=2C");
    let nonce = uuid::Uuid::new_v4().simple().to_string()[..24].to_string();
    let bare = format!("n={esc_user},r={nonce}");
    let sf_bytes = sasl_auth_round(stream, 91, format!("n,,{bare}").as_bytes(), timeout).await?;
    let server_first = String::from_utf8(sf_bytes).map_err(|_| ApiForgeError::Stream("non-UTF8 Kafka SCRAM challenge".into()))?;
    let (client_final, expected_sig) = scram_sha256_client_final(password, &nonce, &bare, &server_first)?;
    let fin_bytes = sasl_auth_round(stream, 92, client_final.as_bytes(), timeout).await?;
    let server_final = String::from_utf8(fin_bytes).map_err(|_| ApiForgeError::Stream("non-UTF8 Kafka SCRAM final".into()))?;
    let got_sig = server_final.split(',').find_map(|s| s.strip_prefix("v=")).unwrap_or("");
    if got_sig != expected_sig {
        return Err(ApiForgeError::Stream("Kafka SCRAM-SHA-256 server signature mismatch".into()));
    }
    Ok(())
}

fn read_zigzag_varint(b: &[u8], p: &mut usize) -> Option<i64> {
    let (mut u, mut shift) = (0u64, 0u32);
    for _ in 0..10 {
        let &byte = b.get(*p)?;
        *p += 1;
        u |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some(((u >> 1) as i64) ^ -((u & 1) as i64));
        }
        shift += 7;
    }
    None
}

fn decompress_snappy_block(input: &[u8]) -> Result<Vec<u8>, ApiForgeError> {
    let (mut pos, mut u_len, mut shift) = (0usize, 0usize, 0u32);
    loop {
        let &b = input.get(pos).ok_or_else(|| ApiForgeError::Stream("truncated Snappy length".into()))?;
        pos += 1;
        u_len |= usize::from(b & 0x7f) << shift;
        if b & 0x80 == 0 { break; }
        shift += 7;
        if shift >= 35 { return Err(ApiForgeError::Stream("Snappy length varint overflow".into())); }
    }
    if u_len > MAX_FRAME_BYTES {
        return Err(ApiForgeError::Stream("Snappy uncompressed length exceeds limit".into()));
    }
    let mut out = Vec::with_capacity(u_len);
    while pos < input.len() {
        let tag = input[pos]; pos += 1;
        match tag & 0x03 {
            0 => {
                let code = usize::from(tag >> 2);
                let lit_len = if code < 60 { code + 1 } else {
                    let nb = code - 59;
                    let s = take(input, &mut pos, nb, "snappy litlen")?;
                    s.iter().enumerate().fold(0usize, |a, (i, &x)| a | (usize::from(x) << (i * 8))) + 1
                };
                if out.len().saturating_add(lit_len) > MAX_FRAME_BYTES {
                    return Err(ApiForgeError::Stream("Snappy output exceeded limit".into()));
                }
                out.extend_from_slice(take(input, &mut pos, lit_len, "snappy literal")?);
            }
            kind => {
                let (len, off) = match kind {
                    1 => {
                        let lo = usize::from(take(input, &mut pos, 1, "snappy off1")?[0]);
                        (usize::from((tag >> 2) & 0x07) + 4, (usize::from(tag & 0xE0) << 3) | lo)
                    }
                    2 => {
                        let s = take(input, &mut pos, 2, "snappy off2")?;
                        (usize::from(tag >> 2) + 1, usize::from(u16::from_le_bytes([s[0], s[1]])))
                    }
                    _ => {
                        let s = take(input, &mut pos, 4, "snappy off4")?;
                        (usize::from(tag >> 2) + 1, u32::from_le_bytes([s[0], s[1], s[2], s[3]]) as usize)
                    }
                };
                if off == 0 || off > out.len() || out.len().saturating_add(len) > MAX_FRAME_BYTES {
                    return Err(ApiForgeError::Stream("invalid Snappy copy offset/length".into()));
                }
                for _ in 0..len { let b = out[out.len() - off]; out.push(b); }
            }
        }
    }
    if out.len() != u_len { return Err(ApiForgeError::Stream("Snappy uncompressed length mismatch".into())); }
    Ok(out)
}

/// Decompresses a Snappy raw block (or Kafka xerial-framed Snappy stream).
pub fn decompress_snappy(input: &[u8]) -> Result<Vec<u8>, ApiForgeError> {
    if input.len() >= 16 && &input[..8] == b"\x82SNAPPY\0" {
        let (mut p, mut out) = (16usize, Vec::new());
        while p + 4 <= input.len() {
            let clen = u32::from_be_bytes([input[p], input[p + 1], input[p + 2], input[p + 3]]) as usize;
            p += 4;
            if clen == 0 { break; }
            let chunk = take(input, &mut p, clen, "xerial snappy chunk")?;
            let dec = decompress_snappy_block(chunk)?;
            if out.len().saturating_add(dec.len()) > MAX_FRAME_BYTES {
                return Err(ApiForgeError::Stream("Snappy xerial output exceeded limit".into()));
            }
            out.extend_from_slice(&dec);
        }
        return Ok(out);
    }
    decompress_snappy_block(input)
}

/// Decodes Kafka RecordBatch v2 (`magic == 2`), supporting uncompressed, GZIP, and Snappy batches.
pub fn parse_record_batch_v2(base_offset: i64, batch: &[u8], max_msgs: usize, out: &mut Vec<KafkaMessageItem>) {
    if batch.len() < 49 || batch[4] != 2 { return; }
    let attrs = i16::from_be_bytes([batch[9], batch[10]]);
    let compression = attrs & 0x07;
    let rec_count = i32::from_be_bytes([batch[45], batch[46], batch[47], batch[48]]).clamp(0, 4096) as usize;
    let raw_recs = &batch[49..];
    let decompressed;
    let recs: &[u8] = match compression {
        0 => raw_recs,
        1 => {
            let mut dec = GzDecoder::new(raw_recs).take(MAX_FRAME_BYTES as u64);
            let mut buf = Vec::new();
            if dec.read_to_end(&mut buf).is_err() { return; }
            decompressed = buf;
            &decompressed
        }
        2 => {
            decompressed = match decompress_snappy(raw_recs) { Ok(v) => v, Err(_) => return };
            &decompressed
        }
        _ => return,
    };

    let mut p = 0usize;
    for _ in 0..rec_count {
        if out.len() >= max_msgs || p >= recs.len() { break; }
        let Some(rec_len) = read_zigzag_varint(recs, &mut p).and_then(|v| usize::try_from(v).ok()) else { break; };
        let Some(rec_end) = p.checked_add(rec_len).filter(|&e| e <= recs.len()) else { break; };
        let rec = &recs[p..rec_end];
        p = rec_end;
        let mut rp = 1usize; // skip attributes (1 byte)
        let Some(_ts_delta) = read_zigzag_varint(rec, &mut rp) else { break; };
        let Some(off_delta) = read_zigzag_varint(rec, &mut rp) else { break; };
        let Some(klen) = read_zigzag_varint(rec, &mut rp) else { break; };
        let key_b: &[u8] = if klen < 0 { &[] } else {
            let kn = klen as usize;
            let Some(ks) = rec.get(rp..rp.saturating_add(kn)) else { break; };
            rp += kn; ks
        };
        let Some(vlen) = read_zigzag_varint(rec, &mut rp) else { break; };
        let val_b: &[u8] = if vlen < 0 { &[] } else {
            let vn = vlen as usize;
            let Some(vs) = rec.get(rp..rp.saturating_add(vn)) else { break; };
            vs
        };
        out.push(KafkaMessageItem {
            offset: base_offset.saturating_add(off_delta),
            key: String::from_utf8_lossy(key_b).into_owned(),
            value: String::from_utf8_lossy(val_b).into_owned(),
            size_bytes: key_b.len() + val_b.len(),
        });
    }
}

#[cfg(test)]
#[path = "kafka_sasl_tests.rs"]
mod tests;
