use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiForgeError;

const DEFAULT_PAGE_LIMIT: usize = 200;
const MAX_PAGE_LIMIT: usize = 1_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteNativeRequest {
    pub db_path: String,
    pub sql: String,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteNativeResponse {
    pub ok: bool,
    pub engine: String,
    pub duration_ms: u64,
    pub columns: Vec<String>,
    pub rows: Vec<Value>,
    pub rows_affected: usize,
    #[serde(default)]
    pub total_count: Option<usize>,
    pub page_limit: usize,
    pub page_offset: usize,
    pub mode: String,
    #[serde(default)]
    pub error: Option<String>,
}

/// Splits a multi-statement SQLite script into individual executable statements,
/// respecting quoted strings, comments, and `CREATE TRIGGER ... BEGIN ... END`.
pub fn split_sql_statements(sql: &str) -> Vec<String> {
    let bytes = sql.as_bytes();
    let (mut out, mut start, mut i) = (Vec::new(), 0usize, 0usize);
    let (mut quote, mut in_bracket, mut in_line, mut in_block) = (None::<u8>, false, false, false);
    let (mut saw_create, mut saw_trigger, mut trigger_depth) = (false, false, 0usize);

    while i < bytes.len() {
        let b = bytes[i];
        if in_line {
            if b == b'\n' { in_line = false; }
            i += 1;
            continue;
        }
        if in_block {
            if b == b'*' && bytes.get(i + 1) == Some(&b'/') { in_block = false; i += 2; } else { i += 1; }
            continue;
        }
        if let Some(q) = quote {
            if b == q {
                if bytes.get(i + 1) == Some(&q) { i += 2; continue; }
                quote = None;
            }
            i += 1;
            continue;
        }
        if in_bracket {
            if b == b']' { in_bracket = false; }
            i += 1;
            continue;
        }
        if b == b'-' && bytes.get(i + 1) == Some(&b'-') { in_line = true; i += 2; continue; }
        if b == b'/' && bytes.get(i + 1) == Some(&b'*') { in_block = true; i += 2; continue; }
        if matches!(b, b'\'' | b'"' | b'`') { quote = Some(b); i += 1; continue; }
        if b == b'[' { in_bracket = true; i += 1; continue; }

        if b.is_ascii_alphabetic() {
            let ws = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') { i += 1; }
            let word = &sql[ws..i];
            if trigger_depth == 0 {
                if word.eq_ignore_ascii_case("CREATE") { saw_create = true; }
                else if saw_create && word.eq_ignore_ascii_case("TRIGGER") { saw_trigger = true; }
                else if saw_trigger && word.eq_ignore_ascii_case("BEGIN") { trigger_depth = 1; }
            } else if word.eq_ignore_ascii_case("CASE") {
                trigger_depth += 1;
            } else if word.eq_ignore_ascii_case("END") {
                trigger_depth = trigger_depth.saturating_sub(1);
            }
            continue;
        }

        if b == b';' && trigger_depth == 0 {
            let seg = sql[start..i].trim();
            if !seg.is_empty() { out.push(seg.to_string()); }
            start = i + 1;
            saw_create = false;
            saw_trigger = false;
        }
        i += 1;
    }

    let tail = sql[start..].trim();
    if !tail.is_empty() { out.push(tail.to_string()); }
    out
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
mod desktop_sqlite {
    use std::fmt::Write as _;
    use std::time::{Duration, Instant};

    use rusqlite::types::ValueRef;
    use rusqlite::{Connection, OpenFlags};
    use serde_json::{Map, Value};

    use super::{split_sql_statements, SqliteNativeResponse};

    const MAX_TOTAL_SCAN: usize = 100_000;

    fn value_ref_to_json(val: ValueRef<'_>) -> Value {
        match val {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(i) => Value::from(i),
            ValueRef::Real(f) => serde_json::Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
            ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
            ValueRef::Blob(bytes) => {
                let mut hex = String::with_capacity(2 + bytes.len() * 2);
                hex.push_str("0x");
                for b in bytes { let _ = write!(&mut hex, "{b:02x}"); }
                Value::String(hex)
            }
        }
    }

    fn err_resp(started: Instant, page_limit: usize, page_offset: usize, msg: String) -> SqliteNativeResponse {
        SqliteNativeResponse {
            ok: false, engine: "sqlite".into(), duration_ms: started.elapsed().as_millis() as u64,
            columns: Vec::new(), rows: Vec::new(), rows_affected: 0, total_count: None,
            page_limit, page_offset, mode: "native".into(), error: Some(msg),
        }
    }

    pub(super) fn run_blocking(
        db_path: &str, sql: &str, page_limit: usize, page_offset: usize, read_only: bool,
    ) -> SqliteNativeResponse {
        let started = Instant::now();
        let conn = if db_path == ":memory:" {
            Connection::open_in_memory()
        } else if read_only {
            Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        } else {
            Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE)
        };
        let conn = match conn {
            Ok(c) => c,
            Err(e) => return err_resp(started, page_limit, page_offset, e.to_string()),
        };
        let _ = conn.busy_timeout(Duration::from_millis(5_000));
        if !read_only { let _ = conn.execute_batch("PRAGMA foreign_keys = ON;"); }

        let statements = split_sql_statements(sql);
        if statements.is_empty() {
            return err_resp(started, page_limit, page_offset, "SQL statement is empty".into());
        }

        let changes_before = conn.total_changes();
        let (mut last_columns, mut last_rows, mut last_total) = (Vec::new(), Vec::new(), None);

        for stmt_sql in &statements {
            let mut stmt = match conn.prepare(stmt_sql) {
                Ok(s) => s,
                Err(e) => return err_resp(started, page_limit, page_offset, e.to_string()),
            };
            let col_count = stmt.column_count();
            if col_count == 0 {
                if let Err(e) = stmt.execute(rusqlite::params![]) {
                    return err_resp(started, page_limit, page_offset, e.to_string());
                }
                continue;
            }

            let columns: Vec<String> = (0..col_count)
                .map(|idx| stmt.column_name(idx).unwrap_or("").to_string())
                .collect();
            let mut cursor = match stmt.query(rusqlite::params![]) {
                Ok(r) => r,
                Err(e) => return err_resp(started, page_limit, page_offset, e.to_string()),
            };
            let (mut collected, mut total_seen, mut count_capped) = (Vec::with_capacity(page_limit.min(256)), 0usize, false);

            loop {
                match cursor.next() {
                    Ok(Some(row)) => {
                        if total_seen >= page_offset && collected.len() < page_limit {
                            let mut obj = Map::with_capacity(columns.len());
                            for (idx, col_name) in columns.iter().enumerate() {
                                let val = match row.get_ref(idx) {
                                    Ok(vr) => value_ref_to_json(vr),
                                    Err(e) => return err_resp(started, page_limit, page_offset, e.to_string()),
                                };
                                obj.insert(col_name.clone(), val);
                            }
                            collected.push(Value::Object(obj));
                        }
                        total_seen += 1;
                        if total_seen >= MAX_TOTAL_SCAN && collected.len() >= page_limit {
                            count_capped = true;
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(e) => return err_resp(started, page_limit, page_offset, e.to_string()),
                }
            }
            last_columns = columns;
            last_rows = collected;
            last_total = if count_capped { None } else { Some(total_seen) };
        }

        SqliteNativeResponse {
            ok: true, engine: "sqlite".into(), duration_ms: started.elapsed().as_millis() as u64,
            columns: last_columns, rows: last_rows,
            rows_affected: conn.total_changes().saturating_sub(changes_before) as usize,
            total_count: last_total, page_limit, page_offset, mode: "native".into(), error: None,
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn run_mobile_overlay(
    db_path: &str, sql: &str, page_limit: usize, page_offset: usize, read_only: bool,
) -> Result<SqliteNativeResponse, ApiForgeError> {
    let started = std::time::Instant::now();
    let up = sql.trim_start().to_ascii_uppercase();
    let is_query = up.starts_with("SELECT ") || up.starts_with("WITH ") || up.starts_with("PRAGMA ");
    if read_only && !is_query {
        return Ok(SqliteNativeResponse {
            ok: false, engine: "sqlite".into(), duration_ms: started.elapsed().as_millis() as u64,
            columns: Vec::new(), rows: Vec::new(), rows_affected: 0, total_count: None,
            page_limit, page_offset, mode: "overlay".into(),
            error: Some("Database opened in read-only mode".into()),
        });
    }
    let resp = crate::net::db_sqlite_write::execute_sqlite_overlay(db_path, sql)?;
    let columns = resp.result.get("columns").and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let all_rows = resp.result.get("rows").and_then(Value::as_array).cloned().unwrap_or_default();
    let total_count = is_query.then_some(all_rows.len());
    let rows = all_rows.into_iter().skip(page_offset).take(page_limit).collect();
    let rows_affected = resp.result.get("changes").and_then(Value::as_u64).unwrap_or(0) as usize;
    Ok(SqliteNativeResponse {
        ok: resp.ok, engine: "sqlite".into(), duration_ms: started.elapsed().as_millis() as u64,
        columns, rows, rows_affected, total_count, page_limit, page_offset,
        mode: "overlay".into(), error: resp.error,
    })
}

/// Executes full SQLite SQL (DDL, DML, transactions, CTEs, window functions, foreign keys, PRAGMA)
/// natively on desktop or via the overlay engine on mobile platforms.
pub async fn execute_sqlite_native(
    req: SqliteNativeRequest,
) -> Result<SqliteNativeResponse, ApiForgeError> {
    let db_path = req.db_path.trim().to_string();
    let sql = req.sql.trim().to_string();
    if db_path.is_empty() || db_path.contains('\0') {
        return Err(ApiForgeError::InvalidInput("valid SQLite db_path is required".into()));
    }
    if sql.is_empty() {
        return Err(ApiForgeError::InvalidInput("SQL statement is required".into()));
    }
    let page_limit = req.limit.unwrap_or(DEFAULT_PAGE_LIMIT).clamp(1, MAX_PAGE_LIMIT);
    let page_offset = req.offset.unwrap_or(0);
    let read_only = req.read_only;

    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        tokio::task::spawn_blocking(move || {
            desktop_sqlite::run_blocking(&db_path, &sql, page_limit, page_offset, read_only)
        })
        .await
        .map_err(|e| ApiForgeError::Stream(format!("SQLite native task failed: {e}")))
    }

    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    {
        tokio::task::spawn_blocking(move || {
            run_mobile_overlay(&db_path, &sql, page_limit, page_offset, read_only)
        })
        .await
        .map_err(|e| ApiForgeError::Stream(format!("SQLite overlay task failed: {e}")))?
    }
}

#[cfg(test)]
#[path = "db_sqlite_native_tests.rs"]
mod tests;
