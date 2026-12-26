use std::fs::File;
use std::io::Read;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::error::ApiForgeError;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const MAX_ROWS: usize = 500;

fn resolve_sqlite_path(req: &DbQueryRequest) -> Result<String, ApiForgeError> {
    let (db, host) = (req.database.trim(), req.host.trim());
    let use_db = !db.is_empty()
        && (db == ":memory:" || db.contains('/') || db.contains('\\') || db.contains('.') || host.is_empty());
    let chosen = if use_db { db } else { host };
    if chosen.is_empty() {
        return Err(ApiForgeError::InvalidInput("SQLite database path is required".into()));
    }
    if chosen.contains('\0') {
        return Err(ApiForgeError::InvalidInput("SQLite path must not contain null bytes".into()));
    }
    Ok(chosen.to_string())
}

/// Parses the 100-byte SQLite3 database file header into structured JSON metadata.
pub fn parse_sqlite_header(bytes: &[u8]) -> Result<Value, ApiForgeError> {
    if bytes.len() < 100 {
        return Err(ApiForgeError::Stream("SQLite file is smaller than 100-byte header".into()));
    }
    if &bytes[..16] != SQLITE_MAGIC {
        return Err(ApiForgeError::Stream("invalid SQLite3 header magic".into()));
    }
    let be32 = |o: usize| u32::from_be_bytes([bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]]);
    let raw_page = u16::from_be_bytes([bytes[16], bytes[17]]);
    let page_size: u32 = if raw_page == 1 { 65_536 } else { u32::from(raw_page) };
    let encoding = match be32(56) {
        1 => "UTF-8",
        2 => "UTF-16le",
        3 => "UTF-16be",
        _ => "unknown",
    };
    let ver_num = be32(96);
    let sqlite_version = if ver_num > 0 {
        format!("{}.{}.{}", ver_num / 1_000_000, (ver_num / 1_000) % 1_000, ver_num % 1_000)
    } else {
        String::new()
    };
    Ok(json!({
        "format": "SQLite format 3", "pageSize": page_size,
        "writeVersion": bytes[18], "readVersion": bytes[19],
        "pageCount": be32(28), "schemaCookie": be32(40),
        "encoding": encoding, "userVersion": be32(60), "sqliteVersion": sqlite_version,
    }))
}

fn inspect_sqlite_file(path: &str) -> Result<Value, ApiForgeError> {
    let mut file = File::open(path)
        .map_err(|e| ApiForgeError::Stream(format!("failed to open SQLite file: {e}")))?;
    let file_size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut hdr = [0u8; 100];
    file.read_exact(&mut hdr)
        .map_err(|e| ApiForgeError::Stream(format!("failed to read SQLite header: {e}")))?;
    let mut meta = parse_sqlite_header(&hdr)?;
    if let Some(obj) = meta.as_object_mut() {
        obj.insert("fileSizeBytes".into(), Value::from(file_size));
    }
    Ok(meta)
}

/// Converts `sqlite3 -json` array output (or pre-shaped table JSON) into standard table result JSON.
pub fn rows_json_to_table(raw: &str) -> Result<Value, ApiForgeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(json!({ "affected": true, "message": "SQL executed", "columns": [], "rows": [], "rowCount": 0 }));
    }
    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|e| ApiForgeError::Stream(format!("failed to parse SQLite JSON output: {e}")))?;
    match parsed {
        Value::Array(items) => {
            let mut columns: Vec<String> = Vec::new();
            let mut rows: Vec<Value> = Vec::with_capacity(items.len().min(MAX_ROWS));
            for item in items.into_iter().take(MAX_ROWS) {
                if let Value::Object(ref map) = item {
                    for k in map.keys() {
                        if !columns.iter().any(|c| c == k) { columns.push(k.clone()); }
                    }
                    rows.push(item);
                } else {
                    if !columns.iter().any(|c| c == "value") { columns.push("value".into()); }
                    let mut m = Map::new(); m.insert("value".into(), item);
                    rows.push(Value::Object(m));
                }
            }
            let row_count = rows.len();
            Ok(json!({ "columns": columns, "rows": rows, "rowCount": row_count }))
        }
        Value::Object(map) => Ok(Value::Object(map)),
        other => Ok(json!({ "columns": ["value"], "rows": [{ "value": other }], "rowCount": 1 })),
    }
}

fn read_sqlite_with_wal(path: &str) -> std::io::Result<Vec<u8>> {
    let bytes = std::fs::read(path)?;
    if bytes.len() >= 18 {
        let wal_path = format!("{path}-wal");
        if let Ok(wal_bytes) = std::fs::read(&wal_path) {
            let raw_ps = u16::from_be_bytes([bytes[16], bytes[17]]);
            let ps = if raw_ps == 1 { 65_536 } else { usize::from(raw_ps) };
            return Ok(crate::net::db_sqlite_btree::db_sqlite_wal::apply_sqlite_wal_overlay(&bytes, &wal_bytes, ps));
        }
    }
    Ok(bytes)
}

fn sqlite_resp(ok: bool, banner: String, started: Instant, result: Value, error: Option<String>) -> DbQueryResponse {
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
    DbQueryResponse {
        ok, engine: "sqlite".into(), duration_ms: started.elapsed().as_millis() as u64,
        banner, result, raw_text, error,
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
mod desktop_cli {
    use std::io::{ErrorKind, Write};
    use std::path::Path;
    use std::process::{Command, Stdio};

    use serde_json::Value;

    use super::{inspect_sqlite_file, rows_json_to_table};
    use crate::error::ApiForgeError;

    pub const DEFAULT_SQL: &str =
        "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name";

    const PY_SQLITE_SCRIPT: &str = concat!(
        "import json,os,sqlite3,sys\n",
        "c=sqlite3.connect(os.environ['APIFORGE_SQLITE_DB']);cur=c.cursor();buf,last='',None\n",
        "for ln in sys.stdin.read().splitlines(True):\n",
        " buf+=ln\n",
        " if sqlite3.complete_statement(buf):\n",
        "  s=buf.strip()\n",
        "  if s:\n",
        "   try: cur.execute(s);last=cur\n",
        "   except sqlite3.ProgrammingError: c.executescript(s);last=None\n",
        "  buf=''\n",
        "if buf.strip(): cur.execute(buf.strip());last=cur\n",
        "if last and last.description:\n",
        " cols=[d[0] for d in last.description];rows=[dict(zip(cols,r)) for r in last.fetchmany(500)]\n",
        " c.commit();out={'columns':cols,'rows':rows,'rowCount':len(rows),'changes':c.total_changes}\n",
        "else:\n",
        " c.commit();out={'affected':True,'message':'SQL executed','columns':[],'rows':[],'rowCount':0,'changes':c.total_changes}\n",
        "c.close();print(json.dumps(out,default=str))\n",
    );

    pub enum CliOutcome { Executed(Value), SqlError(String), HeaderFallback(Value, String), Unavailable(String) }

    #[cfg(windows)]
    fn configure_cmd(cmd: &mut Command) {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    #[cfg(not(windows))]
    fn configure_cmd(_cmd: &mut Command) {}

    fn run_with_stdin(cmd: &mut Command, stdin_sql: &str) -> Result<std::process::Output, std::io::Error> {
        configure_cmd(cmd);
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(stdin_sql.as_bytes());
            if !stdin_sql.ends_with('\n') { let _ = stdin.write_all(b"\n"); }
        }
        child.wait_with_output()
    }

    pub fn execute_via_cli(path: &str, sql: &str) -> Result<CliOutcome, ApiForgeError> {
        let mut s3 = Command::new("sqlite3");
        s3.args(["-json", path]);
        match run_with_stdin(&mut s3, sql) {
            Ok(out) if out.status.success() => {
                return Ok(CliOutcome::Executed(rows_json_to_table(&String::from_utf8_lossy(&out.stdout))?));
            }
            Ok(out) => {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                if !err.contains("unknown option") && !err.contains("unrecognized option") {
                    return Ok(CliOutcome::SqlError(if err.is_empty() { "sqlite3 query failed".into() } else { err }));
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(ApiForgeError::Stream(format!("failed to invoke sqlite3: {e}"))),
        }

        for py_bin in ["python3", "python"] {
            let mut py = Command::new(py_bin);
            py.args(["-c", PY_SQLITE_SCRIPT]).env("APIFORGE_SQLITE_DB", path);
            match run_with_stdin(&mut py, sql) {
                Ok(out) if out.status.success() => {
                    return Ok(CliOutcome::Executed(rows_json_to_table(&String::from_utf8_lossy(&out.stdout))?));
                }
                Ok(out) => {
                    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    if py_bin == "python3" && (err.contains("Microsoft Store") || err.contains("was not found")) {
                        continue;
                    }
                    return Ok(CliOutcome::SqlError(if err.is_empty() { "Python sqlite3 execution failed".into() } else { err }));
                }
                Err(e) if e.kind() == ErrorKind::NotFound => continue,
                Err(e) => return Err(ApiForgeError::Stream(format!("failed to invoke {py_bin}: {e}"))),
            }
        }

        if path != ":memory:" && Path::new(path).exists() {
            if let Ok(bytes) = super::read_sqlite_with_wal(path) {
                if let Ok(val) = crate::net::db_sqlite_btree::query_sqlite_pure_rust(&bytes, sql) {
                    return Ok(CliOutcome::Executed(val));
                }
            }
            return Ok(CliOutcome::HeaderFallback(
                inspect_sqlite_file(path)?,
                "Install sqlite3 or Python to run write SQL; file header inspected".into(),
            ));
        }
        Ok(CliOutcome::Unavailable("Install sqlite3 or Python to execute SQLite queries".into()))
    }
}

/// Executes a SQLite query (desktop via `sqlite3` / Python fallback, mobile/OHOS via header inspection).
pub async fn execute_sqlite_query(
    req: &DbQueryRequest, timeout: Duration, started: Instant,
) -> Result<DbQueryResponse, ApiForgeError> {
    let path = resolve_sqlite_path(req)?;
    let banner = format!("SQLite ({path})");

    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let sql = if req.command.trim().is_empty() { desktop_cli::DEFAULT_SQL.to_string() } else { req.command.trim().to_string() };
        let path_owned = path.clone();
        let outcome = tokio::time::timeout(
            timeout,
            tokio::task::spawn_blocking(move || desktop_cli::execute_via_cli(&path_owned, &sql)),
        )
        .await
        .map_err(|_| ApiForgeError::Stream("SQLite query timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("SQLite worker failed: {e}")))??;

        match outcome {
            desktop_cli::CliOutcome::Executed(val) => Ok(sqlite_resp(true, banner, started, val, None)),
            desktop_cli::CliOutcome::SqlError(msg) | desktop_cli::CliOutcome::Unavailable(msg) => {
                Ok(sqlite_resp(false, banner, started, json!({ "sqliteError": msg }), Some(msg)))
            }
            desktop_cli::CliOutcome::HeaderFallback(hdr, msg) => Ok(sqlite_resp(false, banner, started, hdr, Some(msg))),
        }
    }

    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    {
        let path_owned = path.clone();
        let sql_owned = req.command.trim().to_string();
        let inspected = tokio::time::timeout(
            timeout,
            tokio::task::spawn_blocking(move || {
                if path_owned != ":memory:" && std::path::Path::new(&path_owned).exists() {
                    if let Ok(bytes) = read_sqlite_with_wal(&path_owned) {
                        if let Ok(val) = crate::net::db_sqlite_btree::query_sqlite_pure_rust(&bytes, &sql_owned) {
                            return Ok(Some(val));
                        }
                    }
                    inspect_sqlite_file(&path_owned).map(Some)
                } else {
                    Ok(None)
                }
            }),
        )
        .await
        .map_err(|_| ApiForgeError::Stream("SQLite file inspection timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("SQLite inspection task failed: {e}")))??;

        if let Some(hdr) = inspected {
            let msg = "SQL execution is desktop-only; SQLite3 file header inspected".to_string();
            Ok(sqlite_resp(false, banner, started, hdr, Some(msg)))
        } else {
            let msg = "SQLite file not found or inaccessible on this platform".to_string();
            Ok(sqlite_resp(false, banner, started, json!({ "sqliteError": msg }), Some(msg)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_header(page_size_raw: u16, encoding: u32) -> [u8; 100] {
        let mut h = [0u8; 100];
        h[..16].copy_from_slice(SQLITE_MAGIC);
        h[16..18].copy_from_slice(&page_size_raw.to_be_bytes());
        h[18] = 2; h[19] = 2;
        h[28..32].copy_from_slice(&42u32.to_be_bytes());
        h[40..44].copy_from_slice(&7u32.to_be_bytes());
        h[56..60].copy_from_slice(&encoding.to_be_bytes());
        h[96..100].copy_from_slice(&3_045_001u32.to_be_bytes());
        h
    }

    #[test]
    fn parses_sqlite_header_standard_and_64k_pages() {
        let parsed = parse_sqlite_header(&sample_header(4096, 1)).expect("header");
        assert_eq!((&parsed["pageSize"], &parsed["encoding"], &parsed["schemaCookie"]), (&json!(4096), &json!("UTF-8"), &json!(7)));
        assert_eq!(parsed["sqliteVersion"], json!("3.45.1"));
        let p2 = parse_sqlite_header(&sample_header(1, 2)).expect("64k");
        assert_eq!((&p2["pageSize"], &p2["encoding"]), (&json!(65_536), &json!("UTF-16le")));
        assert!(parse_sqlite_header(&[0u8; 64]).is_err() && parse_sqlite_header(&[0u8; 100]).is_err());
    }

    #[test]
    fn converts_json_rows_and_empty_dml_to_table() {
        let tbl = rows_json_to_table(r#"[{"id":1,"name":"alpha"},{"id":2,"name":"beta"}]"#).expect("tbl");
        assert_eq!((&tbl["rowCount"], &tbl["columns"]), (&json!(2), &json!(["id", "name"])));
        let dml = rows_json_to_table("   ").expect("dml");
        assert_eq!((&dml["affected"], &dml["rowCount"]), (&json!(true), &json!(0)));
    }
}
