use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::auth_extra::md5;
use crate::net::aws_sigv4::{hex_lower, hmac_sha256, sha256};
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::db_tls::{negotiate_pg_tls, DbStream};

const MAX_MSG_BYTES: usize = 4 * 1024 * 1024;
const MAX_ROWS: usize = 500;
const MAX_SCRAM_ITERS: u32 = 1_000_000;

fn b64_encode(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16)
            | (if c.len() > 1 { u32::from(c[1]) << 8 } else { 0 })
            | (if c.len() > 2 { u32::from(c[2]) } else { 0 });
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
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
            _ => return Err(ApiForgeError::Stream("invalid base64 in SCRAM challenge".into())),
        };
        buf = (buf << 6) | u32::from(v); bits += 6;
        if bits >= 8 { bits -= 8; out.push(((buf >> bits) & 0xff) as u8); }
    }
    Ok(out)
}

fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut u = hmac_sha256(password, &[salt, &1u32.to_be_bytes()].concat());
    let mut out = u;
    for _ in 1..iterations {
        u = hmac_sha256(password, &u);
        for (dst, &b) in out.iter_mut().zip(u.iter()) { *dst ^= b; }
    }
    out
}

fn pg_md5_password(user: &str, password: &str, salt: &[u8; 4]) -> String {
    let inner = hex_lower(&md5(&[password.as_bytes(), user.as_bytes()].concat()));
    format!("md5{}", hex_lower(&md5(&[inner.as_bytes(), salt].concat())))
}

async fn write_msg<S: AsyncWrite + Unpin>(stream: &mut S, tag: u8, payload: &[u8], timeout: Duration) -> Result<(), ApiForgeError> {
    let mut buf = Vec::with_capacity(5 + payload.len());
    buf.push(tag);
    buf.extend_from_slice(&((payload.len() + 4) as u32).to_be_bytes());
    buf.extend_from_slice(payload);
    tokio::time::timeout(timeout, stream.write_all(&buf)).await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL write failed: {e}")))
}

async fn read_msg<S: AsyncRead + Unpin>(stream: &mut S, timeout: Duration) -> Result<(u8, Vec<u8>), ApiForgeError> {
    let mut hdr = [0u8; 5];
    tokio::time::timeout(timeout, stream.read_exact(&mut hdr)).await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL read timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL header read failed: {e}")))?;
    let total = u32::from_be_bytes([hdr[1], hdr[2], hdr[3], hdr[4]]) as usize;
    if !(4..=MAX_MSG_BYTES).contains(&total) {
        return Err(ApiForgeError::Stream(format!("invalid PostgreSQL message length: {total}")));
    }
    let mut payload = vec![0u8; total - 4];
    if !payload.is_empty() {
        tokio::time::timeout(timeout, stream.read_exact(&mut payload)).await
            .map_err(|_| ApiForgeError::Stream("PostgreSQL payload read timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL payload read failed: {e}")))?;
    }
    Ok((hdr[0], payload))
}

fn read_cstr(buf: &[u8], pos: &mut usize) -> String {
    if *pos >= buf.len() { return String::new(); }
    let rel = buf[*pos..].iter().position(|&b| b == 0).unwrap_or(buf.len() - *pos);
    let s = String::from_utf8_lossy(&buf[*pos..*pos + rel]).into_owned();
    *pos = (*pos + rel + 1).min(buf.len());
    s
}

fn parse_pg_error(payload: &[u8]) -> String {
    let (mut pos, mut sev, mut code, mut msg) = (0usize, String::new(), String::new(), String::new());
    while pos < payload.len() && payload[pos] != 0 {
        let f = payload[pos]; pos += 1;
        let v = read_cstr(payload, &mut pos);
        match f { b'S' => sev = v, b'C' => code = v, b'M' => msg = v, _ => {} }
    }
    match (sev.is_empty(), code.is_empty()) {
        (false, false) => format!("{sev} ({code}): {msg}"),
        (false, true) => format!("{sev}: {msg}"),
        _ if !msg.is_empty() => msg,
        _ => "PostgreSQL error".into(),
    }
}

fn parse_row_desc(payload: &[u8]) -> Vec<String> {
    if payload.len() < 2 { return Vec::new(); }
    let count = usize::from(u16::from_be_bytes([payload[0], payload[1]]));
    let (mut pos, mut cols) = (2usize, Vec::with_capacity(count.min(1024)));
    for i in 0..count {
        if pos >= payload.len() { break; }
        let name = read_cstr(payload, &mut pos);
        pos = pos.saturating_add(18).min(payload.len());
        cols.push(if name.is_empty() { format!("col_{i}") } else { name });
    }
    cols
}

fn parse_data_row(payload: &[u8], columns: &[String]) -> Value {
    let mut map = Map::new();
    if payload.len() < 2 { return Value::Object(map); }
    let (count, mut pos) = (usize::from(u16::from_be_bytes([payload[0], payload[1]])), 2usize);
    for i in 0..count {
        if pos + 4 > payload.len() { break; }
        let len = i32::from_be_bytes([payload[pos], payload[pos + 1], payload[pos + 2], payload[pos + 3]]);
        pos += 4;
        let val = if len < 0 { Value::Null } else {
            let n = (len as usize).min(payload.len() - pos);
            let s = String::from_utf8_lossy(&payload[pos..pos + n]).into_owned();
            pos += n;
            Value::String(s)
        };
        let base = columns.get(i).map(String::as_str).unwrap_or("col");
        let key = if !map.contains_key(base) { base.to_string() } else { format!("{base}_{}", i + 1) };
        map.insert(key, val);
    }
    Value::Object(map)
}

fn scram_client_final(
    password: &str, client_nonce: &str, client_first_bare: &str, server_first: &str,
) -> Result<(String, String), ApiForgeError> {
    let (mut full_nonce, mut salt_b64, mut iters) = ("", "", 0u32);
    for part in server_first.split(',') {
        if let Some(v) = part.strip_prefix("r=") { full_nonce = v; }
        else if let Some(v) = part.strip_prefix("s=") { salt_b64 = v; }
        else if let Some(v) = part.strip_prefix("i=") { iters = v.parse().unwrap_or(0); }
    }
    if !full_nonce.starts_with(client_nonce) || salt_b64.is_empty() || iters == 0 || iters > MAX_SCRAM_ITERS {
        return Err(ApiForgeError::Stream("invalid SCRAM-SHA-256 server challenge".into()));
    }
    let salted = pbkdf2_hmac_sha256(password.as_bytes(), &b64_decode(salt_b64)?, iters);
    let client_key = hmac_sha256(&salted, b"Client Key");
    let no_proof = format!("c=biws,r={full_nonce}");
    let auth_msg = format!("{client_first_bare},{server_first},{no_proof}");
    let client_sig = hmac_sha256(&sha256(&client_key), auth_msg.as_bytes());
    let mut proof = [0u8; 32];
    for (dst, (&ck, &cs)) in proof.iter_mut().zip(client_key.iter().zip(client_sig.iter())) { *dst = ck ^ cs; }
    let expected_sig = b64_encode(&hmac_sha256(&hmac_sha256(&salted, b"Server Key"), auth_msg.as_bytes()));
    Ok((format!("{no_proof},p={}", b64_encode(&proof)), expected_sig))
}

fn pg_err(banner: String, started: Instant, msg: String) -> DbQueryResponse {
    let result = json!({ "postgresError": msg });
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| msg.clone());
    DbQueryResponse { ok: false, engine: "postgres".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result, raw_text, error: Some(msg) }
}

fn pg_ok(banner: String, started: Instant, result: Value) -> DbQueryResponse {
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_default();
    DbQueryResponse { ok: true, engine: "postgres".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result, raw_text, error: None }
}

pub async fn execute_postgres_query(
    req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant,
) -> Result<DbQueryResponse, ApiForgeError> {
    let host = req.host.trim();
    let user = if req.username.trim().is_empty() { "postgres" } else { req.username.trim() };
    let db = if req.database.trim().is_empty() { user } else { req.database.trim() };
    let base_banner = format!("PostgreSQL ({host}:{port}){}", if req.use_tls { " [TLS]" } else { "" });
    let tcp = tokio::time::timeout(timeout, TcpStream::connect((host, port))).await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL connect failed: {e}")))?;
    let mut stream = if req.use_tls {
        negotiate_pg_tls(tcp, host, req.verify_tls, timeout).await?
    } else {
        DbStream::Plain(tcp)
    };

    let mut startup = vec![0u8; 4];
    startup.extend_from_slice(&196_608u32.to_be_bytes());
    for (k, v) in [("user", user), ("database", db), ("client_encoding", "UTF8")] {
        startup.extend_from_slice(k.as_bytes()); startup.push(0);
        startup.extend_from_slice(v.as_bytes()); startup.push(0);
    }
    startup.push(0);
    let slen = (startup.len() as u32).to_be_bytes();
    startup[..4].copy_from_slice(&slen);
    tokio::time::timeout(timeout, stream.write_all(&startup)).await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL startup write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL startup write failed: {e}")))?;

    let (mut server_ver, mut scram_ctx) = (String::new(), None::<(String, String, Option<String>)>);
    loop {
        let (tag, payload) = read_msg(&mut stream, timeout).await?;
        match tag {
            b'R' => {
                if payload.len() < 4 { return Err(ApiForgeError::Stream("truncated PG auth message".into())); }
                match u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]) {
                    0 => {}
                    3 => write_msg(&mut stream, b'p', &[req.password.as_bytes(), &[0]].concat(), timeout).await?,
                    5 => {
                        if payload.len() < 8 { return Err(ApiForgeError::Stream("truncated PG MD5 salt".into())); }
                        let pw = pg_md5_password(user, &req.password, &[payload[4], payload[5], payload[6], payload[7]]);
                        write_msg(&mut stream, b'p', &[pw.as_bytes(), &[0]].concat(), timeout).await?;
                    }
                    10 => {
                        if !String::from_utf8_lossy(&payload[4..]).split('\0').any(|m| m == "SCRAM-SHA-256") {
                            return Ok(pg_err(base_banner, started, "server does not support SCRAM-SHA-256".into()));
                        }
                        let nonce = uuid::Uuid::new_v4().simple().to_string()[..24].to_string();
                        let (bare, first) = (format!("n=,r={nonce}"), format!("n,,n=,r={nonce}"));
                        let mut p = b"SCRAM-SHA-256\0".to_vec();
                        p.extend_from_slice(&(first.len() as i32).to_be_bytes());
                        p.extend_from_slice(first.as_bytes());
                        write_msg(&mut stream, b'p', &p, timeout).await?;
                        scram_ctx = Some((nonce, bare, None));
                    }
                    11 => {
                        let sf = std::str::from_utf8(&payload[4..]).map_err(|_| ApiForgeError::Stream("non-UTF8 SCRAM challenge".into()))?;
                        let (nonce, bare, exp) = scram_ctx.as_mut().ok_or_else(|| ApiForgeError::Stream("unexpected SASLContinue".into()))?;
                        let (final_msg, expected_sig) = scram_client_final(&req.password, nonce, bare, sf)?;
                        *exp = Some(expected_sig);
                        write_msg(&mut stream, b'p', final_msg.as_bytes(), timeout).await?;
                    }
                    12 => {
                        let got = std::str::from_utf8(&payload[4..]).unwrap_or("").split(',').find_map(|p| p.strip_prefix("v=")).unwrap_or("");
                        if got.is_empty() || scram_ctx.as_ref().and_then(|c| c.2.as_deref()).unwrap_or("") != got {
                            return Ok(pg_err(base_banner, started, "SCRAM-SHA-256 server signature mismatch".into()));
                        }
                    }
                    other => return Ok(pg_err(base_banner, started, format!("unsupported PostgreSQL auth code: {other}"))),
                }
            }
            b'S' => { let mut pos = 0; if read_cstr(&payload, &mut pos) == "server_version" { server_ver = read_cstr(&payload, &mut pos); } }
            b'E' => return Ok(pg_err(base_banner, started, parse_pg_error(&payload))),
            b'Z' => break,
            _ => {}
        }
    }

    let banner = if server_ver.is_empty() { base_banner } else { format!("PostgreSQL {server_ver} ({host}:{port}){}", if req.use_tls { " [TLS]" } else { "" }) };
    let sql = req.command.trim();
    if sql.is_empty() {
        let _ = write_msg(&mut stream, b'X', &[], Duration::from_millis(500)).await;
        return Ok(pg_ok(banner, started, json!({ "columns": [], "rows": [], "rowCount": 0, "commandTag": "", "serverVersion": server_ver })));
    }
    write_msg(&mut stream, b'Q', &[sql.as_bytes(), &[0]].concat(), timeout).await?;
    let (mut columns, mut rows, mut cmd_tag, mut err_msg) = (Vec::new(), Vec::new(), String::new(), None);
    loop {
        let (tag, payload) = read_msg(&mut stream, timeout).await?;
        match tag {
            b'T' => columns = parse_row_desc(&payload),
            b'D' if rows.len() < MAX_ROWS => rows.push(parse_data_row(&payload, &columns)),
            b'C' => { let mut p = 0; cmd_tag = read_cstr(&payload, &mut p); }
            b'I' => cmd_tag = "EMPTY".into(),
            b'E' => err_msg = Some(parse_pg_error(&payload)),
            b'Z' => break,
            _ => {}
        }
    }
    let _ = write_msg(&mut stream, b'X', &[], Duration::from_millis(500)).await;
    if let Some(msg) = err_msg { return Ok(pg_err(banner, started, msg)); }
    Ok(pg_ok(banner, started, json!({ "columns": columns, "rows": rows, "rowCount": rows.len(), "commandTag": cmd_tag, "serverVersion": server_ver })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn verifies_md5_pbkdf2_and_scram_rfc7677() {
        assert_eq!(pg_md5_password("postgres", "secret", &[1, 2, 3, 4]).len(), 35);
        assert_eq!(hex_lower(&pbkdf2_hmac_sha256(b"password", b"salt", 2)), "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43");
        let (cf, sig) = scram_client_final("pencil", "rOprNGfwEbeRWgbNEkqO", "n=user,r=rOprNGfwEbeRWgbNEkqO", "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096").expect("scram");
        assert!(cf.ends_with(",p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=") && sig == "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=");
    }

    #[tokio::test]
    async fn executes_md5_auth_and_select_over_loopback() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("accept");
            let mut slen = [0u8; 4]; s.read_exact(&mut slen).await.expect("slen");
            let mut sbody = vec![0u8; u32::from_be_bytes(slen) as usize - 4];
            s.read_exact(&mut sbody).await.expect("sbody");
            let t = Duration::from_secs(2);
            write_msg(&mut s, b'R', &[0, 0, 0, 5, 1, 2, 3, 4], t).await.expect("md5");
            let (ptag, pbody) = read_msg(&mut s, t).await.expect("pw");
            assert_eq!((ptag, String::from_utf8_lossy(&pbody).trim_end_matches('\0')), (b'p', pg_md5_password("alice", "pw", &[1, 2, 3, 4]).as_str()));
            write_msg(&mut s, b'R', &[0, 0, 0, 0], t).await.expect("ok");
            write_msg(&mut s, b'S', b"server_version\x0016.2\0", t).await.expect("ver");
            write_msg(&mut s, b'Z', b"I", t).await.expect("ready");
            assert_eq!(read_msg(&mut s, t).await.expect("q").0, b'Q');
            let mut rd = 2u16.to_be_bytes().to_vec();
            for col in ["id", "note"] { rd.extend_from_slice(col.as_bytes()); rd.push(0); rd.extend_from_slice(&[0u8; 18]); }
            write_msg(&mut s, b'T', &rd, t).await.expect("rowdesc");
            let mut dr = 2u16.to_be_bytes().to_vec();
            dr.extend_from_slice(&2i32.to_be_bytes()); dr.extend_from_slice(b"42"); dr.extend_from_slice(&(-1i32).to_be_bytes());
            write_msg(&mut s, b'D', &dr, t).await.expect("datarow");
            write_msg(&mut s, b'C', b"SELECT 1\0", t).await.expect("complete");
            write_msg(&mut s, b'Z', b"I", t).await.expect("ready2");
        });
        let req = DbQueryRequest {
            engine: "postgres".into(), host: "127.0.0.1".into(), port, username: "alice".into(),
            password: "pw".into(), database: "app".into(), command: "SELECT 42 AS id, NULL AS note".into(),
            timeout_ms: 3000, use_tls: false, verify_tls: true, ssh_tunnel_id: String::new(),
        };
        let resp = execute_postgres_query(&req, port, Duration::from_secs(3), Instant::now()).await.expect("pg");
        assert!(resp.ok && resp.result["rowCount"] == json!(1) && resp.result["commandTag"] == json!("SELECT 1"));
        assert_eq!(resp.result["columns"], json!(["id", "note"]));
        assert_eq!(resp.result["rows"], json!([{ "id": "42", "note": null }]));
    }
}
