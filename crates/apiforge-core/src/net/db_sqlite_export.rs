use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiForgeError;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbExportRequest {
    pub format: String,
    #[serde(default)]
    pub table_name: String,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub rows: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbExportResponse {
    pub format: String,
    pub mime_type: String,
    pub suggested_extension: String,
    pub row_count: usize,
    pub content: String,
}

pub(super) fn format_sql_literal(v: &Value) -> String {
    match v {
        Value::Null => "NULL".into(),
        Value::Bool(b) => if *b { "TRUE".into() } else { "FALSE".into() },
        Value::Number(n) => n.to_string(),
        Value::String(s) => format!("'{}'", s.replace('\'', "''")),
        other => format!("'{}'", other.to_string().replace('\'', "''")),
    }
}

fn csv_escape_cell(v: &Value) -> String {
    let raw = match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    if raw.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", raw.replace('"', "\"\""))
    } else {
        raw
    }
}

/// Exports database query rows into RFC 4180 CSV, pretty JSON, or escaped SQL `INSERT INTO` statements.
pub fn export_db_result(req: DbExportRequest) -> Result<DbExportResponse, ApiForgeError> {
    let fmt = req.format.trim().to_ascii_lowercase();
    let mut cols = req.columns.clone();
    if cols.is_empty() {
        for r in &req.rows {
            if let Some(m) = r.as_object() {
                for k in m.keys() {
                    if !cols.contains(k) { cols.push(k.clone()); }
                }
            }
        }
    }
    let row_count = req.rows.len();
    match fmt.as_str() {
        "csv" => {
            let mut lines = Vec::with_capacity(row_count + 1);
            lines.push(cols.iter().map(|c| csv_escape_cell(&Value::String(c.clone()))).collect::<Vec<_>>().join(","));
            for r in &req.rows {
                let cells: Vec<String> = cols.iter().map(|c| {
                    let v = r.as_object().and_then(|m| m.get(c)).unwrap_or(&Value::Null);
                    csv_escape_cell(v)
                }).collect();
                lines.push(cells.join(","));
            }
            Ok(DbExportResponse {
                format: "csv".into(), mime_type: "text/csv; charset=utf-8".into(),
                suggested_extension: "csv".into(), row_count, content: lines.join("\r\n"),
            })
        }
        "json" => Ok(DbExportResponse {
            format: "json".into(), mime_type: "application/json; charset=utf-8".into(),
            suggested_extension: "json".into(), row_count, content: serde_json::to_string_pretty(&req.rows)?,
        }),
        "sql_insert" | "sql" => {
            let tbl = if req.table_name.trim().is_empty() { "exported_table" } else { req.table_name.trim() };
            let q_tbl = format!("\"{}\"", tbl.replace('"', "\"\""));
            let q_cols: Vec<String> = cols.iter().map(|c| format!("\"{}\"", c.replace('"', "\"\""))).collect();
            let mut stmts = Vec::with_capacity(row_count);
            for r in &req.rows {
                let vals: Vec<String> = cols.iter().map(|c| {
                    let v = r.as_object().and_then(|m| m.get(c)).unwrap_or(&Value::Null);
                    format_sql_literal(v)
                }).collect();
                stmts.push(format!("INSERT INTO {q_tbl} ({}) VALUES ({});", q_cols.join(", "), vals.join(", ")));
            }
            Ok(DbExportResponse {
                format: "sql_insert".into(), mime_type: "application/sql; charset=utf-8".into(),
                suggested_extension: "sql".into(), row_count, content: stmts.join("\n"),
            })
        }
        other => Err(ApiForgeError::InvalidInput(format!(
            "unsupported export format: {other} (expected csv|json|sql_insert)"
        ))),
    }
}
