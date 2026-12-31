#[path = "db_sqlite_export.rs"]
mod db_sqlite_export;

use std::collections::HashMap;
use std::path::Path;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::error::ApiForgeError;
use crate::net::db_client::DbQueryResponse;
use crate::net::db_sqlite_btree::db_sqlite_sql::eval_sqlite_sql_with_tables;
use crate::net::db_sqlite_btree::query_sqlite_pure_rust;
use db_sqlite_export::format_sql_literal;

pub use db_sqlite_export::{export_db_result, DbExportRequest, DbExportResponse};

const MAX_ROWS: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqliteMutationRequest {
    pub db_path: String,
    pub sql: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct SqliteOverlay {
    tables: HashMap<String, OverlayTable>,
    #[serde(default)]
    dropped: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct OverlayTable {
    columns: Vec<String>,
    rows: Vec<Value>,
}

fn overlay_path(db_path: &str) -> String { format!("{db_path}.apiforge.overlay.json") }

fn load_overlay(db_path: &str) -> SqliteOverlay {
    std::fs::read_to_string(overlay_path(db_path)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save_overlay(db_path: &str, ov: &SqliteOverlay) -> Result<(), ApiForgeError> {
    std::fs::write(overlay_path(db_path), serde_json::to_string_pretty(ov)?).map_err(ApiForgeError::Io)
}

fn unquote_ident(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2 && matches!((t.as_bytes()[0], t.as_bytes()[t.len() - 1]), (b'"', b'"') | (b'`', b'`') | (b'[', b']') | (b'\'', b'\'')) {
        t[1..t.len() - 1].to_string()
    } else { t.to_string() }
}

fn split_csv_top(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut depth, mut q) = (Vec::new(), String::new(), 0usize, None::<char>);
    let mut chars = s.chars().peekable();
    while let Some(ch) = chars.next() {
        if let Some(qt) = q {
            cur.push(ch);
            if ch == qt { if chars.peek() == Some(&qt) { cur.push(chars.next().unwrap_or(qt)); } else { q = None; } }
        } else if matches!(ch, '\'' | '"') { q = Some(ch); cur.push(ch); }
        else if ch == '(' { depth += 1; cur.push(ch); }
        else if ch == ')' { depth = depth.saturating_sub(1); cur.push(ch); }
        else if ch == ',' && depth == 0 { out.push(std::mem::take(&mut cur).trim().to_string()); }
        else { cur.push(ch); }
    }
    if !cur.trim().is_empty() { out.push(cur.trim().to_string()); }
    out
}

fn parse_sql_literal(raw: &str) -> Value {
    let t = raw.trim();
    if t.eq_ignore_ascii_case("null") { return Value::Null; }
    if t.eq_ignore_ascii_case("true") { return Value::Bool(true); }
    if t.eq_ignore_ascii_case("false") { return Value::Bool(false); }
    if t.len() >= 2 && t.starts_with('\'') && t.ends_with('\'') { return Value::String(t[1..t.len() - 1].replace("''", "'")); }
    if let Ok(i) = t.parse::<i64>() { return Value::from(i); }
    if let Ok(f) = t.parse::<f64>() { if let Some(n) = serde_json::Number::from_f64(f) { return Value::Number(n); } }
    Value::String(unquote_ident(t))
}

fn find_kw_outside_quotes(s: &str, kw: &str) -> Option<usize> {
    let (b, kb, mut depth, mut q) = (s.as_bytes(), kw.as_bytes(), 0usize, None::<u8>);
    for i in 0..b.len() {
        if let Some(qt) = q { if b[i] == qt { q = None; } continue; }
        match b[i] {
            b'\'' | b'"' => q = Some(b[i]),
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            _ if depth == 0 && i + kb.len() <= b.len() && b[i..i + kb.len()].eq_ignore_ascii_case(kb) => {
                let l_ok = i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_');
                let r_ok = i + kb.len() == b.len() || !(b[i + kb.len()].is_ascii_alphanumeric() || b[i + kb.len()] == b'_');
                if l_ok && r_ok { return Some(i); }
            }
            _ => {}
        }
    }
    None
}

fn find_matching_paren(s: &str, open: usize) -> Option<usize> {
    let (mut depth, mut q) = (0usize, None::<char>);
    for (off, ch) in s[open..].char_indices() {
        if let Some(qt) = q { if ch == qt { q = None; } continue; }
        if matches!(ch, '\'' | '"') { q = Some(ch); continue; }
        if ch == '(' { depth += 1; } else if ch == ')' { depth -= 1; if depth == 0 { return Some(open + off); } }
    }
    None
}

fn seed_from_btree(db_path: &str, ov: &mut SqliteOverlay) {
    if db_path == ":memory:" || !Path::new(db_path).exists() { return; }
    let Ok(bytes) = std::fs::read(db_path) else { return; };
    let Ok(master) = query_sqlite_pure_rust(&bytes, "SELECT name FROM sqlite_master WHERE type = 'table'") else { return; };
    for row in master.get("rows").and_then(Value::as_array).into_iter().flatten() {
        let Some(name) = row.get("name").and_then(Value::as_str) else { continue; };
        let key = name.to_ascii_lowercase();
        if ov.tables.contains_key(&key) || ov.dropped.contains(&key) { continue; }
        if let Ok(tbl) = query_sqlite_pure_rust(&bytes, &format!("SELECT * FROM \"{name}\"")) {
            let cols = tbl.get("columns").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
            let rows = tbl.get("rows").and_then(Value::as_array).cloned().unwrap_or_default();
            ov.tables.insert(key, OverlayTable { columns: cols, rows });
        }
    }
}

fn resolve_in_subqueries(sql: &str, tables: &HashMap<String, OverlayTable>) -> Result<String, ApiForgeError> {
    let mut cur = sql.to_string();
    for _ in 0..8 {
        let up = cur.to_ascii_uppercase();
        let Some(pos) = up.find(" IN (").or_else(|| up.find(" IN(")) else { break; };
        let open = cur[pos..].find('(').map(|o| pos + o).unwrap_or(pos);
        let Some(close) = find_matching_paren(&cur, open) else { break; };
        let inner = cur[open + 1..close].trim();
        if !inner.to_ascii_uppercase().starts_with("SELECT ") { break; }
        let (cols, rows) = eval_select_against_map(inner, tables)?;
        let first_col = cols.first().map(String::as_str).unwrap_or("");
        let lits: Vec<String> = rows.iter().filter_map(|r| {
            r.as_object().and_then(|m| m.get(first_col).or_else(|| m.values().next())).map(format_sql_literal)
        }).collect();
        let repl = if lits.is_empty() { "NULL".to_string() } else { lits.join(", ") };
        cur = format!("{}({repl}){}", &cur[..open], &cur[close + 1..]);
    }
    Ok(cur)
}

fn eval_select_against_map(sql: &str, tables: &HashMap<String, OverlayTable>) -> Result<(Vec<String>, Vec<Value>), ApiForgeError> {
    let rewritten = resolve_in_subqueries(sql, tables)?;
    let from_pos = find_kw_outside_quotes(&rewritten, "FROM").ok_or_else(|| ApiForgeError::InvalidInput("SELECT query missing FROM clause".into()))?;
    let rest = rewritten[from_pos + 4..].trim_start();
    let end = rest.find(|c: char| c.is_ascii_whitespace() || matches!(c, ';' | ',' | '(' | ')')).unwrap_or(rest.len());
    let tbl_name = unquote_ident(&rest[..end]);
    let primary = tables.get(&tbl_name.to_ascii_lowercase()).ok_or_else(|| ApiForgeError::Stream(format!("SQLite table not found: {tbl_name}")))?;
    let mut others = HashMap::new();
    for (k, v) in tables {
        if k != &tbl_name.to_ascii_lowercase() { others.insert(k.clone(), (v.columns.clone(), v.rows.clone())); }
    }
    eval_sqlite_sql_with_tables(&rewritten, &tbl_name, &primary.columns, primary.rows.clone(), &others, MAX_ROWS)
}

fn eval_cte_query(sql: &str, base: &HashMap<String, OverlayTable>) -> Result<(Vec<String>, Vec<Value>), ApiForgeError> {
    let mut working = base.clone();
    let mut rest = sql.trim();
    if let Some(after_with) = rest.get(4..).filter(|_| rest[..4].eq_ignore_ascii_case("WITH")) {
        rest = after_with.trim_start();
        loop {
            let as_pos = find_kw_outside_quotes(rest, "AS").ok_or_else(|| ApiForgeError::InvalidInput("CTE missing AS keyword".into()))?;
            let cte_name = unquote_ident(rest[..as_pos].trim()).to_ascii_lowercase();
            let after_as = rest[as_pos + 2..].trim_start();
            if !after_as.starts_with('(') { return Err(ApiForgeError::InvalidInput("CTE AS must be followed by '('".into())); }
            let close = find_matching_paren(after_as, 0).ok_or_else(|| ApiForgeError::InvalidInput("unclosed CTE parentheses".into()))?;
            let (cols, rows) = eval_select_against_map(after_as[1..close].trim(), &working)?;
            working.insert(cte_name, OverlayTable { columns: cols, rows });
            rest = after_as[close + 1..].trim_start();
            if let Some(more) = rest.strip_prefix(',') { rest = more.trim_start(); } else { break; }
        }
    }
    eval_select_against_map(rest, &working)
}

fn match_row_where(tbl: &OverlayTable, where_clause: Option<&str>, row: &Value, all: &HashMap<String, OverlayTable>) -> Result<bool, ApiForgeError> {
    let Some(wc) = where_clause.map(str::trim).filter(|w| !w.is_empty()) else { return Ok(true); };
    let probe = resolve_in_subqueries(&format!("SELECT * FROM __t WHERE {wc}"), all)?;
    let (_, kept) = eval_sqlite_sql_with_tables(&probe, "__t", &tbl.columns, vec![row.clone()], &HashMap::new(), 1)?;
    Ok(!kept.is_empty())
}

fn make_resp(ok: bool, db_path: &str, started: Instant, result: Value, error: Option<String>) -> DbQueryResponse {
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
    DbQueryResponse {
        ok, engine: "sqlite".into(), duration_ms: started.elapsed().as_millis() as u64,
        banner: format!("SQLite ({db_path})"), result, raw_text, error,
    }
}

/// Pure-Rust SQLite mutation & CTE/subquery engine backed by `<db_path>.apiforge.overlay.json`.
pub fn execute_sqlite_overlay(db_path: &str, sql: &str) -> Result<DbQueryResponse, ApiForgeError> {
    let started = Instant::now();
    let trimmed = sql.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() { return Err(ApiForgeError::InvalidInput("SQL statement is required".into())); }
    let mut ov = load_overlay(db_path);
    seed_from_btree(db_path, &mut ov);
    let up = trimmed.to_ascii_uppercase();

    if up.starts_with("WITH ") || up.starts_with("SELECT ") {
        let (cols, rows) = eval_cte_query(trimmed, &ov.tables)?;
        return Ok(make_resp(true, db_path, started, json!({ "columns": cols, "rows": rows, "rowCount": rows.len(), "mode": "pure-overlay" }), None));
    }
    if up.starts_with("CREATE TABLE") {
        let open = trimmed.find('(').ok_or_else(|| ApiForgeError::InvalidInput("CREATE TABLE missing '('".into()))?;
        let close = trimmed.rfind(')').ok_or_else(|| ApiForgeError::InvalidInput("CREATE TABLE missing ')'".into()))?;
        let head = trimmed["CREATE TABLE".len()..open].trim();
        let raw_name = if head.len() >= 13 && head[..13].eq_ignore_ascii_case("IF NOT EXISTS") { head[13..].trim() } else { head };
        let name = unquote_ident(raw_name).to_ascii_lowercase();
        let cols: Vec<String> = split_csv_top(&trimmed[open + 1..close]).iter().filter_map(|part| {
            let first = part.split_whitespace().next()?;
            if matches!(first.to_ascii_uppercase().as_str(), "PRIMARY" | "UNIQUE" | "CHECK" | "FOREIGN" | "CONSTRAINT") { return None; }
            Some(unquote_ident(first))
        }).collect();
        ov.dropped.retain(|d| d != &name);
        ov.tables.entry(name.clone()).or_insert_with(|| OverlayTable { columns: cols.clone(), rows: Vec::new() });
        save_overlay(db_path, &ov)?;
        return Ok(make_resp(true, db_path, started, json!({ "affected": true, "changes": 0, "table": name, "columns": cols, "rows": [], "rowCount": 0, "mode": "pure-overlay" }), None));
    }
    if up.starts_with("DROP TABLE") {
        let tail = trimmed["DROP TABLE".len()..].trim();
        let raw_name = if tail.len() >= 9 && tail[..9].eq_ignore_ascii_case("IF EXISTS") { tail[9..].trim() } else { tail };
        let name = unquote_ident(raw_name).to_ascii_lowercase();
        ov.tables.remove(&name);
        if !ov.dropped.contains(&name) { ov.dropped.push(name.clone()); }
        save_overlay(db_path, &ov)?;
        return Ok(make_resp(true, db_path, started, json!({ "affected": true, "changes": 0, "table": name, "columns": [], "rows": [], "rowCount": 0, "mode": "pure-overlay" }), None));
    }
    if up.starts_with("INSERT INTO") {
        let vpos = find_kw_outside_quotes(trimmed, "VALUES").ok_or_else(|| ApiForgeError::InvalidInput("INSERT missing VALUES".into()))?;
        let head = trimmed["INSERT INTO".len()..vpos].trim();
        let (tbl_raw, explicit_cols) = if let Some(o) = head.find('(') {
            let c = head.rfind(')').ok_or_else(|| ApiForgeError::InvalidInput("unclosed column list".into()))?;
            (head[..o].trim(), Some(split_csv_top(&head[o + 1..c]).into_iter().map(|s| unquote_ident(&s)).collect::<Vec<_>>()))
        } else { (head, None) };
        let key = unquote_ident(tbl_raw).to_ascii_lowercase();
        let tbl = ov.tables.get_mut(&key).ok_or_else(|| ApiForgeError::Stream(format!("SQLite table not found: {key}")))?;
        let cols = explicit_cols.unwrap_or_else(|| tbl.columns.clone());
        let mut inserted = 0usize;
        for tup in split_csv_top(trimmed[vpos + 6..].trim()) {
            let inner = tup.trim().strip_prefix('(').and_then(|s| s.strip_suffix(')')).ok_or_else(|| ApiForgeError::InvalidInput("INSERT tuple must be wrapped in (...)".into()))?;
            let mut row = Map::new();
            for c in &tbl.columns { row.insert(c.clone(), Value::Null); }
            for (c, v) in cols.iter().zip(split_csv_top(inner).iter().map(|x| parse_sql_literal(x))) { row.insert(c.clone(), v); }
            tbl.rows.push(Value::Object(row));
            inserted += 1;
        }
        save_overlay(db_path, &ov)?;
        return Ok(make_resp(true, db_path, started, json!({ "affected": true, "changes": inserted, "columns": [], "rows": [], "rowCount": 0, "mode": "pure-overlay" }), None));
    }
    if up.starts_with("UPDATE ") {
        let spos = find_kw_outside_quotes(trimmed, "SET").ok_or_else(|| ApiForgeError::InvalidInput("UPDATE missing SET".into()))?;
        let wpos = find_kw_outside_quotes(trimmed, "WHERE");
        let key = unquote_ident(trimmed["UPDATE ".len()..spos].trim()).to_ascii_lowercase();
        let assigns: Vec<(String, Value)> = split_csv_top(trimmed[spos + 3..wpos.unwrap_or(trimmed.len())].trim())
            .into_iter().filter_map(|a| a.split_once('=').map(|(k, v)| (unquote_ident(k.trim()), parse_sql_literal(v)))).collect();
        let (snap, where_part) = (ov.tables.clone(), wpos.map(|w| trimmed[w + 5..].trim()));
        let tbl = ov.tables.get_mut(&key).ok_or_else(|| ApiForgeError::Stream(format!("SQLite table not found: {key}")))?;
        let (tbl_ro, mut updated) = (tbl.clone(), 0usize);
        for row in &mut tbl.rows {
            if !match_row_where(&tbl_ro, where_part, row, &snap)? { continue; }
            if let Some(m) = row.as_object_mut() { for (k, v) in &assigns { m.insert(k.clone(), v.clone()); } updated += 1; }
        }
        save_overlay(db_path, &ov)?;
        return Ok(make_resp(true, db_path, started, json!({ "affected": true, "changes": updated, "columns": [], "rows": [], "rowCount": 0, "mode": "pure-overlay" }), None));
    }
    if up.starts_with("DELETE FROM") {
        let wpos = find_kw_outside_quotes(trimmed, "WHERE");
        let key = unquote_ident(trimmed["DELETE FROM".len()..wpos.unwrap_or(trimmed.len())].trim()).to_ascii_lowercase();
        let (snap, where_part) = (ov.tables.clone(), wpos.map(|w| trimmed[w + 5..].trim()));
        let tbl = ov.tables.get_mut(&key).ok_or_else(|| ApiForgeError::Stream(format!("SQLite table not found: {key}")))?;
        let (tbl_ro, before) = (tbl.clone(), tbl.rows.len());
        let mut kept = Vec::with_capacity(before);
        for row in tbl.rows.drain(..) { if !match_row_where(&tbl_ro, where_part, &row, &snap)? { kept.push(row); } }
        let deleted = before.saturating_sub(kept.len());
        tbl.rows = kept;
        save_overlay(db_path, &ov)?;
        return Ok(make_resp(true, db_path, started, json!({ "affected": true, "changes": deleted, "columns": [], "rows": [], "rowCount": 0, "mode": "pure-overlay" }), None));
    }
    Err(ApiForgeError::InvalidInput(format!("unsupported SQLite overlay statement: {trimmed}")))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn try_native_sqlite3(db_path: &str, sql: &str, started: Instant) -> Option<Result<DbQueryResponse, ApiForgeError>> {
    use std::io::{ErrorKind, Write};
    use std::process::{Command, Stdio};
    use crate::net::db_sqlite::rows_json_to_table;

    if Path::new(&overlay_path(db_path)).exists() { return None; }
    let mut cmd = Command::new("sqlite3");
    cmd.args(["-json", db_path]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)] { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) if e.kind() == ErrorKind::NotFound => return None,
        Err(e) => return Some(Err(ApiForgeError::Stream(format!("failed to invoke sqlite3: {e}")))),
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(sql.as_bytes());
        if !sql.ends_with('\n') { let _ = stdin.write_all(b"\n"); }
    }
    let out = match child.wait_with_output() { Ok(o) => o, Err(e) => return Some(Err(ApiForgeError::Stream(e.to_string()))) };
    if out.status.success() {
        return Some(rows_json_to_table(&String::from_utf8_lossy(&out.stdout)).map(|v| make_resp(true, db_path, started, v, None)));
    }
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if err.contains("unknown option") || err.contains("unrecognized option") { return None; }
    Some(Ok(make_resp(false, db_path, started, json!({ "sqliteError": err }), Some(err))))
}

/// Executes SQLite DDL/DML/CTE queries via native `sqlite3` CLI when present or pure-Rust overlay fallback.
pub async fn execute_sqlite_mutation(req: SqliteMutationRequest) -> Result<DbQueryResponse, ApiForgeError> {
    let (db_path, sql) = (req.db_path.trim().to_string(), req.sql.trim().to_string());
    if db_path.is_empty() || db_path.contains('\0') { return Err(ApiForgeError::InvalidInput("valid SQLite db_path is required".into())); }
    if sql.is_empty() { return Err(ApiForgeError::InvalidInput("SQL statement is required".into())); }
    tokio::task::spawn_blocking(move || {
        #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
        if let Some(res) = try_native_sqlite3(&db_path, &sql, Instant::now()) { return res; }
        execute_sqlite_overlay(&db_path, &sql)
    })
    .await
    .map_err(|e| ApiForgeError::Stream(format!("SQLite mutation task failed: {e}")))?
}

#[cfg(test)]
#[path = "db_sqlite_write_tests.rs"]
mod tests;
