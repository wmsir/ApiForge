use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::aws_sigv4::sha256;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::db_tls::{negotiate_mysql_tls, DbStream};

const MAX_PACKET_BYTES: usize = 4 * 1024 * 1024;
const MAX_ROWS: usize = 500;
const MAX_COLS: usize = 1024;
const CAP_CONNECT_WITH_DB: u32 = 0x0000_0008;
const CAP_PROTOCOL_41: u32 = 0x0000_0200;
const CAP_SSL: u32 = 0x0000_0800;
const CAP_SECURE_CONNECTION: u32 = 0x0000_8000;
const CAP_PLUGIN_AUTH: u32 = 0x0008_0000;

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476, 0xc3d2_e1f0];
    let mut msg = Vec::with_capacity((data.len() + 9).div_ceil(64) * 64);
    msg.extend_from_slice(data); msg.push(0x80);
    while msg.len() % 64 != 56 { msg.push(0); }
    msg.extend_from_slice(&((data.len() as u64).wrapping_mul(8)).to_be_bytes());
    for base in (0..msg.len()).step_by(64) {
        let mut w = [0u32; 80];
        for (i, s) in w[..16].iter_mut().enumerate() { let o = base + i * 4; *s = u32::from_be_bytes([msg[o], msg[o + 1], msg[o + 2], msg[o + 3]]); }
        for i in 16..80 { w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1); }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, &wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5a82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ed9_eba1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1b_bcdcu32),
                _ => (b ^ c ^ d, 0xca62_c1d6u32),
            };
            let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(wi);
            e = d; d = c; c = b.rotate_left(30); b = a; a = t;
        }
        for (s, v) in h.iter_mut().zip([a, b, c, d, e]) { *s = s.wrapping_add(v); }
    }
    let mut out = [0u8; 20];
    for (i, w) in h.iter().enumerate() { out[i * 4..i * 4 + 4].copy_from_slice(&w.to_be_bytes()); }
    out
}

fn auth_scramble(plugin: &str, password: &str, scramble: &[u8]) -> Result<Vec<u8>, ApiForgeError> {
    if password.is_empty() { return Ok(Vec::new()); }
    let seed = &scramble[..scramble.len().min(20)];
    match plugin {
        "" | "mysql_native_password" => {
            let s1 = sha1(password.as_bytes());
            let hash = sha1(&[seed, &sha1(&s1)[..]].concat());
            Ok(s1.iter().zip(hash.iter()).map(|(&a, &b)| a ^ b).collect())
        }
        "caching_sha2_password" => {
            let s1 = sha256(password.as_bytes());
            let hash = sha256(&[&sha256(&s1)[..], seed].concat());
            Ok(s1.iter().zip(hash.iter()).map(|(&a, &b)| a ^ b).collect())
        }
        "mysql_clear_password" => Ok([password.as_bytes(), &[0]].concat()),
        other => Err(ApiForgeError::Stream(format!("unsupported MySQL auth plugin: {other}"))),
    }
}

async fn read_pkt<S: AsyncRead + Unpin>(stream: &mut S, timeout: Duration) -> Result<(u8, Vec<u8>), ApiForgeError> {
    let mut hdr = [0u8; 4];
    tokio::time::timeout(timeout, stream.read_exact(&mut hdr)).await
        .map_err(|_| ApiForgeError::Stream("MySQL read timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("MySQL header read failed: {e}")))?;
    let len = usize::from(hdr[0]) | (usize::from(hdr[1]) << 8) | (usize::from(hdr[2]) << 16);
    if len > MAX_PACKET_BYTES { return Err(ApiForgeError::Stream("MySQL packet exceeded 4 MiB".into())); }
    let mut payload = vec![0u8; len];
    if len > 0 {
        tokio::time::timeout(timeout, stream.read_exact(&mut payload)).await
            .map_err(|_| ApiForgeError::Stream("MySQL payload read timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("MySQL payload read failed: {e}")))?;
    }
    Ok((hdr[3], payload))
}

async fn write_pkt<S: AsyncWrite + Unpin>(stream: &mut S, seq: u8, payload: &[u8], timeout: Duration) -> Result<(), ApiForgeError> {
    if payload.len() >= 0x00ff_ffff { return Err(ApiForgeError::InvalidInput("MySQL payload too large".into())); }
    let l = payload.len();
    let mut frame = Vec::with_capacity(4 + l);
    frame.extend_from_slice(&[(l & 0xff) as u8, ((l >> 8) & 0xff) as u8, ((l >> 16) & 0xff) as u8, seq]);
    frame.extend_from_slice(payload);
    tokio::time::timeout(timeout, stream.write_all(&frame)).await
        .map_err(|_| ApiForgeError::Stream("MySQL write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("MySQL write failed: {e}")))
}

fn read_nul_str(buf: &[u8], pos: &mut usize) -> String {
    if *pos >= buf.len() { return String::new(); }
    let rel = buf[*pos..].iter().position(|&b| b == 0).unwrap_or(buf.len() - *pos);
    let s = String::from_utf8_lossy(&buf[*pos..*pos + rel]).into_owned();
    *pos = (*pos + rel + 1).min(buf.len()); s
}

fn read_lenenc_int(buf: &[u8], pos: &mut usize) -> Option<u64> {
    match *buf.get(*pos)? {
        b @ 0..=0xfa => { *pos += 1; Some(u64::from(b)) }
        0xfc if *pos + 3 <= buf.len() => { *pos += 3; Some(u64::from(u16::from_le_bytes([buf[*pos - 2], buf[*pos - 1]]))) }
        0xfd if *pos + 4 <= buf.len() => { let v = u32::from(buf[*pos + 1]) | (u32::from(buf[*pos + 2]) << 8) | (u32::from(buf[*pos + 3]) << 16); *pos += 4; Some(u64::from(v)) }
        0xfe if *pos + 9 <= buf.len() => { let mut a = [0u8; 8]; a.copy_from_slice(&buf[*pos + 1..*pos + 9]); *pos += 9; Some(u64::from_le_bytes(a)) }
        _ => None,
    }
}

fn read_lenenc_str(buf: &[u8], pos: &mut usize) -> Option<String> {
    let len = usize::try_from(read_lenenc_int(buf, pos)?).ok()?;
    let end = pos.checked_add(len)?;
    if end > buf.len() { return None; }
    let s = String::from_utf8_lossy(&buf[*pos..end]).into_owned();
    *pos = end;
    Some(s)
}

fn parse_err_pkt(pkt: &[u8]) -> (u16, String) {
    let code = if pkt.len() >= 3 { u16::from_le_bytes([pkt[1], pkt[2]]) } else { 0 };
    let start = if pkt.get(3) == Some(&b'#') && pkt.len() >= 9 { 9 } else { 3.min(pkt.len()) };
    let msg = String::from_utf8_lossy(&pkt[start..]).into_owned();
    (code, if msg.is_empty() { format!("MySQL error {code}") } else { msg })
}

struct HandshakeV10 { proto_ver: u8, server_ver: String, conn_id: u32, caps: u32, scramble: Vec<u8>, plugin: String }

fn parse_handshake(pkt: &[u8]) -> Result<HandshakeV10, ApiForgeError> {
    let proto_ver = *pkt.first().ok_or_else(|| ApiForgeError::Stream("empty MySQL greeting".into()))?;
    if proto_ver != 0x0a { return Err(ApiForgeError::Stream(format!("unsupported MySQL protocol: {proto_ver}"))); }
    let mut pos = 1usize;
    let server_ver = read_nul_str(pkt, &mut pos);
    if pos + 15 > pkt.len() { return Err(ApiForgeError::Stream("truncated MySQL HandshakeV10".into())); }
    let conn_id = u32::from_le_bytes([pkt[pos], pkt[pos + 1], pkt[pos + 2], pkt[pos + 3]]);
    let mut scramble = pkt[pos + 4..pos + 12].to_vec();
    let cap1 = u16::from_le_bytes([pkt[pos + 13], pkt[pos + 14]]);
    pos += 15;
    let (mut cap2, mut auth_len) = (0u16, 0u8);
    if pos + 16 <= pkt.len() { cap2 = u16::from_le_bytes([pkt[pos + 3], pkt[pos + 4]]); auth_len = pkt[pos + 5]; pos += 16; }
    let caps = u32::from(cap1) | (u32::from(cap2) << 16);
    if (caps & CAP_SECURE_CONNECTION) != 0 && pos < pkt.len() {
        let take = usize::from(auth_len).saturating_sub(8).max(13).min(pkt.len() - pos);
        let p2 = &pkt[pos..pos + take];
        scramble.extend_from_slice(p2.strip_suffix(&[0]).unwrap_or(p2)); pos += take;
    }
    let plugin = if (caps & CAP_PLUGIN_AUTH) != 0 && pos < pkt.len() { read_nul_str(pkt, &mut pos) } else { String::new() };
    Ok(HandshakeV10 { proto_ver, server_ver, conn_id, caps, scramble, plugin: if plugin.is_empty() { "mysql_native_password".into() } else { plugin } })
}

fn mysql_err(banner: String, started: Instant, ver: &str, code: u16, msg: String) -> DbQueryResponse {
    let result = json!({ "mysqlError": msg, "errorCode": code, "serverVersion": ver });
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| msg.clone());
    DbQueryResponse { ok: false, engine: "mysql".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result, raw_text, error: Some(msg) }
}

fn mysql_ok(banner: String, started: Instant, result: Value) -> DbQueryResponse {
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_default();
    DbQueryResponse { ok: true, engine: "mysql".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result, raw_text, error: None }
}

fn build_row(columns: &[String], values: Vec<Value>) -> Value {
    let mut map = Map::with_capacity(columns.len());
    for (i, val) in values.into_iter().enumerate() {
        let base = columns.get(i).map(String::as_str).unwrap_or("col");
        let key = if !map.contains_key(base) { base.to_string() } else { format!("{base}_{}", i + 1) };
        map.insert(key, val);
    }
    Value::Object(map)
}

pub async fn execute_mysql_query(
    req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant,
) -> Result<DbQueryResponse, ApiForgeError> {
    let host = req.host.trim();
    let mut tcp = tokio::time::timeout(timeout, TcpStream::connect((host, port))).await
        .map_err(|_| ApiForgeError::Stream("MySQL TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("MySQL connect failed: {e}")))?;
    let (greet_seq, greet_pkt) = read_pkt(&mut tcp, timeout).await?;
    if greet_pkt.first() == Some(&0xff) {
        let (c, m) = parse_err_pkt(&greet_pkt);
        return Ok(mysql_err(format!("MySQL ({host}:{port})"), started, "", c, m));
    }
    let hs = parse_handshake(&greet_pkt)?;
    let banner = format!("MySQL v{} — {}{}", hs.proto_ver, hs.server_ver, if req.use_tls { " [TLS]" } else { "" });
    let db = req.database.trim();
    let mut client_caps = CAP_PROTOCOL_41 | CAP_SECURE_CONNECTION | (hs.caps & CAP_PLUGIN_AUTH) | if db.is_empty() { 0 } else { CAP_CONNECT_WITH_DB };
    let (mut stream, next_seq) = if req.use_tls {
        if (hs.caps & CAP_SSL) == 0 {
            return Ok(mysql_err(banner, started, &hs.server_ver, 0, "MySQL server does not advertise TLS support".into()));
        }
        client_caps |= CAP_SSL;
        let tls_s = negotiate_mysql_tls(tcp, greet_seq.wrapping_add(1), client_caps, MAX_PACKET_BYTES as u32, host, req.verify_tls, timeout).await?;
        (tls_s, greet_seq.wrapping_add(2))
    } else {
        (DbStream::Plain(tcp), greet_seq.wrapping_add(1))
    };
    let auth_bytes = auth_scramble(&hs.plugin, &req.password, &hs.scramble)?;
    let mut hs_resp = Vec::with_capacity(128);
    hs_resp.extend_from_slice(&client_caps.to_le_bytes());
    hs_resp.extend_from_slice(&(MAX_PACKET_BYTES as u32).to_le_bytes());
    hs_resp.push(45); hs_resp.extend_from_slice(&[0u8; 23]);
    hs_resp.extend_from_slice(req.username.trim().as_bytes()); hs_resp.push(0);
    hs_resp.push(auth_bytes.len() as u8); hs_resp.extend_from_slice(&auth_bytes);
    if !db.is_empty() { hs_resp.extend_from_slice(db.as_bytes()); hs_resp.push(0); }
    if (client_caps & CAP_PLUGIN_AUTH) != 0 { hs_resp.extend_from_slice(hs.plugin.as_bytes()); hs_resp.push(0); }
    write_pkt(&mut stream, next_seq, &hs_resp, timeout).await?;

    for _ in 0..4 {
        let (seq, pkt) = read_pkt(&mut stream, timeout).await?;
        match pkt.first().copied() {
            Some(0x00) => break,
            Some(0xff) => { let (c, m) = parse_err_pkt(&pkt); return Ok(mysql_err(banner, started, &hs.server_ver, c, m)); }
            Some(0xfe) => {
                let mut pos = 1usize;
                let next_plugin = read_nul_str(&pkt, &mut pos);
                let raw_seed = pkt.get(pos..).unwrap_or(&[]);
                let reply = auth_scramble(&next_plugin, &req.password, raw_seed.strip_suffix(&[0]).unwrap_or(raw_seed))?;
                write_pkt(&mut stream, seq.wrapping_add(1), &reply, timeout).await?;
            }
            Some(0x01) if pkt.get(1) == Some(&0x03) => continue,
            Some(0x01) if req.use_tls => {
                write_pkt(&mut stream, seq.wrapping_add(1), &[req.password.as_bytes(), &[0]].concat(), timeout).await?;
            }
            Some(0x01) => return Ok(mysql_err(banner, started, &hs.server_ver, 0, "caching_sha2_password full auth requires TLS".into())),
            other => return Err(ApiForgeError::Stream(format!("unexpected MySQL auth packet: {other:?}"))),
        }
    }

    let sql = req.command.trim();
    if sql.is_empty() {
        let _ = write_pkt(&mut stream, 0, &[0x01], Duration::from_millis(500)).await;
        return Ok(mysql_ok(banner, started, json!({ "columns": [], "rows": [], "rowCount": 0, "affectedRows": 0, "serverVersion": hs.server_ver, "connectionId": hs.conn_id })));
    }
    write_pkt(&mut stream, 0, &[&[0x03], sql.as_bytes()].concat(), timeout).await?;
    let (_, first) = read_pkt(&mut stream, timeout).await?;
    let result = match first.first().copied() {
        Some(0x00) => {
            let mut pos = 1usize;
            let affected = read_lenenc_int(&first, &mut pos).unwrap_or(0);
            let last_id = read_lenenc_int(&first, &mut pos).unwrap_or(0);
            json!({ "columns": [], "rows": [], "rowCount": 0, "affectedRows": affected, "lastInsertId": last_id, "serverVersion": hs.server_ver })
        }
        Some(0xff) => { let (c, m) = parse_err_pkt(&first); return Ok(mysql_err(banner, started, &hs.server_ver, c, m)); }
        Some(_) => {
            let mut pos = 0usize;
            let col_count = usize::try_from(read_lenenc_int(&first, &mut pos).unwrap_or(0)).unwrap_or(0).min(MAX_COLS);
            let mut columns = Vec::with_capacity(col_count);
            for i in 0..col_count {
                let (_, cpkt) = read_pkt(&mut stream, timeout).await?;
                let mut cpos = 0usize;
                for _ in 0..4 { let _ = read_lenenc_str(&cpkt, &mut cpos); }
                let (name, org) = (read_lenenc_str(&cpkt, &mut cpos).unwrap_or_default(), read_lenenc_str(&cpkt, &mut cpos).unwrap_or_default());
                columns.push(if !name.is_empty() { name } else if !org.is_empty() { org } else { format!("col_{i}") });
            }
            let (_, eof_cols) = read_pkt(&mut stream, timeout).await?;
            if eof_cols.first() == Some(&0xff) { let (c, m) = parse_err_pkt(&eof_cols); return Ok(mysql_err(banner, started, &hs.server_ver, c, m)); }
            let mut rows = Vec::new();
            loop {
                let (_, rpkt) = read_pkt(&mut stream, timeout).await?;
                if rpkt.first() == Some(&0xfe) && rpkt.len() < 9 { break; }
                if rpkt.first() == Some(&0xff) { let (c, m) = parse_err_pkt(&rpkt); return Ok(mysql_err(banner, started, &hs.server_ver, c, m)); }
                if rows.len() < MAX_ROWS {
                    let (mut rpos, mut vals) = (0usize, Vec::with_capacity(col_count));
                    for _ in 0..col_count {
                        if rpkt.get(rpos) == Some(&0xfb) { rpos += 1; vals.push(Value::Null); }
                        else { vals.push(Value::String(read_lenenc_str(&rpkt, &mut rpos).unwrap_or_default())); }
                    }
                    rows.push(build_row(&columns, vals));
                }
            }
            json!({ "columns": columns, "rows": rows, "rowCount": rows.len(), "affectedRows": 0, "serverVersion": hs.server_ver })
        }
        None => return Err(ApiForgeError::Stream("empty MySQL query response".into())),
    };
    let _ = write_pkt(&mut stream, 0, &[0x01], Duration::from_millis(500)).await;
    Ok(mysql_ok(banner, started, result))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::aws_sigv4::hex_lower;
    use tokio::net::TcpListener;

    fn lstr(s: &str) -> Vec<u8> { [vec![s.len() as u8], s.as_bytes().to_vec()].concat() }
    fn col_pkt(n: &str) -> Vec<u8> {
        let mut p = Vec::new();
        for f in ["def", "db", "t", "t", n, n] { p.extend_from_slice(&lstr(f)); }
        p.extend_from_slice(&[0x0c, 45, 0, 0, 0, 0, 0, 0xfd, 0, 0, 0, 0, 0]);
        p
    }

    #[test]
    fn computes_sha1_and_scrambles() {
        assert_eq!(hex_lower(&sha1(b"abc")), "a9993e364706816aba3e25717850c26c9cd0d89d");
        let seed = [1u8; 20];
        assert_eq!(auth_scramble("mysql_native_password", "secret", &seed).expect("native").len(), 20);
        assert_eq!(auth_scramble("caching_sha2_password", "secret", &seed).expect("sha2").len(), 32);
    }

    #[tokio::test]
    async fn executes_handshake_auth_and_select_over_loopback() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("accept");
            let mut hs = vec![0x0a];
            hs.extend_from_slice(b"8.0.36-test\0"); hs.extend_from_slice(&42u32.to_le_bytes());
            hs.extend_from_slice(b"12345678\0");
            hs.extend_from_slice(&((CAP_PROTOCOL_41 | CAP_SECURE_CONNECTION) as u16).to_le_bytes());
            hs.extend_from_slice(&[45, 2, 0]);
            hs.extend_from_slice(&((CAP_PLUGIN_AUTH >> 16) as u16).to_le_bytes());
            hs.push(21); hs.extend_from_slice(&[0u8; 10]);
            hs.extend_from_slice(b"abcdefghijkl\0mysql_native_password\0");
            let t = Duration::from_secs(2);
            write_pkt(&mut s, 0, &hs, t).await.expect("greet");
            let _ = read_pkt(&mut s, t).await.expect("auth");
            write_pkt(&mut s, 2, &[0x00, 0, 0, 2, 0, 0, 0], t).await.expect("ok");
            assert_eq!(read_pkt(&mut s, t).await.expect("query").1[0], 0x03);
            for (seq, pkt) in [
                (1, vec![2]), (2, col_pkt("id")), (3, col_pkt("name")), (4, vec![0xfe, 0, 0, 2, 0]),
                (5, [lstr("1"), lstr("ApiForge")].concat()), (6, vec![0xfe, 0, 0, 2, 0]),
            ] { write_pkt(&mut s, seq, &pkt, t).await.expect("send"); }
        });
        let req = DbQueryRequest {
            engine: "mysql".into(), host: "127.0.0.1".into(), port, username: "root".into(),
            password: "pw".into(), database: "app".into(), command: "SELECT id, name FROM apps".into(),
            timeout_ms: 3000, use_tls: false, verify_tls: true, ssh_tunnel_id: String::new(),
        };
        let resp = execute_mysql_query(&req, port, Duration::from_secs(3), Instant::now()).await.expect("query");
        assert!(resp.ok && resp.result["rowCount"] == json!(1) && resp.result["serverVersion"] == json!("8.0.36-test"));
        assert_eq!(resp.result["columns"], json!(["id", "name"]));
        assert_eq!(resp.result["rows"], json!([{ "id": "1", "name": "ApiForge" }]));
    }
}
