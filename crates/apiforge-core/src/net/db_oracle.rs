use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::http_client::shared_client_with_tls;
use crate::net::redact::encode_basic_auth;

const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_TNS_PACKET: usize = 65_535;
const MAX_ROWS: usize = 500;
const DEFAULT_SQL: &str = "SELECT 1 AS ok FROM DUAL";

fn is_ords_request(req: &DbQueryRequest, port: u16) -> bool {
    let low = req.host.trim().to_ascii_lowercase();
    low.starts_with("http://") || low.starts_with("https://") || (req.use_tls && matches!(port, 443 | 8443 | 8080))
}

fn build_ords_url(req: &DbQueryRequest, port: u16) -> Result<url::Url, ApiForgeError> {
    let host = req.host.trim();
    let low = host.to_ascii_lowercase();
    let raw = if low.starts_with("http://") || low.starts_with("https://") {
        let t = host.trim_end_matches('/');
        if t.ends_with("/_/sql") { t.to_string() } else { format!("{t}/_/sql") }
    } else {
        let fmt = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.to_string() };
        let schema = if !req.database.trim().is_empty() { req.database.trim() }
            else if !req.username.trim().is_empty() { req.username.trim() } else { "admin" };
        format!("https://{fmt}:{port}/ords/{schema}/_/sql")
    };
    url::Url::parse(&raw).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid Oracle ORDS URL: {e}")))
}

/// Parses an Oracle ORDS `_/sql` JSON response into standard `{ columns, rows, rowCount }`.
pub fn parse_ords_sql_response(body: &str) -> Result<(Value, Option<String>), ApiForgeError> {
    let parsed: Value = serde_json::from_str(body.trim())
        .map_err(|e| ApiForgeError::Stream(format!("invalid Oracle ORDS JSON: {e}")))?;
    let first = parsed.get("items").and_then(Value::as_array).and_then(|a| a.first())
        .ok_or_else(|| ApiForgeError::Stream("Oracle ORDS response missing items[0]".into()))?;
    if let Some(err) = first.get("errorDetails").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
        return Ok((json!({ "oracleError": err, "errorCode": first.get("errorCode").cloned().unwrap_or(Value::Null) }), Some(err.to_string())));
    }
    if let Some(rs) = first.get("resultSet").and_then(Value::as_object) {
        let mut columns: Vec<String> = Vec::new();
        let items = rs.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut rows = Vec::with_capacity(items.len().min(MAX_ROWS));
        for item in items.into_iter().take(MAX_ROWS) {
            if let Value::Object(ref map) = item {
                for k in map.keys() { if !columns.iter().any(|c| c == k) { columns.push(k.clone()); } }
                rows.push(item);
            } else {
                if !columns.iter().any(|c| c == "value") { columns.push("value".into()); }
                let mut m = Map::new(); m.insert("value".into(), item);
                rows.push(Value::Object(m));
            }
        }
        if columns.is_empty() {
            for m in rs.get("metadata").and_then(Value::as_array).into_iter().flatten() {
                if let Some(c) = m.get("columnName").and_then(Value::as_str) { columns.push(c.to_string()); }
            }
        }
        return Ok((json!({ "columns": columns, "rows": rows, "rowCount": rows.len(), "mode": "ords" }), None));
    }
    let response = first.get("response").cloned().unwrap_or_else(|| json!([]));
    Ok((json!({ "columns": [], "rows": [], "rowCount": 0, "affected": true, "response": response, "mode": "ords" }), None))
}

async fn execute_ords(req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant) -> Result<DbQueryResponse, ApiForgeError> {
    let url = build_ords_url(req, port)?;
    let banner = format!("Oracle ORDS ({url})");
    let sql = if req.command.trim().is_empty() { DEFAULT_SQL } else { req.command.trim() };
    let client = shared_client_with_tls(false, req.verify_tls)?;
    let mut b = client.post(url).timeout(timeout).header("Content-Type", "application/sql").header("Accept", "application/json").body(sql.to_string());
    if !req.username.trim().is_empty() || !req.password.is_empty() {
        b = b.header("Authorization", encode_basic_auth(req.username.trim(), &req.password));
    }
    let mut resp = b.send().await.map_err(|e| ApiForgeError::Stream(format!("Oracle ORDS request failed: {e}")))?;
    let status = resp.status();
    let bytes = tokio::time::timeout(timeout, async {
        let mut buf = Vec::new();
        while let Some(ch) = resp.chunk().await.map_err(|e| ApiForgeError::Stream(format!("Oracle ORDS read failed: {e}")))? {
            let take = ch.len().min(MAX_BODY_BYTES.saturating_sub(buf.len()));
            buf.extend_from_slice(&ch[..take]);
            if take < ch.len() || buf.len() >= MAX_BODY_BYTES { break; }
        }
        Ok::<Vec<u8>, ApiForgeError>(buf)
    }).await.map_err(|_| ApiForgeError::Stream("Oracle ORDS read timed out".into()))??;
    let body = String::from_utf8_lossy(&bytes).into_owned();
    let duration_ms = started.elapsed().as_millis() as u64;
    if !status.is_success() {
        let err = if body.trim().is_empty() { format!("Oracle ORDS HTTP {}", status.as_u16()) } else { body.trim().to_string() };
        return Ok(DbQueryResponse { ok: false, engine: "oracle".into(), duration_ms, banner, result: json!({ "status": status.as_u16(), "oracleError": err }), raw_text: body, error: Some(err) });
    }
    let (result, err) = parse_ords_sql_response(&body)?;
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or(body);
    Ok(DbQueryResponse { ok: err.is_none(), engine: "oracle".into(), duration_ms, banner, result, raw_text, error: err })
}

/// Builds an authentic Oracle TNS Connect (`0x01`) TCP packet for `host:port/service_name`.
pub fn build_tns_connect_packet(host: &str, port: u16, service_name: &str) -> Result<Vec<u8>, ApiForgeError> {
    if [host, service_name].iter().any(|s| s.contains(['(', ')', '\r', '\n', '\0'])) {
        return Err(ApiForgeError::InvalidInput("Oracle host or service name contains invalid characters".into()));
    }
    let desc = format!("(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST={host})(PORT={port}))(CONNECT_DATA=(SERVICE_NAME={service_name})))");
    let total = 58 + desc.len();
    if total > MAX_TNS_PACKET {
        return Err(ApiForgeError::InvalidInput("Oracle TNS Connect descriptor exceeds max packet size".into()));
    }
    let mut pkt = vec![0u8; 58];
    pkt[0..2].copy_from_slice(&(total as u16).to_be_bytes());
    pkt[4] = 0x01;
    pkt[8..10].copy_from_slice(&314u16.to_be_bytes());
    pkt[10..12].copy_from_slice(&300u16.to_be_bytes());
    pkt[14..16].copy_from_slice(&8192u16.to_be_bytes());
    pkt[16..18].copy_from_slice(&65535u16.to_be_bytes());
    pkt[18..20].copy_from_slice(&0x7F08u16.to_be_bytes());
    pkt[22..24].copy_from_slice(&1u16.to_be_bytes());
    pkt[24..26].copy_from_slice(&(desc.len() as u16).to_be_bytes());
    pkt[26..28].copy_from_slice(&58u16.to_be_bytes());
    pkt[32] = 0x41; pkt[33] = 0x41;
    pkt.extend_from_slice(desc.as_bytes());
    Ok(pkt)
}

/// Builds a TNS Data (`0x06`) TTC Protocol Negotiation (`0x01`) request packet.
pub fn build_ttc_protocol_packet() -> Vec<u8> {
    let body: &[u8] = &[0x00, 0x00, 0x01, 0x06, 0x05, 0x04, 0x03, 0x02, 0x01, 0x00];
    let client = b"ApiForge\0";
    let total = (8 + body.len() + client.len()) as u16;
    let mut pkt = Vec::with_capacity(usize::from(total));
    pkt.extend_from_slice(&total.to_be_bytes());
    pkt.extend_from_slice(&[0x00, 0x00, 0x06, 0x00, 0x00, 0x00]);
    pkt.extend_from_slice(body);
    pkt.extend_from_slice(client);
    pkt
}

/// Parses an Oracle TNS Data (`0x06`) TTC Protocol Negotiation (`0x01`) reply into `(ttc_version, server_banner)`.
pub fn parse_ttc_protocol_reply(pkt: &[u8]) -> Option<(u8, String)> {
    if pkt.len() < 12 || pkt[4] != 0x06 || pkt[10] != 0x01 { return None; }
    let ttc_ver = pkt[11];
    let rest = &pkt[12..];
    let start = rest.iter().position(|&b| (0x20..=0x7E).contains(&b))?;
    let end = rest[start..].iter().position(|&b| !(0x20..=0x7E).contains(&b)).map_or(rest.len(), |i| start + i);
    let banner = String::from_utf8_lossy(&rest[start..end]).trim().to_string();
    Some((ttc_ver, banner))
}

/// Parses an Oracle TNS reply packet (`Accept 0x02`, `Refuse 0x04`, `Redirect 0x05`).
pub fn parse_tns_packet(pkt: &[u8], service_name: &str) -> Result<(Value, bool), ApiForgeError> {
    if pkt.len() < 8 { return Err(ApiForgeError::Stream("truncated Oracle TNS packet".into())); }
    let be16 = |o: usize| pkt.get(o..o + 2).map_or(0, |s| u16::from_be_bytes([s[0], s[1]]));
    let txt = |o: usize, l: usize, fb: &str| {
        if l == 0 { fb.to_string() } else { pkt.get(o..o.saturating_add(l)).map_or_else(|| fb.to_string(), |s| String::from_utf8_lossy(s).into_owned()) }
    };
    match pkt[4] {
        0x02 => Ok((json!({ "tnsPacketType": "Accept", "tnsVersion": be16(8), "serviceName": service_name, "detail": txt(usize::from(be16(18)), usize::from(be16(16)), "TNS Accept") }), true)),
        0x04 => Ok((json!({ "tnsPacketType": "Refuse", "tnsVersion": 0, "serviceName": service_name, "detail": txt(12, usize::from(be16(10)), "TNS Refuse") }), false)),
        0x05 => Ok((json!({ "tnsPacketType": "Redirect", "tnsVersion": 0, "serviceName": service_name, "detail": txt(10, usize::from(be16(8)), "TNS Redirect") }), true)),
        other => Ok((json!({ "tnsPacketType": format!("0x{other:02X}"), "tnsVersion": 0, "serviceName": service_name, "detail": format!("Unexpected TNS packet 0x{other:02X}") }), false)),
    }
}

async fn read_tns_packet(stream: &mut TcpStream, timeout: Duration) -> Result<Vec<u8>, ApiForgeError> {
    let mut hdr = [0u8; 8];
    tokio::time::timeout(timeout, stream.read_exact(&mut hdr)).await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS read timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS header read failed: {e}")))?;
    let total = usize::from(u16::from_be_bytes([hdr[0], hdr[1]])).max(8);
    let mut pkt = vec![0u8; total];
    pkt[..8].copy_from_slice(&hdr);
    if total > 8 {
        tokio::time::timeout(timeout, stream.read_exact(&mut pkt[8..])).await
            .map_err(|_| ApiForgeError::Stream("Oracle TNS body read timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS body read failed: {e}")))?;
    }
    Ok(pkt)
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn try_desktop_oracle_cli(req: &DbQueryRequest, port: u16, service: &str) -> Option<Result<Value, String>> {
    use std::io::{ErrorKind, Write};
    use std::process::{Command, Stdio};

    let (host, user, pass) = (req.host.trim(), req.username.trim(), req.password.as_str());
    if [user, pass, host, service].iter().any(|s| s.contains(['\r', '\n', '\0', '@', '/'])) { return None; }
    let script = format!("SET HEADING ON\nSET FEEDBACK OFF\nSET PAGESIZE 500\nSET LINESIZE 1000\nCONNECT {user}/{pass}@{host}:{port}/{service}\n{};\nEXIT;\n", req.command.trim().trim_end_matches(';'));
    for bin in ["sql", "sqlplus"] {
        let mut cmd = Command::new(bin);
        cmd.args(["-S", "/nolog"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)] { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); }
        let mut child = match cmd.spawn() { Ok(c) => c, Err(e) if e.kind() == ErrorKind::NotFound => continue, Err(e) => return Some(Err(format!("failed to start {bin}: {e}"))) };
        if let Some(mut stdin) = child.stdin.take() { let _ = stdin.write_all(script.as_bytes()); }
        if let Ok(out) = child.wait_with_output() {
            let (so, se) = (String::from_utf8_lossy(&out.stdout).trim().to_string(), String::from_utf8_lossy(&out.stderr).trim().to_string());
            if out.status.success() && !so.contains("ORA-") {
                let rows: Vec<Value> = so.lines().take(MAX_ROWS).map(|l| json!({ "output": l })).collect();
                return Some(Ok(json!({ "columns": ["output"], "rows": rows, "rowCount": rows.len(), "mode": bin })));
            }
            return Some(Err(if !se.is_empty() { se } else { so }));
        }
    }
    None
}

async fn negotiate_ttc_banner(stream: &mut TcpStream, timeout: Duration) -> Option<(u8, String)> {
    tokio::time::timeout(timeout, stream.write_all(&build_ttc_protocol_packet())).await.ok()?.ok()?;
    let ttc_pkt = read_tns_packet(stream, timeout).await.ok()?;
    parse_ttc_protocol_reply(&ttc_pkt)
}

/// Executes an Oracle query via ORDS REST-SQL or raw TNS+TTC handshake (+ optional desktop CLI).
pub async fn execute_oracle_query(
    req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant,
) -> Result<DbQueryResponse, ApiForgeError> {
    if is_ords_request(req, port) { return execute_ords(req, port, timeout, started).await; }
    let (host, target_port) = (req.host.trim(), if port == 0 { 1521 } else { port });
    let service = if req.database.trim().is_empty() { "ORCL" } else { req.database.trim() };
    let mut banner = format!("Oracle TNS ({host}:{target_port}/{service})");
    let pkt = build_tns_connect_packet(host, target_port, service)?;

    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host, target_port))).await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS connect failed: {e}")))?;
    tokio::time::timeout(timeout, stream.write_all(&pkt)).await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS write failed: {e}")))?;
    let reply = read_tns_packet(&mut stream, timeout).await?;
    let (mut diag, accepted) = parse_tns_packet(&reply, service)?;

    if accepted {
        let ttc = negotiate_ttc_banner(&mut stream, timeout.min(Duration::from_secs(3))).await;
        if let Some((ttc_ver, srv_banner)) = ttc {
            if let Some(obj) = diag.as_object_mut() {
                obj.insert("ttcVersion".into(), Value::from(ttc_ver));
                if !srv_banner.is_empty() { obj.insert("serverBanner".into(), Value::String(srv_banner.clone())); }
            }
            if !srv_banner.is_empty() {
                banner = format!("Oracle TTC v{ttc_ver} ({host}:{target_port}/{service}) — {srv_banner}");
            }
        }
    }

    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    if accepted && !req.command.trim().is_empty() && !req.username.trim().is_empty() {
        let (req_c, sv) = (req.clone(), service.to_string());
        if let Ok(Ok(Some(outcome))) = tokio::time::timeout(timeout, tokio::task::spawn_blocking(move || try_desktop_oracle_cli(&req_c, target_port, &sv))).await {
            let duration_ms = started.elapsed().as_millis() as u64;
            return match outcome {
                Ok(v) => Ok(DbQueryResponse { ok: true, engine: "oracle".into(), duration_ms, banner, raw_text: serde_json::to_string_pretty(&v).unwrap_or_else(|_| v.to_string()), result: v, error: None }),
                Err(m) => Ok(DbQueryResponse { ok: false, engine: "oracle".into(), duration_ms, banner, result: json!({ "oracleError": m }), raw_text: m.clone(), error: Some(m) }),
            };
        }
    }
    let raw_text = serde_json::to_string_pretty(&diag).unwrap_or_else(|_| diag.to_string());
    let error = if accepted { None } else { diag.get("detail").and_then(Value::as_str).map(str::to_string) };
    Ok(DbQueryResponse { ok: accepted, engine: "oracle".into(), duration_ms: started.elapsed().as_millis() as u64, banner, result: diag, raw_text, error })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn builds_tns_connect_ttc_and_parses_ords_table() {
        let pkt = build_tns_connect_packet("db.local", 1521, "XEPDB1").expect("tns");
        assert_eq!((pkt[4], usize::from(u16::from_be_bytes([pkt[0], pkt[1]]))), (0x01, pkt.len()));
        let ttc = build_ttc_protocol_packet();
        assert_eq!((ttc[4], ttc[10], ttc[11]), (0x06, 0x01, 0x06));
        let (tbl, err) = parse_ords_sql_response(r#"{"items":[{"resultSet":{"items":[{"id":1,"name":"Oracle"}]}}]}"#).expect("ords");
        assert!(err.is_none() && tbl["columns"] == json!(["id", "name"]) && tbl["rowCount"] == json!(1));
    }

    #[tokio::test]
    async fn negotiates_tns_accept_and_ttc_server_banner_over_loopback() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("accept");
            let c = read_tns_packet(&mut s, Duration::from_secs(2)).await.expect("conn");
            assert_eq!(c[4], 0x01);
            let mut acc = vec![0u8; 24]; acc[1] = 24; acc[4] = 0x02; acc[8..10].copy_from_slice(&314u16.to_be_bytes());
            s.write_all(&acc).await.expect("acc");
            let ttc_req = read_tns_packet(&mut s, Duration::from_secs(2)).await.expect("ttc");
            assert_eq!((ttc_req[4], ttc_req[10]), (0x06, 0x01));
            let ver = b"Linux-x86_64/Oracle Database 19c\0";
            let mut rep = vec![0u8; 13 + ver.len()];
            let l = rep.len() as u16; rep[0..2].copy_from_slice(&l.to_be_bytes());
            rep[4] = 0x06; rep[10] = 0x01; rep[11] = 6; rep[12] = 0; rep[13..].copy_from_slice(ver);
            s.write_all(&rep).await.expect("ttc rep");
        });
        let req = DbQueryRequest {
            engine: "oracle".into(), host: "127.0.0.1".into(), port, username: String::new(), password: String::new(),
            database: "ORCLPDB1".into(), command: String::new(), timeout_ms: 3000, use_tls: false, verify_tls: true, ssh_tunnel_id: String::new(),
        };
        let resp = execute_oracle_query(&req, port, Duration::from_secs(3), Instant::now()).await.expect("oracle");
        assert!(resp.ok && resp.result["ttcVersion"] == json!(6));
        assert_eq!(resp.result["serverBanner"], json!("Linux-x86_64/Oracle Database 19c"));
    }
}
