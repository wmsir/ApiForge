use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::error::ApiForgeError;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::http_client::shared_client_with_tls;

const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_ROWS: usize = 500;
const DEFAULT_SQL: &str = "SELECT version() AS version, 1 AS ok";

/// Parses a ClickHouse `JSONCompact` payload (`meta`, `data`, `statistics`) into standard table JSON.
pub fn parse_clickhouse_json_compact(body: &str) -> Option<Value> {
    let parsed: Value = serde_json::from_str(body.trim()).ok()?;
    let obj = parsed.as_object()?;
    let meta = obj.get("meta")?.as_array()?;
    let data = obj.get("data")?.as_array()?;

    let mut columns = Vec::with_capacity(meta.len());
    for (idx, col) in meta.iter().enumerate() {
        let name = col
            .get("name")
            .and_then(Value::as_str)
            .map_or_else(|| format!("col_{idx}"), str::to_string);
        columns.push(name);
    }

    let mut rows = Vec::with_capacity(data.len().min(MAX_ROWS));
    for item in data.iter().take(MAX_ROWS) {
        let Some(vals) = item.as_array() else {
            continue;
        };
        let mut row_map = Map::with_capacity(columns.len());
        for (i, col_name) in columns.iter().enumerate() {
            row_map.insert(col_name.clone(), vals.get(i).cloned().unwrap_or(Value::Null));
        }
        rows.push(Value::Object(row_map));
    }

    let statistics = obj.get("statistics").cloned().unwrap_or_else(|| json!({}));
    Some(json!({
        "columns": columns,
        "rows": rows,
        "rowCount": rows.len(),
        "statistics": statistics,
    }))
}

fn build_clickhouse_url(req: &DbQueryRequest, port: u16) -> Result<(url::Url, u16), ApiForgeError> {
    let host = req.host.trim();
    if host.is_empty() {
        return Err(ApiForgeError::InvalidInput("ClickHouse host is required".into()));
    }
    let scheme = if req.use_tls { "https" } else { "http" };
    let target_port = if port == 0 {
        if req.use_tls { 8443 } else { 8123 }
    } else {
        port
    };
    let formatted_host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let mut parsed = url::Url::parse(&format!("{scheme}://{formatted_host}:{target_port}/"))
        .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid ClickHouse URL: {e}")))?;
    {
        let mut qp = parsed.query_pairs_mut();
        qp.append_pair("default_format", "JSONCompact");
        if !req.database.trim().is_empty() {
            qp.append_pair("database", req.database.trim());
        }
    }
    Ok((parsed, target_port))
}

async fn read_capped_body(
    mut resp: reqwest::Response,
    timeout: Duration,
) -> Result<Vec<u8>, ApiForgeError> {
    tokio::time::timeout(timeout, async {
        let mut buf = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| ApiForgeError::Stream(format!("ClickHouse response read failed: {e}")))?
        {
            let remaining = MAX_BODY_BYTES.saturating_sub(buf.len());
            if remaining == 0 {
                break;
            }
            let take = chunk.len().min(remaining);
            buf.extend_from_slice(&chunk[..take]);
            if take < chunk.len() {
                break;
            }
        }
        Ok(buf)
    })
    .await
    .map_err(|_| ApiForgeError::Stream("ClickHouse response body timed out".into()))?
}

/// Executes a ClickHouse SQL query over HTTP/HTTPS using `JSONCompact` format.
pub async fn execute_clickhouse_query(
    req: &DbQueryRequest,
    port: u16,
    timeout: Duration,
    started: Instant,
) -> Result<DbQueryResponse, ApiForgeError> {
    let (url, target_port) = build_clickhouse_url(req, port)?;
    let host = req.host.trim();
    let tls_tag = if req.use_tls { " [TLS]" } else { "" };
    let banner = if req.database.trim().is_empty() {
        format!("ClickHouse ({host}:{target_port}){tls_tag}")
    } else {
        format!("ClickHouse ({host}:{target_port}/{}){tls_tag}", req.database.trim())
    };

    let sql = if req.command.trim().is_empty() { DEFAULT_SQL } else { req.command.trim() };
    let client = shared_client_with_tls(false, req.verify_tls)?;
    let mut builder = client.post(url).timeout(timeout).body(sql.to_string());
    if !req.username.trim().is_empty() {
        builder = builder.header("X-ClickHouse-User", req.username.trim());
    }
    if !req.password.is_empty() {
        builder = builder.header("X-ClickHouse-Key", &req.password);
    }

    let resp = builder
        .send()
        .await
        .map_err(|e| ApiForgeError::Stream(format!("ClickHouse HTTP request failed: {e}")))?;
    let status = resp.status();
    let body_bytes = read_capped_body(resp, timeout).await?;
    let body_text = String::from_utf8_lossy(&body_bytes).into_owned();
    let duration_ms = started.elapsed().as_millis() as u64;

    if !status.is_success() {
        let err_msg = if body_text.trim().is_empty() {
            format!("ClickHouse HTTP {}", status.as_u16())
        } else {
            body_text.trim().to_string()
        };
        let result = json!({ "status": status.as_u16(), "clickhouseError": err_msg });
        return Ok(DbQueryResponse {
            ok: false,
            engine: "clickhouse".into(),
            duration_ms,
            banner,
            result,
            raw_text: body_text,
            error: Some(err_msg),
        });
    }

    if body_text.trim().is_empty() {
        let result = json!({ "affected": true, "message": "OK", "columns": [], "rows": [], "rowCount": 0 });
        return Ok(DbQueryResponse {
            ok: true,
            engine: "clickhouse".into(),
            duration_ms,
            banner,
            result,
            raw_text: "OK".into(),
            error: None,
        });
    }

    if let Some(table) = parse_clickhouse_json_compact(&body_text) {
        let raw_text = serde_json::to_string_pretty(&table).unwrap_or(body_text);
        return Ok(DbQueryResponse {
            ok: true,
            engine: "clickhouse".into(),
            duration_ms,
            banner,
            result: table,
            raw_text,
            error: None,
        });
    }

    let result = serde_json::from_str::<Value>(body_text.trim())
        .unwrap_or_else(|_| json!({ "message": body_text.trim(), "columns": [], "rows": [], "rowCount": 0 }));
    Ok(DbQueryResponse {
        ok: true,
        engine: "clickhouse".into(),
        duration_ms,
        banner,
        result,
        raw_text: body_text,
        error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn parses_json_compact_into_standard_table() {
        let payload = r#"{
            "meta": [{"name": "id", "type": "UInt32"}, {"name": "name", "type": "String"}],
            "data": [[1, "alpha"], [2, "beta"]],
            "rows": 2,
            "statistics": {"elapsed": 0.002, "rows_read": 2, "bytes_read": 32}
        }"#;
        let tbl = parse_clickhouse_json_compact(payload).expect("table");
        assert_eq!(tbl["columns"], json!(["id", "name"]));
        assert_eq!(tbl["rowCount"], json!(2));
        assert_eq!(tbl["rows"][0], json!({"id": 1, "name": "alpha"}));
        assert_eq!(tbl["statistics"]["rows_read"], json!(2));
    }

    #[tokio::test]
    async fn executes_clickhouse_query_over_loopback() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("accept");
            let mut req_buf = Vec::new();
            let mut tmp = [0u8; 1024];
            while !req_buf.windows(4).any(|w| w == b"\r\n\r\n") {
                let n = s.read(&mut tmp).await.expect("read");
                if n == 0 { break; }
                req_buf.extend_from_slice(&tmp[..n]);
            }
            let req_text = String::from_utf8_lossy(&req_buf);
            assert!(req_text.starts_with("POST /?default_format=JSONCompact&database=analytics "));
            assert!(req_text.to_ascii_lowercase().contains("x-clickhouse-user: default"));
            assert!(req_text.to_ascii_lowercase().contains("x-clickhouse-key: secret"));
            let body = r#"{"meta":[{"name":"ver","type":"String"},{"name":"ok","type":"UInt8"}],"data":[["24.8.1",1]],"rows":1,"statistics":{"elapsed":0.001}}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            s.write_all(resp.as_bytes()).await.expect("write");
        });

        let req = DbQueryRequest {
            engine: "clickhouse".into(),
            host: "127.0.0.1".into(),
            port,
            username: "default".into(),
            password: "secret".into(),
            database: "analytics".into(),
            command: "SELECT version() AS ver, 1 AS ok".into(),
            timeout_ms: 3000,
            use_tls: false,
            verify_tls: true,
            ssh_tunnel_id: String::new(),
        };
        let resp = execute_clickhouse_query(&req, port, Duration::from_secs(3), Instant::now())
            .await
            .expect("clickhouse");
        assert!(resp.ok);
        assert_eq!(resp.engine, "clickhouse");
        assert_eq!(resp.result["columns"], json!(["ver", "ok"]));
        assert_eq!(resp.result["rowCount"], json!(1));
        assert_eq!(resp.result["rows"], json!([{"ver": "24.8.1", "ok": 1}]));
    }
}
