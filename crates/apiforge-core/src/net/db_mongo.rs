use std::num::NonZeroU32;
use std::time::{Duration, Instant};

use ring::{digest, hmac, pbkdf2};
use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::db_tls::{upgrade_to_tls, DbStream};

const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;
const MAX_BSON_DEPTH: u8 = 32;
const MAX_SCRAM_ITERS: u32 = 1_000_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MongoTarget {
    pub host: String, pub port: u16, pub username: String, pub password: String,
    pub database: String, pub auth_source: String, pub use_tls: bool, pub is_srv: bool,
}

fn pct_decode(raw: &str) -> String {
    let b = raw.as_bytes();
    let (mut out, mut i) = (Vec::with_capacity(b.len()), 0usize);
    let hex = |c: u8| match c { b'0'..=b'9' => Some(c - b'0'), b'a'..=b'f' => Some(c - b'a' + 10), b'A'..=b'F' => Some(c - b'A' + 10), _ => None };
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) { out.push((h << 4) | l); i += 3; continue; }
        }
        out.push(b[i]); i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Parses `mongodb://`, `mongodb+srv://`, or plain `host` + `DbQueryRequest` fields.
pub fn parse_mongo_target(req: &DbQueryRequest, default_port: u16) -> Result<MongoTarget, ApiForgeError> {
    let raw = req.host.trim();
    let (mut host, mut port, mut user, mut pass, mut db, mut auth_src) = (
        raw.to_string(), if default_port == 0 { 27017 } else { default_port },
        req.username.trim().to_string(), req.password.clone(), req.database.trim().to_string(), String::new(),
    );
    let (mut use_tls, mut is_srv, mut tls_explicit) = (req.use_tls, false, None::<bool>);
    if let Some((srv, rest)) = raw.strip_prefix("mongodb+srv://").map(|r| (true, r)).or_else(|| raw.strip_prefix("mongodb://").map(|r| (false, r))) {
        is_srv = srv; if srv { use_tls = true; }
        let (auth_and_path, query) = rest.split_once('?').unwrap_or((rest, ""));
        let (authority, path) = auth_and_path.split_once('/').unwrap_or((auth_and_path, ""));
        let hosts_part = if let Some((ui, h)) = authority.rsplit_once('@') {
            let (u, p) = ui.split_once(':').unwrap_or((ui, ""));
            if !u.is_empty() { user = pct_decode(u); }
            if !p.is_empty() { pass = pct_decode(p); }
            h
        } else { authority };
        let first_host = hosts_part.split(',').next().unwrap_or("").trim();
        if first_host.is_empty() { return Err(ApiForgeError::InvalidUrl("MongoDB URI missing host".into())); }
        if let Some((ip, tail)) = first_host.strip_prefix('[').and_then(|h| h.split_once(']')) {
            host = ip.to_string();
            if let Some(p) = tail.strip_prefix(':').and_then(|ps| ps.parse::<u16>().ok()) { port = p; }
        } else if let Some((h, ps)) = first_host.rsplit_once(':') {
            host = h.to_string();
            if let Ok(p) = ps.parse::<u16>() { port = p; }
        } else { host = first_host.to_string(); }
        if !path.trim().is_empty() { db = pct_decode(path.trim_matches('/')); }
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            let kl = k.to_ascii_lowercase();
            if kl == "authsource" && !v.is_empty() { auth_src = v.into_owned(); }
            else if kl == "tls" || kl == "ssl" { tls_explicit = Some(v.eq_ignore_ascii_case("true") || v == "1"); }
        }
        if let Some(t) = tls_explicit { use_tls = t || req.use_tls; }
    }
    if db.is_empty() { db = "admin".into(); }
    if auth_src.is_empty() { auth_src = db.clone(); }
    Ok(MongoTarget { host, port, username: user, password: pass, database: db, auth_source: auth_src, use_tls, is_srv })
}

fn b64_encode(bytes: &[u8]) -> String {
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

fn b64_decode(input: &str) -> Result<Vec<u8>, ApiForgeError> {
    let (mut out, mut buf, mut bits) = (Vec::with_capacity(input.len() * 3 / 4), 0u32, 0u8);
    for b in input.bytes() {
        if b == b'=' || b.is_ascii_whitespace() { continue; }
        let v = match b {
            b'A'..=b'Z' => b - b'A', b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52, b'+' => 62, b'/' => 63,
            _ => return Err(ApiForgeError::Stream("invalid base64 in SCRAM payload".into())),
        };
        buf = (buf << 6) | u32::from(v); bits += 6;
        if bits >= 8 { bits -= 8; out.push(((buf >> bits) & 0xff) as u8); }
    }
    Ok(out)
}

fn decode_hex_bytes(s: &str) -> Option<Vec<u8>> {
    let b = s.as_bytes();
    if !b.len().is_multiple_of(2) { return None; }
    let nib = |c: u8| match c { b'0'..=b'9' => Some(c - b'0'), b'a'..=b'f' => Some(c - b'a' + 10), b'A'..=b'F' => Some(c - b'A' + 10), _ => None };
    b.as_chunks::<2>().0.iter().map(|&[h, l]| Some((nib(h)? << 4) | nib(l)?)).collect()
}

/// Computes SCRAM-SHA-256 client-final message and expected server signature using `ring`.
pub fn scram_sha256_client_final(password: &str, client_nonce: &str, client_first_bare: &str, server_first: &str) -> Result<(String, String), ApiForgeError> {
    let (mut full_nonce, mut salt_b64, mut iters) = ("", "", 0u32);
    for part in server_first.split(',') {
        if let Some(v) = part.strip_prefix("r=") { full_nonce = v; }
        else if let Some(v) = part.strip_prefix("s=") { salt_b64 = v; }
        else if let Some(v) = part.strip_prefix("i=") { iters = v.parse().unwrap_or(0); }
    }
    let nz = NonZeroU32::new(iters).filter(|n| n.get() <= MAX_SCRAM_ITERS)
        .ok_or_else(|| ApiForgeError::Stream("invalid SCRAM-SHA-256 iteration count".into()))?;
    if !full_nonce.starts_with(client_nonce) || salt_b64.is_empty() {
        return Err(ApiForgeError::Stream("invalid SCRAM-SHA-256 server challenge".into()));
    }
    let salt = b64_decode(salt_b64)?;
    let mut salted = [0u8; 32];
    pbkdf2::derive(pbkdf2::PBKDF2_HMAC_SHA256, nz, &salt, password.as_bytes(), &mut salted);
    let client_key = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &salted), b"Client Key");
    let stored_key = digest::digest(&digest::SHA256, client_key.as_ref());
    let no_proof = format!("c=biws,r={full_nonce}");
    let auth_msg = format!("{client_first_bare},{server_first},{no_proof}");
    let client_sig = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, stored_key.as_ref()), auth_msg.as_bytes());
    let mut proof = [0u8; 32];
    for (d, (&ck, &cs)) in proof.iter_mut().zip(client_key.as_ref().iter().zip(client_sig.as_ref().iter())) { *d = ck ^ cs; }
    let server_key = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &salted), b"Server Key");
    let expected_sig = b64_encode(hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, server_key.as_ref()), auth_msg.as_bytes()).as_ref());
    Ok((format!("{no_proof},p={}", b64_encode(&proof)), expected_sig))
}

fn push_bson_elem(out: &mut Vec<u8>, key: &str, val: &Value, depth: u8) -> Result<(), ApiForgeError> {
    if depth > MAX_BSON_DEPTH || key.contains('\0') { return Err(ApiForgeError::InvalidInput("invalid BSON key or nesting".into())); }
    let pk = |b: &mut Vec<u8>, tag: u8| { b.push(tag); b.extend_from_slice(key.as_bytes()); b.push(0); };
    match val {
        Value::Null => pk(out, 0x0A),
        Value::Bool(b) => { pk(out, 0x08); out.push(u8::from(*b)); }
        Value::Number(n) => match n.as_i64() {
            Some(i) => if let Ok(v) = i32::try_from(i) { pk(out, 0x10); out.extend_from_slice(&v.to_le_bytes()); } else { pk(out, 0x12); out.extend_from_slice(&i.to_le_bytes()); },
            None => { pk(out, 0x01); out.extend_from_slice(&n.as_f64().unwrap_or(0.0).to_le_bytes()); }
        },
        Value::String(s) => { pk(out, 0x02); out.extend_from_slice(&((s.len() + 1) as i32).to_le_bytes()); out.extend_from_slice(s.as_bytes()); out.push(0); }
        Value::Object(m) => { pk(out, 0x03); out.extend_from_slice(&encode_bson_map(m, depth + 1)?); }
        Value::Array(arr) => {
            pk(out, 0x04); let mut sub = vec![0u8; 4];
            for (i, item) in arr.iter().enumerate() { push_bson_elem(&mut sub, &i.to_string(), item, depth + 1)?; }
            sub.push(0); let l = (sub.len() as i32).to_le_bytes(); sub[..4].copy_from_slice(&l); out.extend_from_slice(&sub);
        }
    }
    Ok(())
}

pub fn encode_bson_map(map: &Map<String, Value>, depth: u8) -> Result<Vec<u8>, ApiForgeError> {
    let mut buf = vec![0u8; 4];
    for (k, v) in map { if k != "$db" { push_bson_elem(&mut buf, k, v, depth)?; } }
    if let Some(db_val) = map.get("$db") { push_bson_elem(&mut buf, "$db", db_val, depth)?; }
    buf.push(0); let l = (buf.len() as i32).to_le_bytes(); buf[..4].copy_from_slice(&l); Ok(buf)
}

fn encode_sasl_bson(cmd: &str, conv_id: Option<i32>, mech: Option<&str>, payload: &[u8], db: &str) -> Vec<u8> {
    let mut buf = vec![0u8; 4];
    let push_i32 = |b: &mut Vec<u8>, k: &str, v: i32| { b.push(0x10); b.extend_from_slice(k.as_bytes()); b.push(0); b.extend_from_slice(&v.to_le_bytes()); };
    let push_str = |b: &mut Vec<u8>, k: &str, s: &str| { b.push(0x02); b.extend_from_slice(k.as_bytes()); b.push(0); b.extend_from_slice(&((s.len() + 1) as i32).to_le_bytes()); b.extend_from_slice(s.as_bytes()); b.push(0); };
    push_i32(&mut buf, cmd, 1);
    if let Some(cid) = conv_id { push_i32(&mut buf, "conversationId", cid); }
    if let Some(m) = mech { push_str(&mut buf, "mechanism", m); push_i32(&mut buf, "autoAuthorize", 1); }
    buf.push(0x05); buf.extend_from_slice(b"payload\0");
    buf.extend_from_slice(&(payload.len() as i32).to_le_bytes()); buf.push(0x00); buf.extend_from_slice(payload);
    push_str(&mut buf, "$db", db);
    buf.push(0); let l = (buf.len() as i32).to_le_bytes(); buf[..4].copy_from_slice(&l); buf
}

fn read_cstr(buf: &[u8], pos: &mut usize) -> Result<String, ApiForgeError> {
    let rel = buf.get(*pos..).and_then(|s| s.iter().position(|&b| b == 0)).ok_or_else(|| ApiForgeError::Stream("unterminated BSON cstring".into()))?;
    let s = String::from_utf8_lossy(&buf[*pos..*pos + rel]).into_owned(); *pos += rel + 1; Ok(s)
}

fn hex_slice(b: &[u8], pos: &mut usize, n: usize) -> Value {
    let s: String = b[*pos..*pos + n].iter().map(|x| format!("{x:02x}")).collect(); *pos += n; Value::String(s)
}

pub fn decode_bson_doc(buf: &[u8], pos: &mut usize, depth: u8) -> Result<Value, ApiForgeError> {
    if depth > MAX_BSON_DEPTH || *pos + 5 > buf.len() { return Err(ApiForgeError::Stream("invalid BSON document".into())); }
    let start = *pos; let doc_len = i32::from_le_bytes([buf[start], buf[start + 1], buf[start + 2], buf[start + 3]]);
    if doc_len < 5 || start.saturating_add(doc_len as usize) > buf.len() { return Err(ApiForgeError::Stream("invalid BSON length".into())); }
    let end = start + doc_len as usize; *pos += 4;
    let mut map = Map::new();
    while *pos + 1 < end {
        let tag = buf[*pos]; *pos += 1; let key = read_cstr(buf, pos)?;
        let val = match tag {
            0x01 if *pos + 8 <= end => { let v = f64::from_le_bytes(buf[*pos..*pos + 8].try_into().unwrap_or([0; 8])); *pos += 8; json!(v) }
            0x02 | 0x0D | 0x0E if *pos + 4 <= end => {
                let n = i32::from_le_bytes(buf[*pos..*pos + 4].try_into().unwrap_or([0; 4])); *pos += 4;
                if n < 1 || pos.saturating_add(n as usize) > end { return Err(ApiForgeError::Stream("truncated BSON string".into())); }
                let s = String::from_utf8_lossy(&buf[*pos..*pos + n as usize - 1]).into_owned(); *pos += n as usize; Value::String(s)
            }
            0x03 => decode_bson_doc(buf, pos, depth + 1)?,
            0x04 => {
                let mut pairs: Vec<(usize, Value)> = match decode_bson_doc(buf, pos, depth + 1)? { Value::Object(m) => m.into_iter().map(|(k, v)| (k.parse().unwrap_or(usize::MAX), v)).collect(), _ => Vec::new() };
                pairs.sort_by_key(|(i, _)| *i); Value::Array(pairs.into_iter().map(|(_, v)| v).collect())
            }
            0x05 if *pos + 5 <= end => {
                let n = i32::from_le_bytes(buf[*pos..*pos + 4].try_into().unwrap_or([0; 4])); *pos += 5;
                if n < 0 || pos.saturating_add(n as usize) > end { return Err(ApiForgeError::Stream("truncated BSON binary".into())); }
                hex_slice(buf, pos, n as usize)
            }
            0x06 | 0x0A => Value::Null,
            0x07 if *pos + 12 <= end => hex_slice(buf, pos, 12),
            0x08 if *pos < end => { let b = buf[*pos] != 0; *pos += 1; Value::Bool(b) }
            0x09 | 0x11 | 0x12 if *pos + 8 <= end => { let v = i64::from_le_bytes(buf[*pos..*pos + 8].try_into().unwrap_or([0; 8])); *pos += 8; Value::from(v) }
            0x0B => { let (p, o) = (read_cstr(buf, pos)?, read_cstr(buf, pos)?); Value::String(format!("/{p}/{o}")) }
            0x10 if *pos + 4 <= end => { let v = i32::from_le_bytes(buf[*pos..*pos + 4].try_into().unwrap_or([0; 4])); *pos += 4; Value::from(v) }
            0x13 if *pos + 16 <= end => hex_slice(buf, pos, 16),
            0x7F => Value::String("MaxKey".into()), 0xFF => Value::String("MinKey".into()),
            other => return Err(ApiForgeError::Stream(format!("unsupported BSON type 0x{other:02x}"))),
        };
        map.insert(key, val);
    }
    *pos = end; Ok(Value::Object(map))
}

async fn send_op_msg(stream: &mut DbStream, req_id: i32, bson: &[u8], timeout: Duration) -> Result<Value, ApiForgeError> {
    let mut frame = Vec::with_capacity(21 + bson.len());
    for n in [(21 + bson.len()) as i32, req_id, 0, 2013, 0] { frame.extend_from_slice(&n.to_le_bytes()); }
    frame.push(0u8); frame.extend_from_slice(bson);
    tokio::time::timeout(timeout, stream.write_all(&frame)).await.map_err(|_| ApiForgeError::Stream("MongoDB write timed out".into()))?.map_err(|e| ApiForgeError::Stream(format!("MongoDB write failed: {e}")))?;
    let mut hdr = [0u8; 16];
    tokio::time::timeout(timeout, stream.read_exact(&mut hdr)).await.map_err(|_| ApiForgeError::Stream("MongoDB header timed out".into()))?.map_err(|e| ApiForgeError::Stream(format!("MongoDB header failed: {e}")))?;
    let (total, opcode) = (i32::from_le_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as usize, i32::from_le_bytes([hdr[12], hdr[13], hdr[14], hdr[15]]));
    if !(21..=MAX_FRAME_BYTES).contains(&total) || opcode != 2013 { return Err(ApiForgeError::Stream(format!("unexpected MongoDB reply (len={total}, op={opcode})"))); }
    let mut body = vec![0u8; total - 16];
    tokio::time::timeout(timeout, stream.read_exact(&mut body)).await.map_err(|_| ApiForgeError::Stream("MongoDB body timed out".into()))?.map_err(|e| ApiForgeError::Stream(format!("MongoDB body failed: {e}")))?;
    if body.get(4) != Some(&0) { return Err(ApiForgeError::Stream("unsupported MongoDB OP_MSG section".into())); }
    let mut pos = 5usize; decode_bson_doc(&body, &mut pos, 0)
}

fn mongo_ok(val: &Value) -> bool { val.get("ok").and_then(|v| v.as_f64().or_else(|| v.as_i64().map(|n| n as f64))).unwrap_or(1.0) >= 1.0 }

pub(crate) fn extract_sasl_text(val: &Value) -> Result<String, ApiForgeError> {
    let raw = val.get("payload").and_then(Value::as_str).unwrap_or("");
    let bytes = decode_hex_bytes(raw).unwrap_or_else(|| raw.as_bytes().to_vec());
    String::from_utf8(bytes).map_err(|_| ApiForgeError::Stream("non-UTF8 MongoDB SCRAM payload".into()))
}

async fn authenticate_scram(stream: &mut DbStream, t: &MongoTarget, timeout: Duration) -> Result<(), ApiForgeError> {
    let esc_user = t.username.replace('=', "=3D").replace(',', "=2C");
    let nonce = uuid::Uuid::new_v4().simple().to_string()[..24].to_string();
    let bare = format!("n={esc_user},r={nonce}");
    let r1 = send_op_msg(stream, 1, &encode_sasl_bson("saslStart", None, Some("SCRAM-SHA-256"), format!("n,,{bare}").as_bytes(), &t.auth_source), timeout).await?;
    if !mongo_ok(&r1) { return Err(ApiForgeError::Stream(r1.get("errmsg").and_then(Value::as_str).unwrap_or("MongoDB saslStart failed").into())); }
    let conv_id = r1.get("conversationId").and_then(Value::as_i64).unwrap_or(1) as i32;
    let (client_final, expected_sig) = scram_sha256_client_final(&t.password, &nonce, &bare, &extract_sasl_text(&r1)?)?;
    let r2 = send_op_msg(stream, 2, &encode_sasl_bson("saslContinue", Some(conv_id), None, client_final.as_bytes(), &t.auth_source), timeout).await?;
    if !mongo_ok(&r2) { return Err(ApiForgeError::Stream(r2.get("errmsg").and_then(Value::as_str).unwrap_or("MongoDB saslContinue failed").into())); }
    if extract_sasl_text(&r2)?.split(',').find_map(|p| p.strip_prefix("v=")).unwrap_or("") != expected_sig {
        return Err(ApiForgeError::Stream("MongoDB SCRAM-SHA-256 server signature mismatch".into()));
    }
    if !r2.get("done").and_then(Value::as_bool).unwrap_or(false) {
        let r3 = send_op_msg(stream, 3, &encode_sasl_bson("saslContinue", Some(conv_id), None, b"", &t.auth_source), timeout).await?;
        if !mongo_ok(&r3) { return Err(ApiForgeError::Stream(r3.get("errmsg").and_then(Value::as_str).unwrap_or("MongoDB auth finalize failed").into())); }
    }
    Ok(())
}

/// Executes a MongoDB JSON command via `OP_MSG` with optional TLS, URI/SRV parsing, and SCRAM-SHA-256.
pub async fn execute_mongodb_cmd(req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant) -> Result<DbQueryResponse, ApiForgeError> {
    let target = parse_mongo_target(req, port)?;
    let mut cmd_map = if req.command.trim().is_empty() {
        let mut m = Map::new(); m.insert("ping".into(), Value::from(1)); m
    } else {
        match serde_json::from_str::<Value>(req.command.trim()) {
            Ok(Value::Object(m)) => m,
            Ok(_) => return Err(ApiForgeError::InvalidInput("MongoDB command must be a JSON object".into())),
            Err(e) => return Err(ApiForgeError::InvalidInput(format!("invalid MongoDB JSON command: {e}"))),
        }
    };
    cmd_map.entry("$db".to_string()).or_insert_with(|| Value::String(target.database.clone()));
    let tcp = tokio::time::timeout(timeout, TcpStream::connect((target.host.as_str(), target.port))).await
        .map_err(|_| ApiForgeError::Stream("MongoDB connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("MongoDB connect failed: {e}")))?;
    let mut stream = if target.use_tls { upgrade_to_tls(tcp, &target.host, req.verify_tls, timeout).await? } else { DbStream::Plain(tcp) };
    let banner = format!(
        "MongoDB{} OP_MSG ({}:{}/{}){}{}",
        if target.is_srv { "+SRV" } else { "" }, target.host, target.port, target.database,
        if target.use_tls { " [TLS]" } else { "" }, if !target.username.is_empty() { " [SCRAM-SHA-256]" } else { "" }
    );
    if !target.username.is_empty() {
        let auth_res = authenticate_scram(&mut stream, &target, timeout).await;
        if let Err(e) = auth_res {
            let msg = e.to_string();
            return Ok(DbQueryResponse { ok: false, engine: "mongodb".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result: json!({ "mongoError": msg }), raw_text: msg.clone(), error: Some(msg) });
        }
    }
    let result = send_op_msg(&mut stream, 4, &encode_bson_map(&cmd_map, 0)?, timeout).await?;
    let ok_flag = mongo_ok(&result);
    let error = (!ok_flag).then(|| result.get("errmsg").and_then(Value::as_str).unwrap_or("MongoDB command failed").to_string());
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
    Ok(DbQueryResponse { ok: ok_flag, engine: "mongodb".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result, raw_text, error })
}

#[cfg(test)]
#[path = "db_mongo_tests.rs"]
mod tests;
