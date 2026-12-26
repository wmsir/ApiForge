#[path = "db_mssql_types.rs"]
pub mod db_mssql_types;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use rustls_pki_types::ServerName;
use serde_json::{json, Map, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::{client::TlsStream, TlsConnector};
use crate::error::ApiForgeError;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::db_tls::build_db_tls_config;
use db_mssql_types::{decode_tds_value, decode_utf16le, ntlm_type1_bytes, ntlm_type3_bytes, parse_colmetadata, parse_ntlm_identity, ru16, ru64, utf16le_bytes, TdsCol};
const TDS_MAX_PKT: usize = 4096;
const MAX_MSG_BYTES: usize = 4 * 1024 * 1024;
const MAX_ROWS: usize = 500;
const DEFAULT_SQL: &str = "SELECT @@VERSION AS version";

/// Wraps a stream so TLS handshake records travel inside TDS `0x12` PreLogin packets,
/// then switches to raw pass-through once `finish_handshake()` is invoked.
pub struct TdsTlsStream<S> {
    inner: S, handshake: bool, hdr: [u8; 8], hdr_pos: usize,
    pkt_rem: usize, out_buf: Vec<u8>, out_pos: usize, pkt_id: u8,
}

impl<S: AsyncWrite + Unpin> TdsTlsStream<S> {
    pub fn new(inner: S) -> Self {
        Self { inner, handshake: true, hdr: [0; 8], hdr_pos: 0, pkt_rem: 0, out_buf: Vec::new(), out_pos: 0, pkt_id: 1 }
    }
    pub fn finish_handshake(&mut self) { self.handshake = false; }

    fn poll_drain_out(&mut self, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        while self.out_pos < self.out_buf.len() {
            match Pin::new(&mut self.inner).poll_write(cx, &self.out_buf[self.out_pos..]) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
                Poll::Ready(Ok(0)) => return Poll::Ready(Err(std::io::ErrorKind::WriteZero.into())),
                Poll::Ready(Ok(n)) => self.out_pos += n,
            }
        }
        self.out_buf.clear(); self.out_pos = 0;
        Poll::Ready(Ok(()))
    }
}

impl<S: AsyncRead + AsyncWrite + Unpin> AsyncRead for TdsTlsStream<S> {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        let me = self.get_mut();
        if !me.handshake { return Pin::new(&mut me.inner).poll_read(cx, buf); }
        if me.poll_drain_out(cx)?.is_pending() { return Poll::Pending; }
        loop {
            if me.pkt_rem > 0 {
                let mut tmp = [0u8; 4096];
                let cap = tmp.len().min(buf.remaining()).min(me.pkt_rem);
                if cap == 0 { return Poll::Ready(Ok(())); }
                let mut rb = ReadBuf::new(&mut tmp[..cap]);
                match Pin::new(&mut me.inner).poll_read(cx, &mut rb) {
                    Poll::Pending => return Poll::Pending,
                    Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
                    Poll::Ready(Ok(())) => {
                        let n = rb.filled().len();
                        if n > 0 { buf.put_slice(rb.filled()); me.pkt_rem -= n; }
                        return Poll::Ready(Ok(()));
                    }
                }
            }
            while me.hdr_pos < 8 {
                let mut rb = ReadBuf::new(&mut me.hdr[me.hdr_pos..8]);
                match Pin::new(&mut me.inner).poll_read(cx, &mut rb) {
                    Poll::Pending => return Poll::Pending,
                    Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
                    Poll::Ready(Ok(())) => {
                        let n = rb.filled().len();
                        if n == 0 { return Poll::Ready(Ok(())); }
                        me.hdr_pos += n;
                    }
                }
            }
            let pkt_len = usize::from(u16::from_be_bytes([me.hdr[2], me.hdr[3]]));
            me.hdr_pos = 0;
            if pkt_len < 8 { return Poll::Ready(Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid TDS TLS packet length"))); }
            me.pkt_rem = pkt_len - 8;
        }
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for TdsTlsStream<S> {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        let me = self.get_mut();
        if !me.handshake { return Pin::new(&mut me.inner).poll_write(cx, buf); }
        if me.poll_drain_out(cx)?.is_pending() { return Poll::Pending; }
        if buf.is_empty() { return Poll::Ready(Ok(0)); }
        let n = buf.len().min(TDS_MAX_PKT - 8);
        let (total, eom, pid) = ((n + 8) as u16, u8::from(n == buf.len()), me.pkt_id);
        me.pkt_id = me.pkt_id.wrapping_add(1);
        me.out_buf.clear(); me.out_pos = 0;
        me.out_buf.extend_from_slice(&[0x12, eom, (total >> 8) as u8, (total & 0xFF) as u8, 0, 0, pid, 0]);
        me.out_buf.extend_from_slice(&buf[..n]);
        let _ = me.poll_drain_out(cx)?;
        Poll::Ready(Ok(n))
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        let me = self.get_mut();
        if me.handshake && me.poll_drain_out(cx)?.is_pending() { return Poll::Pending; }
        Pin::new(&mut me.inner).poll_flush(cx)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        let me = self.get_mut();
        if me.handshake && me.poll_drain_out(cx)?.is_pending() { return Poll::Pending; }
        Pin::new(&mut me.inner).poll_shutdown(cx)
    }
}

enum MssqlStream { Plain(TcpStream), Tls(Box<TlsStream<TdsTlsStream<TcpStream>>>) }

impl AsyncRead for MssqlStream {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() { Self::Plain(s) => Pin::new(s).poll_read(cx, buf), Self::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf) }
    }
}
impl AsyncWrite for MssqlStream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        match self.get_mut() { Self::Plain(s) => Pin::new(s).poll_write(cx, buf), Self::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf) }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() { Self::Plain(s) => Pin::new(s).poll_flush(cx), Self::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx) }
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() { Self::Plain(s) => Pin::new(s).poll_shutdown(cx), Self::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx) }
    }
}

async fn upgrade_tds_tls(stream: TcpStream, host: &str, verify_tls: bool, timeout: Duration) -> Result<MssqlStream, ApiForgeError> {
    let clean = host.trim().trim_start_matches('[').trim_end_matches(']').to_string();
    let sni = ServerName::try_from(clean).map_err(|e| ApiForgeError::InvalidInput(format!("invalid TLS host name: {e}")))?;
    let cfg = build_db_tls_config(verify_tls)?;
    let mut tls = tokio::time::timeout(timeout, TlsConnector::from(cfg).connect(sni, TdsTlsStream::new(stream)))
        .await.map_err(|_| ApiForgeError::Stream("SQL Server TDS-TLS handshake timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("SQL Server TDS-TLS handshake failed: {e}")))?;
    tls.get_mut().0.finish_handshake();
    Ok(MssqlStream::Tls(Box::new(tls)))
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

/// Builds a TDS 7.4 `Login7` payload with optional NTLM SSPI integrated security token.
pub fn build_login7_with_sspi(host: &str, user: &str, pass: &str, server: &str, db: &str, sspi: Option<&[u8]>) -> Vec<u8> {
    let mut hdr = [0u8; 94];
    hdr[4..8].copy_from_slice(&0x7400_0004u32.to_le_bytes());
    hdr[8..12].copy_from_slice(&(TDS_MAX_PKT as u32).to_le_bytes());
    hdr[12..16].copy_from_slice(&1u32.to_le_bytes());
    hdr[16..20].copy_from_slice(&std::process::id().to_le_bytes());
    hdr[24] = 0xE0;
    hdr[25] = if sspi.is_some() { 0x83 } else { 0x03 };
    hdr[32..36].copy_from_slice(&0x0000_0409u32.to_le_bytes());
    let mut var = Vec::new();
    let (hb, ab, sb, dbb) = (utf16le_bytes(host), utf16le_bytes("ApiForge"), utf16le_bytes(server), utf16le_bytes(db));
    let (ub, pb) = if sspi.is_some() { (Vec::new(), Vec::new()) } else { (utf16le_bytes(user), obfuscate_tds_password(pass)) };
    let empty: &[u8] = &[];
    for (slot, b, is_bytes) in [
        (36usize, hb.as_slice(), false), (40, ub.as_slice(), false), (44, pb.as_slice(), false),
        (48, ab.as_slice(), false), (52, sb.as_slice(), false), (60, ab.as_slice(), false),
        (64, empty, false), (68, dbb.as_slice(), false), (78, sspi.unwrap_or(empty), true),
        (82, empty, false), (86, empty, false),
    ] {
        hdr[slot..slot + 2].copy_from_slice(&((94 + var.len()) as u16).to_le_bytes());
        let len_field = if is_bytes { b.len() } else { b.len() / 2 };
        hdr[slot + 2..slot + 4].copy_from_slice(&(len_field as u16).to_le_bytes());
        var.extend_from_slice(b);
    }
    hdr[0..4].copy_from_slice(&((94 + var.len()) as u32).to_le_bytes());
    [&hdr[..], &var[..]].concat()
}

/// Builds a TDS 7.4 `Login7` payload with UTF-16LE fields and obfuscated password.
pub fn build_login7_payload(host: &str, user: &str, pass: &str, server: &str, db: &str) -> Vec<u8> {
    build_login7_with_sspi(host, user, pass, server, db, None)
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

struct ParsedTokens {
    columns: Vec<String>, rows: Vec<Value>, result_sets: Vec<Value>,
    errors: Vec<String>, server_info: String, affected: u64, login_ok: bool, sspi_token: Option<Vec<u8>>,
}

fn parse_token_stream(buf: &[u8]) -> ParsedTokens {
    let mut out = ParsedTokens {
        columns: Vec::new(), rows: Vec::new(), result_sets: Vec::new(),
        errors: Vec::new(), server_info: String::new(), affected: 0, login_ok: false, sspi_token: None,
    };
    let (mut p, mut meta, mut cur_cols, mut cur_rows) = (0usize, Vec::<TdsCol>::new(), Vec::<String>::new(), Vec::<Value>::new());
    while p < buf.len() {
        let tok = buf[p]; p += 1;
        match tok {
            0x81 => {
                if !cur_cols.is_empty() || !cur_rows.is_empty() {
                    out.result_sets.push(json!({ "columns": cur_cols, "rows": cur_rows, "rowCount": cur_rows.len() }));
                    cur_cols = Vec::new(); cur_rows = Vec::new();
                }
                if let Some(c) = parse_colmetadata(buf, &mut p) { cur_cols = c.iter().map(|x| x.name.clone()).collect(); meta = c; } else { break; }
            }
            0xD1 | 0xD2 => {
                let bmp = if tok == 0xD2 { let bl = meta.len().div_ceil(8); let Some(s) = buf.get(p..p + bl) else { break; }; p += bl; Some(s.to_vec()) } else { None };
                let (mut map, mut ok) = (Map::with_capacity(meta.len()), true);
                for (i, col) in meta.iter().enumerate() {
                    let nul = bmp.as_ref().is_some_and(|m| m.get(i / 8).is_some_and(|&v| v & (1 << (i % 8)) != 0));
                    let v = if nul { Value::Null } else if let Some(v) = decode_tds_value(col, buf, &mut p) { v } else { ok = false; break; };
                    map.insert(col.name.clone(), v);
                }
                if !ok { break; }
                if cur_rows.len() < MAX_ROWS { cur_rows.push(Value::Object(map)); }
            }
            0xED => {
                let Some(len) = ru16(buf, &mut p).map(usize::from) else { break; };
                if let Some(d) = buf.get(p..p + len) { out.sspi_token = Some(d.to_vec()); }
                p = p.saturating_add(len).min(buf.len());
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
    if !cur_cols.is_empty() || !cur_rows.is_empty() { out.result_sets.push(json!({ "columns": cur_cols, "rows": cur_rows, "rowCount": cur_rows.len() })); }
    if let Some(first) = out.result_sets.first() {
        out.columns = first["columns"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
        out.rows = first["rows"].as_array().cloned().unwrap_or_default();
    }
    out
}

/// Executes a SQL Server TDS 7.4 query over TCP or TDS-framed TLS, with optional NTLMv2 SSPI.
pub async fn execute_mssql_query(req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant) -> Result<DbQueryResponse, ApiForgeError> {
    let (host, target_port) = (req.host.trim(), if port == 0 { 1433 } else { port });
    let mut tcp = tokio::time::timeout(timeout, TcpStream::connect((host, target_port))).await
        .map_err(|_| ApiForgeError::Stream("SQL Server TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("SQL Server connect failed: {e}")))?;
    write_tds_msg(&mut tcp, 0x12, &build_prelogin_payload(req.use_tls), timeout).await?;
    let (pre_ver, srv_enc) = parse_prelogin_reply(&read_tds_msg(&mut tcp, timeout).await?);
    let mut stream = if (req.use_tls && srv_enc != 0x02) || srv_enc == 0x03 { upgrade_tds_tls(tcp, host, req.verify_tls, timeout).await? } else { MssqlStream::Plain(tcp) };
    let banner = format!("SQL Server TDS 7.4 ({host}:{target_port}){}", if matches!(stream, MssqlStream::Tls(_)) { " [TLS]" } else { "" });
    let ntlm = parse_ntlm_identity(req.username.trim());
    let sspi_t1 = match &ntlm { Some((dom, _)) => Some(ntlm_type1_bytes(dom)?), None => None };
    let login7 = build_login7_with_sspi("ApiForge", req.username.trim(), &req.password, host, req.database.trim(), sspi_t1.as_deref());
    write_tds_msg(&mut stream, 0x10, &login7, timeout).await?;
    let mut ltok = parse_token_stream(&read_tds_msg(&mut stream, timeout).await?);
    if let (Some((dom, usr)), Some(ch)) = (&ntlm, ltok.sspi_token.as_deref()) {
        write_tds_msg(&mut stream, 0x11, &ntlm_type3_bytes(ch, usr, &req.password, dom)?, timeout).await?;
        ltok = parse_token_stream(&read_tds_msg(&mut stream, timeout).await?);
    }
    if !ltok.errors.is_empty() && !ltok.login_ok {
        let err = ltok.errors.join("; ");
        return Ok(DbQueryResponse { ok: false, engine: "mssql".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result: json!({ "mssqlError": err }), raw_text: err.clone(), error: Some(err) });
    }
    let sql = if req.command.trim().is_empty() { DEFAULT_SQL } else { req.command.trim() };
    write_tds_msg(&mut stream, 0x01, &build_sql_batch_payload(sql), timeout).await?;
    let res = parse_token_stream(&read_tds_msg(&mut stream, timeout).await?);
    let err = if res.errors.is_empty() { None } else { Some(res.errors.join("; ")) };
    let ver = if !ltok.server_info.is_empty() { ltok.server_info } else { pre_ver };
    let mut result = json!({ "columns": res.columns, "rows": res.rows, "rowCount": res.rows.len(), "affectedRows": res.affected, "serverVersion": ver });
    if res.result_sets.len() > 1 { if let Some(obj) = result.as_object_mut() { obj.insert("resultSets".into(), Value::Array(res.result_sets)); } }
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
    Ok(DbQueryResponse { ok: err.is_none(), engine: "mssql".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result, raw_text, error: err })
}

#[cfg(test)]
#[path = "db_mssql_tests.rs"]
mod tests;
