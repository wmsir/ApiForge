use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::aws_sigv4::hex_lower;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::db_tls::{upgrade_to_tls, DbStream};

const TDS_MAX_PKT: usize = 4096;
const MAX_MSG_BYTES: usize = 4 * 1024 * 1024;
const MAX_ROWS: usize = 500;
const MAX_COLS: usize = 1024;
const DEFAULT_SQL: &str = "SELECT @@VERSION AS version";

#[derive(Clone, Debug)]
struct TdsCol { name: String, type_id: u8, max_len: usize, scale: u8 }

fn utf16le_bytes(s: &str) -> Vec<u8> { s.encode_utf16().flat_map(u16::to_le_bytes).collect() }
fn decode_utf16le(b: &[u8]) -> String {
    String::from_utf16_lossy(&b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>())
}

/// Applies TDS 7.x nibble-swap + XOR `0xA5` password obfuscation to UTF-16LE bytes.
pub fn obfuscate_tds_password(password: &str) -> Vec<u8> {
    utf16le_bytes(password).into_iter().map(|b| b.rotate_left(4) ^ 0xA5).collect()
}

/// Builds a TDS PreLogin payload containing `VERSION`, `ENCRYPTION`, and `0xFF` terminator.
pub fn build_prelogin_payload(use_tls: bool) -> Vec<u8> {
    vec![0x00, 0, 11, 0, 6, 0x01, 0, 17, 0, 1, 0xFF, 0, 0, 0, 1, 0, 0, if use_tls { 0x01 } else { 0x02 }]
}

/// Parses server version and encryption mode from a TDS PreLogin reply payload.
pub fn parse_prelogin_reply(payload: &[u8]) -> (String, u8) {
    let (mut pos, mut ver, mut enc) = (0usize, String::new(), 0x02u8);
    while pos + 5 <= payload.len() && payload[pos] != 0xFF {
        let (tok, off, len) = (payload[pos], usize::from(u16::from_be_bytes([payload[pos + 1], payload[pos + 2]])), usize::from(u16::from_be_bytes([payload[pos + 3], payload[pos + 4]])));
        pos += 5;
        if let Some(d) = payload.get(off..off.saturating_add(len)) {
            if tok == 0x00 && d.len() >= 4 { ver = format!("{}.{}.{}", d[0], d[1], u16::from_be_bytes([d[2], d[3]])); } else if tok == 0x01 && !d.is_empty() { enc = d[0]; }
        }
    }
    (ver, enc)
}

/// Builds a TDS 7.4 `Login7` payload with UTF-16LE fields and obfuscated password.
pub fn build_login7_payload(host: &str, user: &str, pass: &str, server: &str, db: &str) -> Vec<u8> {
    let mut hdr = [0u8; 94];
    hdr[4..8].copy_from_slice(&0x7400_0004u32.to_le_bytes());
    hdr[8..12].copy_from_slice(&(TDS_MAX_PKT as u32).to_le_bytes());
    hdr[12..16].copy_from_slice(&1u32.to_le_bytes());
    hdr[16..20].copy_from_slice(&std::process::id().to_le_bytes());
    hdr[24] = 0xE0; hdr[25] = 0x03;
    hdr[32..36].copy_from_slice(&0x0000_0409u32.to_le_bytes());
    let mut var = Vec::new();
    let (hb, ub, pb, ab, sb, dbb) = (utf16le_bytes(host), utf16le_bytes(user), obfuscate_tds_password(pass), utf16le_bytes("ApiForge"), utf16le_bytes(server), utf16le_bytes(db));
    let empty: &[u8] = &[];
    for (slot, b) in [(36usize, hb.as_slice()), (40, ub.as_slice()), (44, pb.as_slice()), (48, ab.as_slice()), (52, sb.as_slice()), (60, ab.as_slice()), (64, empty), (68, dbb.as_slice()), (78, empty), (82, empty), (86, empty)] {
        hdr[slot..slot + 2].copy_from_slice(&((94 + var.len()) as u16).to_le_bytes());
        hdr[slot + 2..slot + 4].copy_from_slice(&((b.len() / 2) as u16).to_le_bytes());
        var.extend_from_slice(b);
    }
    hdr[0..4].copy_from_slice(&((94 + var.len()) as u32).to_le_bytes());
    [&hdr[..], &var[..]].concat()
}

fn build_sql_batch_payload(sql: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(22 + sql.len() * 2);
    out.extend_from_slice(&22u32.to_le_bytes()); out.extend_from_slice(&18u32.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes()); out.extend_from_slice(&0u64.to_le_bytes());
    out.extend_from_slice(&1u32.to_le_bytes()); out.extend_from_slice(&utf16le_bytes(sql));
    out
}

async fn write_tds_msg<S: AsyncWrite + Unpin>(s: &mut S, ptype: u8, payload: &[u8], timeout: Duration) -> Result<(), ApiForgeError> {
    let chunks: Vec<&[u8]> = if payload.is_empty() { vec![&[]] } else { payload.chunks(TDS_MAX_PKT - 8).collect() };
    for (i, &chunk) in chunks.iter().enumerate() {
        let len = (chunk.len() + 8) as u16;
        let hdr = [ptype, u8::from(i + 1 == chunks.len()), (len >> 8) as u8, (len & 0xff) as u8, 0, 0, ((i + 1) & 0xff) as u8, 0];
        tokio::time::timeout(timeout, s.write_all(&[&hdr[..], chunk].concat())).await
            .map_err(|_| ApiForgeError::Stream("SQL Server write timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("SQL Server write failed: {e}")))?;
    }
    Ok(())
}

async fn read_tds_msg<S: AsyncRead + Unpin>(s: &mut S, timeout: Duration) -> Result<Vec<u8>, ApiForgeError> {
    let mut out = Vec::new();
    loop {
        let mut hdr = [0u8; 8];
        tokio::time::timeout(timeout, s.read_exact(&mut hdr)).await.map_err(|_| ApiForgeError::Stream("SQL Server read timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("SQL Server header read failed: {e}")))?;
        let pkt_len = usize::from(u16::from_be_bytes([hdr[2], hdr[3]]));
        if pkt_len < 8 || out.len().saturating_add(pkt_len - 8) > MAX_MSG_BYTES {
            return Err(ApiForgeError::Stream(format!("invalid TDS packet length: {pkt_len}")));
        }
        if pkt_len > 8 {
            let start = out.len();
            out.resize(start + pkt_len - 8, 0);
            tokio::time::timeout(timeout, s.read_exact(&mut out[start..])).await.map_err(|_| ApiForgeError::Stream("SQL Server body read timed out".into()))?
                .map_err(|e| ApiForgeError::Stream(format!("SQL Server body read failed: {e}")))?;
        }
        if hdr[1] & 0x01 != 0 { break; }
    }
    Ok(out)
}

fn ru8(b: &[u8], p: &mut usize) -> Option<u8> { let &v = b.get(*p)?; *p += 1; Some(v) }
fn ru16(b: &[u8], p: &mut usize) -> Option<u16> { let s = b.get(*p..*p + 2)?; *p += 2; Some(u16::from_le_bytes([s[0], s[1]])) }
fn ru32(b: &[u8], p: &mut usize) -> Option<u32> { let s = b.get(*p..*p + 4)?; *p += 4; Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]])) }
fn ru64(b: &[u8], p: &mut usize) -> Option<u64> { let s = b.get(*p..*p + 8)?; *p += 8; Some(u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]])) }

fn read_plp(b: &[u8], p: &mut usize) -> Option<Option<Vec<u8>>> {
    if ru64(b, p)? == u64::MAX { return Some(None); }
    let mut data = Vec::new();
    loop {
        let clen = ru32(b, p)? as usize;
        if clen == 0 { break; }
        let end = p.checked_add(clen)?;
        data.extend_from_slice(b.get(*p..end)?); *p = end;
    }
    Some(Some(data))
}

fn parse_colmetadata(b: &[u8], p: &mut usize) -> Option<Vec<TdsCol>> {
    let count = ru16(b, p)?;
    if count == 0xFFFF { return Some(Vec::new()); }
    let mut cols = Vec::with_capacity(usize::from(count).min(MAX_COLS));
    for i in 0..usize::from(count).min(MAX_COLS) {
        let (_, _, tid) = (ru32(b, p)?, ru16(b, p)?, ru8(b, p)?);
        let (mut max_len, mut scale) = (0usize, 0u8);
        match tid {
            0x1F | 0x28 | 0x30 | 0x32 | 0x34 | 0x38 | 0x3A..=0x3E | 0x7A | 0x7F => {}
            0x24..=0x27 | 0x2F | 0x68 | 0x6D..=0x6F => { max_len = usize::from(ru8(b, p)?); }
            0x29..=0x2B => { scale = ru8(b, p)?; }
            0x6A | 0x6C => { max_len = usize::from(ru8(b, p)?); let _ = ru8(b, p)?; scale = ru8(b, p)?; }
            0xA5 | 0xAD => { max_len = usize::from(ru16(b, p)?); }
            0xA7 | 0xAF | 0xE7 | 0xEF => { max_len = usize::from(ru16(b, p)?); if *p + 5 > b.len() { return None; } *p += 5; }
            _ => return None,
        }
        let nlen = usize::from(ru8(b, p)?) * 2;
        let raw = decode_utf16le(b.get(*p..*p + nlen)?); *p += nlen;
        cols.push(TdsCol { name: if raw.is_empty() { format!("col_{i}") } else { raw }, type_id: tid, max_len, scale });
    }
    Some(cols)
}

fn decode_tds_value(col: &TdsCol, b: &[u8], p: &mut usize) -> Option<Value> {
    let flt = |v: f64| serde_json::Number::from_f64(v).map_or(Value::Null, Value::Number);
    match col.type_id {
        0x1F => Some(Value::Null),
        0x30 => Some(Value::from(ru8(b, p)?)),
        0x32 => Some(Value::from(ru8(b, p)? != 0)),
        0x34 => Some(Value::from(ru16(b, p)? as i16)),
        0x38 => Some(Value::from(ru32(b, p)? as i32)),
        0x7F => Some(Value::from(ru64(b, p)? as i64)),
        0x3B => Some(flt(f64::from(f32::from_bits(ru32(b, p)?)))),
        0x3E => Some(flt(f64::from_bits(ru64(b, p)?))),
        0x26 => match ru8(b, p)? { 0 => Some(Value::Null), 1 => Some(Value::from(ru8(b, p)?)), 2 => Some(Value::from(ru16(b, p)? as i16)), 4 => Some(Value::from(ru32(b, p)? as i32)), 8 => Some(Value::from(ru64(b, p)? as i64)), _ => None },
        0x68 => match ru8(b, p)? { 0 => Some(Value::Null), _ => Some(Value::from(ru8(b, p)? != 0)) },
        0x6D => match ru8(b, p)? { 0 => Some(Value::Null), 4 => Some(flt(f64::from(f32::from_bits(ru32(b, p)?)))), 8 => Some(flt(f64::from_bits(ru64(b, p)?))), _ => None },
        0x24 => match ru8(b, p)? {
            0 => Some(Value::Null),
            16 => { let s = b.get(*p..*p + 16)?; *p += 16; Some(Value::String(format!("{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}", u32::from_le_bytes([s[0], s[1], s[2], s[3]]), u16::from_le_bytes([s[4], s[5]]), u16::from_le_bytes([s[6], s[7]]), s[8], s[9], s[10], s[11], s[12], s[13], s[14], s[15]))) }
            n => { *p = p.saturating_add(usize::from(n)).min(b.len()); Some(Value::Null) }
        },
        0xE7 | 0xEF | 0xA7 | 0xAF | 0xA5 | 0xAD => {
            let opt = if col.max_len == 0xFFFF { read_plp(b, p)? } else {
                let l = ru16(b, p)?;
                if l == 0xFFFF { None } else { let end = p.checked_add(usize::from(l))?; let s = b.get(*p..end)?.to_vec(); *p = end; Some(s) }
            };
            Some(opt.map_or(Value::Null, |d| Value::String(match col.type_id {
                0xE7 | 0xEF => decode_utf16le(&d), 0xA5 | 0xAD => format!("0x{}", hex_lower(&d)), _ => String::from_utf8_lossy(&d).into_owned(),
            })))
        }
        0x6A | 0x6C => {
            let l = usize::from(ru8(b, p)?);
            if l == 0 { return Some(Value::Null); }
            let raw = b.get(*p..*p + l)?; *p += l;
            let (d, sc) = (raw[1..].iter().enumerate().take(16).fold(0u128, |a, (i, &x)| a | (u128::from(x) << (i * 8))).to_string(), usize::from(col.scale));
            let txt = if sc == 0 { d } else if d.len() <= sc { format!("0.{}{}", "0".repeat(sc - d.len()), d) } else { format!("{}.{}", &d[..d.len() - sc], &d[d.len() - sc..]) };
            Some(Value::String(if raw[0] == 0 { format!("-{txt}") } else { txt }))
        }
        _ => None,
    }
}

struct ParsedTokens { columns: Vec<String>, rows: Vec<Value>, errors: Vec<String>, server_info: String, affected: u64, login_ok: bool }

fn parse_token_stream(buf: &[u8]) -> ParsedTokens {
    let mut out = ParsedTokens { columns: Vec::new(), rows: Vec::new(), errors: Vec::new(), server_info: String::new(), affected: 0, login_ok: false };
    let (mut p, mut meta) = (0usize, Vec::<TdsCol>::new());
    while p < buf.len() {
        let tok = buf[p]; p += 1;
        match tok {
            0x81 => if let Some(c) = parse_colmetadata(buf, &mut p) { out.columns = c.iter().map(|x| x.name.clone()).collect(); meta = c; } else { break; },
            0xD1 | 0xD2 => {
                let bmp = if tok == 0xD2 { let bl = meta.len().div_ceil(8); let Some(s) = buf.get(p..p + bl) else { break; }; p += bl; Some(s.to_vec()) } else { None };
                let (mut map, mut ok) = (Map::with_capacity(meta.len()), true);
                for (i, col) in meta.iter().enumerate() {
                    let nul = bmp.as_ref().is_some_and(|m| m.get(i / 8).is_some_and(|&v| v & (1 << (i % 8)) != 0));
                    let v = if nul { Value::Null } else if let Some(v) = decode_tds_value(col, buf, &mut p) { v } else { ok = false; break; };
                    map.insert(col.name.clone(), v);
                }
                if !ok { break; }
                if out.rows.len() < MAX_ROWS { out.rows.push(Value::Object(map)); }
            }
            0xAD => {
                let Some(len) = ru16(buf, &mut p).map(usize::from) else { break; };
                if let Some(d) = buf.get(p..p + len) {
                    out.login_ok = true;
                    if let Some(ns) = d.get(5).and_then(|&nc| d.get(6..6 + usize::from(nc) * 2)) { out.server_info = decode_utf16le(ns); }
                }
                p = p.saturating_add(len).min(buf.len());
            }
            0xAA => {
                let Some(len) = ru16(buf, &mut p).map(usize::from) else { break; };
                if let Some(d) = buf.get(p..p + len).filter(|d| d.len() >= 8) {
                    let num = i32::from_le_bytes([d[0], d[1], d[2], d[3]]);
                    let mlen = usize::from(u16::from_le_bytes([d[6], d[7]])) * 2;
                    out.errors.push(format!("SQL Server error {num}: {}", d.get(8..8 + mlen).map(decode_utf16le).unwrap_or_default()));
                }
                p = p.saturating_add(len).min(buf.len());
            }
            0xAB | 0xE3 => { let Some(l) = ru16(buf, &mut p).map(usize::from) else { break; }; p = p.saturating_add(l).min(buf.len()); }
            0x79 => { p = p.saturating_add(4).min(buf.len()); }
            0xFD..=0xFF => { let (Some(st), _, Some(rc)) = (ru16(buf, &mut p), ru16(buf, &mut p), ru64(buf, &mut p)) else { break; }; if st & 0x0010 != 0 { out.affected = rc; } }
            _ => break,
        }
    }
    out
}

/// Executes a SQL Server TDS 7.4 query over TCP or optional TLS.
pub async fn execute_mssql_query(req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant) -> Result<DbQueryResponse, ApiForgeError> {
    let (host, target_port) = (req.host.trim(), if port == 0 { 1433 } else { port });
    let mut tcp = tokio::time::timeout(timeout, TcpStream::connect((host, target_port))).await
        .map_err(|_| ApiForgeError::Stream("SQL Server TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("SQL Server connect failed: {e}")))?;

    write_tds_msg(&mut tcp, 0x12, &build_prelogin_payload(req.use_tls), timeout).await?;
    let (pre_ver, srv_enc) = parse_prelogin_reply(&read_tds_msg(&mut tcp, timeout).await?);
    let mut stream = if (req.use_tls && srv_enc != 0x02) || srv_enc == 0x03 { upgrade_to_tls(tcp, host, req.verify_tls, timeout).await? } else { DbStream::Plain(tcp) };
    let banner = format!("SQL Server TDS 7.4 ({host}:{target_port}){}", if matches!(stream, DbStream::Tls(_)) { " [TLS]" } else { "" });

    write_tds_msg(&mut stream, 0x10, &build_login7_payload("ApiForge", req.username.trim(), &req.password, host, req.database.trim()), timeout).await?;
    let ltok = parse_token_stream(&read_tds_msg(&mut stream, timeout).await?);
    if !ltok.errors.is_empty() && !ltok.login_ok {
        let err = ltok.errors.join("; ");
        return Ok(DbQueryResponse { ok: false, engine: "mssql".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result: json!({ "mssqlError": err }), raw_text: err.clone(), error: Some(err) });
    }
    let sql = if req.command.trim().is_empty() { DEFAULT_SQL } else { req.command.trim() };
    write_tds_msg(&mut stream, 0x01, &build_sql_batch_payload(sql), timeout).await?;
    let res = parse_token_stream(&read_tds_msg(&mut stream, timeout).await?);
    let err = if res.errors.is_empty() { None } else { Some(res.errors.join("; ")) };
    let ver = if !ltok.server_info.is_empty() { ltok.server_info } else { pre_ver };
    let result = json!({ "columns": res.columns, "rows": res.rows, "rowCount": res.rows.len(), "affectedRows": res.affected, "serverVersion": ver });
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
    Ok(DbQueryResponse { ok: err.is_none(), engine: "mssql".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result, raw_text, error: err })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn obfuscates_password_and_frames_login7() {
        assert_eq!(obfuscate_tds_password("Ab"), vec![0xB1, 0xA5, 0x83, 0xA5]);
        let l7 = build_login7_payload("host", "sa", "secret", "srv", "appdb");
        assert_eq!((u32::from_le_bytes(l7[0..4].try_into().expect("len")) as usize, u32::from_le_bytes(l7[4..8].try_into().expect("ver"))), (l7.len(), 0x7400_0004));
        let (off, len) = (usize::from(u16::from_le_bytes([l7[68], l7[69]])), usize::from(u16::from_le_bytes([l7[70], l7[71]])) * 2);
        assert_eq!(decode_utf16le(&l7[off..off + len]), "appdb");
    }

    #[tokio::test]
    async fn executes_full_tds_handshake_and_query_over_loopback() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("accept");
            let t = Duration::from_secs(2);
            let _ = read_tds_msg(&mut s, t).await.expect("prelogin");
            write_tds_msg(&mut s, 0x04, &[0x00, 0, 11, 0, 6, 0x01, 0, 17, 0, 1, 0xFF, 16, 0, 4, 1, 0, 0, 0x02], t).await.expect("pre");
            let _ = read_tds_msg(&mut s, t).await.expect("login7");
            let prog = utf16le_bytes("SQL Server");
            let mut ack = vec![0xAD];
            ack.extend_from_slice(&((10 + prog.len()) as u16).to_le_bytes());
            ack.extend_from_slice(&[1, 0x74, 0, 0, 4, (prog.len() / 2) as u8]); ack.extend_from_slice(&prog);
            ack.extend_from_slice(&[16, 0, 0, 1, 0xFD, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            write_tds_msg(&mut s, 0x04, &ack, t).await.expect("ack");
            let _ = read_tds_msg(&mut s, t).await.expect("batch");
            let (c1, c2, nv) = (utf16le_bytes("id"), utf16le_bytes("name"), utf16le_bytes("ApiForge"));
            let mut q = vec![0x81, 2, 0, 0, 0, 0, 0, 0, 0, 0x38, (c1.len() / 2) as u8];
            q.extend_from_slice(&c1); q.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0xE7, 100, 0, 0, 0, 0, 0, 0, (c2.len() / 2) as u8]);
            q.extend_from_slice(&c2); q.push(0xD1); q.extend_from_slice(&42i32.to_le_bytes());
            q.extend_from_slice(&(nv.len() as u16).to_le_bytes()); q.extend_from_slice(&nv);
            q.extend_from_slice(&[0xFD, 0x10, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
            write_tds_msg(&mut s, 0x04, &q, t).await.expect("rows");
        });
        let req = DbQueryRequest { engine: "mssql".into(), host: "127.0.0.1".into(), port, username: "sa".into(), password: "pw".into(), database: "master".into(), command: "SELECT 42 AS id, N'ApiForge' AS name".into(), timeout_ms: 3000, use_tls: false, verify_tls: true };
        let resp = execute_mssql_query(&req, port, Duration::from_secs(3), Instant::now()).await.expect("mssql");
        assert!(resp.ok && resp.result["rowCount"] == json!(1));
        assert_eq!((&resp.result["columns"], &resp.result["rows"]), (&json!(["id", "name"]), &json!([{ "id": 42, "name": "ApiForge" }])));
    }
}
