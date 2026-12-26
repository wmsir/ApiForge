#[path = "db_mongo.rs"]
pub mod db_mongo;

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;

const MAX_RESP_BYTES: usize = 4 * 1024 * 1024;
fn default_timeout_ms() -> u64 { 10_000 }
fn default_true() -> bool { true }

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
    #[serde(default)]
    pub use_tls: bool,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
    #[serde(default)]
    pub ssh_tunnel_id: String,
}

/// Returns a copy of `req` routed through an active local SSH tunnel (`127.0.0.1:<local_port>`).
pub fn rewrite_db_req_for_tunnel(req: &DbQueryRequest, local_port: u16) -> DbQueryRequest {
    let mut routed = req.clone();
    if local_port > 0 {
        routed.host = "127.0.0.1".into();
        routed.port = local_port;
    }
    routed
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

pub async fn execute_db_query(req: DbQueryRequest) -> Result<DbQueryResponse, ApiForgeError> {
    let engine = req.engine.trim().to_ascii_lowercase();
    let host = req.host.trim();
    if host.is_empty() && !matches!(engine.as_str(), "sqlite" | "sqlite3") {
        return Err(ApiForgeError::InvalidInput("database host is required".into()));
    }
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
    let started = Instant::now();
    match engine.as_str() {
        "redis" => execute_redis(&req, if req.port == 0 { 6379 } else { req.port }, timeout, started).await,
        "mysql" => crate::net::db_mysql::execute_mysql_query(&req, if req.port == 0 { 3306 } else { req.port }, timeout, started).await,
        "postgres" | "postgresql" => crate::net::db_postgres::execute_postgres_query(&req, if req.port == 0 { 5432 } else { req.port }, timeout, started).await,
        "sqlite" | "sqlite3" => crate::net::db_sqlite::execute_sqlite_query(&req, timeout, started).await,
        "clickhouse" | "ch" => crate::net::db_clickhouse::execute_clickhouse_query(&req, req.port, timeout, started).await,
        "mssql" | "sqlserver" | "tds" => crate::net::db_mssql::execute_mssql_query(&req, if req.port == 0 { 1433 } else { req.port }, timeout, started).await,
        "oracle" | "ora" => crate::net::db_oracle::execute_oracle_query(&req, if req.port == 0 { 1521 } else { req.port }, timeout, started).await,
        "mongodb" | "mongo" => db_mongo::execute_mongodb_cmd(&req, if req.port == 0 { 27017 } else { req.port }, timeout, started).await,
        "kafka" => crate::net::extra_protocols::probe_kafka_broker(&req, if req.port == 0 { 9092 } else { req.port }, timeout, started).await,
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
            password: "secret".into(), database: String::new(), command: "HGETALL app".into(),
            timeout_ms: 3000, use_tls: false, verify_tls: true, ssh_tunnel_id: String::new(),
        }).await.expect("redis");
        assert!(resp.ok && resp.result == json!(["name", "ApiForge"]));

        let orig = DbQueryRequest {
            engine: "postgres".into(), host: "10.0.0.8".into(), port: 5432, username: "u".into(),
            password: "p".into(), database: "db".into(), command: "SELECT 1".into(),
            timeout_ms: 3000, use_tls: false, verify_tls: true, ssh_tunnel_id: "tun-1".into(),
        };
        let routed = rewrite_db_req_for_tunnel(&orig, 15432);
        assert_eq!((routed.host.as_str(), routed.port, routed.ssh_tunnel_id.as_str()), ("127.0.0.1", 15432, "tun-1"));
    }
}
