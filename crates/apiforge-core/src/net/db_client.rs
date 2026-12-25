use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;

const MAX_RESP_BYTES: usize = 4 * 1024 * 1024;
fn default_timeout_ms() -> u64 { 10_000 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbQueryRequest {
    pub engine: String,
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub command: String,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbQueryResponse {
    pub ok: bool,
    pub engine: String,
    pub duration_ms: u64,
    pub banner: String,
    pub result: Value,
    pub raw_text: String,
    #[serde(default)]
    pub error: Option<String>,
}

/// Encodes a command argument slice into a RESP2 array frame.
pub fn encode_resp_command(args: &[&str]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(format!("*{}\r\n", args.len()).as_bytes());
    for arg in args {
        out.extend_from_slice(format!("${}\r\n", arg.len()).as_bytes());
        out.extend_from_slice(arg.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    out
}

fn find_crlf(bytes: &[u8], start: usize) -> Option<usize> {
    bytes[start..].windows(2).position(|w| w == b"\r\n").map(|p| start + p)
}

fn parse_resp_at(bytes: &[u8], pos: usize, depth: u8) -> Result<Option<(Value, usize)>, ApiForgeError> {
    if depth > 32 { return Err(ApiForgeError::Stream("RESP nesting depth exceeded".into())); }
    if pos >= bytes.len() { return Ok(None); }
    let Some(eol) = find_crlf(bytes, pos) else { return Ok(None); };
    let line = String::from_utf8_lossy(&bytes[pos + 1..eol]).into_owned();
    let next = eol + 2;
    match bytes[pos] {
        b'+' => Ok(Some((Value::String(line), next))),
        b'-' => Ok(Some((json!({ "redisError": line }), next))),
        b':' => Ok(Some((Value::from(line.trim().parse::<i64>().map_err(|_| ApiForgeError::Stream(format!("invalid RESP integer: {line}")))?), next))),
        b'$' => {
            let len = line.trim().parse::<isize>().map_err(|_| ApiForgeError::Stream(format!("invalid RESP bulk length: {line}")))?;
            if len < 0 { return Ok(Some((Value::Null, next))); }
            let end = next.saturating_add(len as usize);
            if end + 2 > bytes.len() { return Ok(None); }
            Ok(Some((Value::String(String::from_utf8_lossy(&bytes[next..end]).into_owned()), end + 2)))
        }
        b'*' => {
            let count = line.trim().parse::<isize>().map_err(|_| ApiForgeError::Stream(format!("invalid RESP array length: {line}")))?;
            if count < 0 { return Ok(Some((Value::Null, next))); }
            let (mut cur, mut items) = (next, Vec::with_capacity((count as usize).min(4096)));
            for _ in 0..count {
                match parse_resp_at(bytes, cur, depth + 1)? {
                    Some((val, nxt)) => { items.push(val); cur = nxt; }
                    None => return Ok(None),
                }
            }
            Ok(Some((Value::Array(items), cur)))
        }
        other => Err(ApiForgeError::Stream(format!("unexpected RESP prefix byte: 0x{other:02x}"))),
    }
}

/// Parses one complete RESP2 value from `bytes`, returning `(Value, consumed_bytes)`.
pub fn parse_resp_value(bytes: &[u8]) -> Result<(Value, usize), ApiForgeError> {
    parse_resp_at(bytes, 0, 0)?.ok_or_else(|| ApiForgeError::Stream("incomplete RESP response".into()))
}

fn split_redis_args(input: &str) -> Vec<String> {
    let (mut args, mut cur, mut quote, mut esc) = (Vec::new(), String::new(), None::<char>, false);
    for ch in input.trim().chars() {
        if esc { cur.push(ch); esc = false; continue; }
        if ch == '\\' && quote.is_some() { esc = true; continue; }
        if let Some(q) = quote { if ch == q { quote = None; } else { cur.push(ch); } }
        else if ch == '"' || ch == '\'' { quote = Some(ch); }
        else if ch.is_whitespace() { if !cur.is_empty() { args.push(std::mem::take(&mut cur)); } }
        else { cur.push(ch); }
    }
    if !cur.is_empty() { args.push(cur); }
    args
}

async fn send_redis_cmd(stream: &mut TcpStream, args: &[&str], timeout: Duration) -> Result<Value, ApiForgeError> {
    let frame = encode_resp_command(args);
    tokio::time::timeout(timeout, stream.write_all(&frame)).await
        .map_err(|_| ApiForgeError::Stream("Redis write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Redis write failed: {e}")))?;
    let (mut buf, mut chunk) = (Vec::with_capacity(1024), [0u8; 4096]);
    loop {
        if let Some((val, _)) = parse_resp_at(&buf, 0, 0)? { return Ok(val); }
        if buf.len() >= MAX_RESP_BYTES { return Err(ApiForgeError::Stream("Redis response exceeded 4 MiB limit".into())); }
        let n = tokio::time::timeout(timeout, stream.read(&mut chunk)).await
            .map_err(|_| ApiForgeError::Stream("Redis read timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("Redis read failed: {e}")))?;
        if n == 0 { return Err(ApiForgeError::Stream("Redis connection closed before full reply".into())); }
        buf.extend_from_slice(&chunk[..n]);
    }
}

fn redis_err_resp(host: &str, port: u16, started: Instant, val: Value, err: String) -> DbQueryResponse {
    DbQueryResponse {
        ok: false, engine: "redis".into(), duration_ms: started.elapsed().as_millis() as u64,
        banner: format!("redis://{host}:{port}"), result: val, raw_text: err.clone(), error: Some(err),
    }
}

async fn execute_redis(req: &DbQueryRequest, port: u16, timeout: Duration, started: Instant) -> Result<DbQueryResponse, ApiForgeError> {
    let host = req.host.trim();
    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host, port))).await
        .map_err(|_| ApiForgeError::Stream("Redis TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Redis connect failed: {e}")))?;
    if !req.password.is_empty() {
        let auth = if req.username.trim().is_empty() {
            send_redis_cmd(&mut stream, &["AUTH", &req.password], timeout).await?
        } else {
            send_redis_cmd(&mut stream, &["AUTH", req.username.trim(), &req.password], timeout).await?
        };
        if let Some(err) = auth.get("redisError").and_then(Value::as_str).map(str::to_string) {
            return Ok(redis_err_resp(host, port, started, auth, err));
        }
    }
    if !req.database.trim().is_empty() {
        let sel = send_redis_cmd(&mut stream, &["SELECT", req.database.trim()], timeout).await?;
        if let Some(err) = sel.get("redisError").and_then(Value::as_str).map(str::to_string) {
            return Ok(redis_err_resp(host, port, started, sel, err));
        }
    }
    let raw_cmd = if req.command.trim().is_empty() { "PING" } else { req.command.trim() };
    let owned = split_redis_args(raw_cmd);
    let refs: Vec<&str> = owned.iter().map(String::as_str).collect();
    let result = send_redis_cmd(&mut stream, &refs, timeout).await?;
    let redis_err = result.get("redisError").and_then(Value::as_str).map(str::to_string);
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
    Ok(DbQueryResponse {
        ok: redis_err.is_none(), engine: "redis".into(), duration_ms: started.elapsed().as_millis() as u64,
        banner: format!("Redis RESP2 ({host}:{port})"), result, raw_text, error: redis_err,
    })
}

async fn probe_mysql(host: &str, port: u16, timeout: Duration, started: Instant) -> Result<DbQueryResponse, ApiForgeError> {
    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host, port))).await
        .map_err(|_| ApiForgeError::Stream("MySQL TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("MySQL connect failed: {e}")))?;
    let mut buf = [0u8; 512];
    let n = tokio::time::timeout(timeout, stream.read(&mut buf)).await
        .map_err(|_| ApiForgeError::Stream("MySQL greeting read timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("MySQL greeting read failed: {e}")))?;
    let (proto_ver, server_ver, conn_id) = if n >= 6 {
        let rest = &buf[5..n];
        let nul = rest.iter().position(|&b| b == 0).unwrap_or(rest.len());
        let cid = if nul + 5 <= rest.len() { u32::from_le_bytes([rest[nul + 1], rest[nul + 2], rest[nul + 3], rest[nul + 4]]) } else { 0 };
        (buf[4], String::from_utf8_lossy(&rest[..nul]).into_owned(), cid)
    } else { (0, "unknown".into(), 0) };
    let result = json!({
        "reachable": true, "host": host, "port": port, "protocolVersion": proto_ver,
        "serverVersion": server_ver, "connectionId": conn_id,
        "guidance": "TCP handshake and MySQL server greeting verified. Use an HTTP API gateway or dedicated SQL console for full SQL queries."
    });
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_default();
    Ok(DbQueryResponse {
        ok: true, engine: "mysql".into(), duration_ms: started.elapsed().as_millis() as u64,
        banner: format!("MySQL v{proto_ver} — {server_ver}"), result, raw_text, error: None,
    })
}

async fn probe_postgres(host: &str, port: u16, user: &str, db: &str, timeout: Duration, started: Instant) -> Result<DbQueryResponse, ApiForgeError> {
    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host, port))).await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL connect failed: {e}")))?;
    tokio::time::timeout(timeout, stream.write_all(&[0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f])).await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL probe write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL probe write failed: {e}")))?;
    let mut reply = [0u8; 1];
    let n = tokio::time::timeout(timeout, stream.read(&mut reply)).await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL probe read timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL probe read failed: {e}")))?;
    let ssl_status = match (n, reply[0]) { (1, b'S') => "supported", (1, b'N') => "disabled", _ => "unknown" };
    let mut startup_tag = String::new();
    if ssl_status == "disabled" {
        let u = if user.trim().is_empty() { "postgres" } else { user.trim() };
        let d = if db.trim().is_empty() { u } else { db.trim() };
        let mut pkt = vec![0u8; 4];
        pkt.extend_from_slice(&196_608u32.to_be_bytes());
        for (k, v) in [("user", u), ("database", d)] {
            pkt.extend_from_slice(k.as_bytes()); pkt.push(0); pkt.extend_from_slice(v.as_bytes()); pkt.push(0);
        }
        pkt.push(0);
        let len = (pkt.len() as u32).to_be_bytes();
        pkt[..4].copy_from_slice(&len);
        if stream.write_all(&pkt).await.is_ok() {
            let mut hdr = [0u8; 5];
            if let Ok(Ok(5)) = tokio::time::timeout(Duration::from_secs(2), stream.read_exact(&mut hdr)).await {
                startup_tag = format!("wire-tag '{}'", hdr[0] as char);
            }
        }
    }
    let result = json!({
        "reachable": true, "host": host, "port": port, "ssl": ssl_status, "startupProbe": startup_tag,
        "guidance": "TCP connectivity and PostgreSQL protocol negotiation verified. Use an HTTP API gateway or dedicated SQL client for full SQL execution."
    });
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_default();
    Ok(DbQueryResponse {
        ok: true, engine: "postgres".into(), duration_ms: started.elapsed().as_millis() as u64,
        banner: format!("PostgreSQL ({host}:{port}) — SSL {ssl_status}"), result, raw_text, error: None,
    })
}

pub async fn execute_db_query(req: DbQueryRequest) -> Result<DbQueryResponse, ApiForgeError> {
    let engine = req.engine.trim().to_ascii_lowercase();
    let host = req.host.trim();
    if host.is_empty() { return Err(ApiForgeError::InvalidInput("database host is required".into())); }
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
    let started = Instant::now();
    match engine.as_str() {
        "redis" => execute_redis(&req, if req.port == 0 { 6379 } else { req.port }, timeout, started).await,
        "mysql" => probe_mysql(host, if req.port == 0 { 3306 } else { req.port }, timeout, started).await,
        "postgres" | "postgresql" => probe_postgres(host, if req.port == 0 { 5432 } else { req.port }, &req.username, &req.database, timeout, started).await,
        _ => Err(ApiForgeError::InvalidInput(format!("unsupported database engine: {engine}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn encodes_and_parses_resp_primitives_and_nested_arrays() {
        assert_eq!(encode_resp_command(&["SET", "k", "hi there"]), b"*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$8\r\nhi there\r\n");
        assert_eq!(parse_resp_value(b"+PONG\r\n").expect("pong").0, Value::String("PONG".into()));
        assert_eq!(parse_resp_value(b":42\r\n").expect("int").0, Value::from(42));
        assert_eq!(parse_resp_value(b"$-1\r\n").expect("null").0, Value::Null);
        let nested = b"*2\r\n*2\r\n$3\r\nfoo\r\n:7\r\n$-1\r\n";
        assert_eq!(parse_resp_value(nested).expect("nested"), (json!([["foo", 7], null]), nested.len()));
    }

    #[tokio::test]
    async fn executes_redis_and_mysql_probe_over_loopback() {
        let r_srv = TcpListener::bind("127.0.0.1:0").await.expect("bind redis");
        let r_port = r_srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            if let Ok((mut s, _)) = r_srv.accept().await {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf).await; let _ = s.write_all(b"+OK\r\n").await;
                let _ = s.read(&mut buf).await; let _ = s.write_all(b"*2\r\n$4\r\nname\r\n$8\r\nApiForge\r\n").await;
            }
        });
        let resp = execute_db_query(DbQueryRequest {
            engine: "redis".into(), host: "127.0.0.1".into(), port: r_port, username: String::new(),
            password: "secret".into(), database: String::new(), command: "HGETALL app".into(), timeout_ms: 3000,
        }).await.expect("redis");
        assert!(resp.ok && resp.result == json!(["name", "ApiForge"]));

        let m_srv = TcpListener::bind("127.0.0.1:0").await.expect("bind mysql");
        let m_port = m_srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            if let Ok((mut s, _)) = m_srv.accept().await {
                let mut pkt = vec![0x10, 0x00, 0x00, 0x00, 0x0a];
                pkt.extend_from_slice(b"8.0.36\0"); pkt.extend_from_slice(&99u32.to_le_bytes());
                let _ = s.write_all(&pkt).await;
            }
        });
        let m = execute_db_query(DbQueryRequest {
            engine: "mysql".into(), host: "127.0.0.1".into(), port: m_port, username: String::new(),
            password: String::new(), database: String::new(), command: String::new(), timeout_ms: 3000,
        }).await.expect("mysql");
        assert!(m.ok && m.banner.contains("8.0.36"));
    }
}
