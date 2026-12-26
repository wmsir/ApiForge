use std::collections::BTreeMap;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::net::db_client::{execute_db_query, DbQueryRequest};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnInfo {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub is_primary_key: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbTableSchema {
    pub schema: String,
    pub name: String,
    pub table_type: String,
    pub columns: Vec<DbColumnInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbIntrospectResult {
    pub ok: bool,
    pub engine: String,
    pub database: String,
    pub tables: Vec<DbTableSchema>,
    pub duration_ms: u64,
    pub summary: String,
    #[serde(default)]
    pub error: Option<String>,
}

fn unquote_ident(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2
        && matches!(
            (t.as_bytes()[0], t.as_bytes()[t.len() - 1]),
            (b'"', b'"') | (b'`', b'`') | (b'[', b']') | (b'\'', b'\'')
        )
    {
        t[1..t.len() - 1].to_string()
    } else {
        t.to_string()
    }
}

fn split_top_level_csv(inner: &str) -> Vec<String> {
    let (mut parts, mut cur, mut depth, mut quote) = (Vec::new(), String::new(), 0usize, None::<char>);
    for ch in inner.chars() {
        if let Some(q) = quote {
            cur.push(ch);
            if ch == q { quote = None; }
        } else if matches!(ch, '\'' | '"' | '`') {
            quote = Some(ch);
            cur.push(ch);
        } else if ch == '(' {
            depth += 1;
            cur.push(ch);
        } else if ch == ')' {
            depth = depth.saturating_sub(1);
            cur.push(ch);
        } else if ch == ',' && depth == 0 {
            parts.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
    }
    if !cur.trim().is_empty() { parts.push(cur); }
    parts
}

/// Parses column definitions from a SQLite `CREATE TABLE` DDL statement.
pub fn parse_sqlite_ddl_columns(ddl: &str) -> Vec<DbColumnInfo> {
    let (Some(open), Some(close)) = (ddl.find('('), ddl.rfind(')')) else { return Vec::new(); };
    if close <= open { return Vec::new(); }
    let mut cols: Vec<DbColumnInfo> = Vec::new();
    let mut table_pks: Vec<String> = Vec::new();
    for raw in split_top_level_csv(&ddl[open + 1..close]) {
        let def = raw.trim();
        let tokens: Vec<&str> = def.split_whitespace().collect();
        let Some(&first) = tokens.first() else { continue; };
        let first_up = first.to_ascii_uppercase();
        if matches!(first_up.as_str(), "PRIMARY" | "CONSTRAINT") {
            let up = def.to_ascii_uppercase();
            if let Some(pk_pos) = up.find("PRIMARY KEY") {
                if let (Some(lp), Some(rp)) = (def[pk_pos..].find('('), def[pk_pos..].find(')')) {
                    for k in def[pk_pos + lp + 1..pk_pos + rp].split(',') {
                        let c = unquote_ident(k.split_whitespace().next().unwrap_or(""));
                        if !c.is_empty() { table_pks.push(c.to_ascii_lowercase()); }
                    }
                }
            }
            continue;
        }
        if matches!(first_up.as_str(), "UNIQUE" | "CHECK" | "FOREIGN") { continue; }
        let name = unquote_ident(first);
        if name.is_empty() { continue; }
        let mut type_parts = Vec::new();
        for &tok in tokens.iter().skip(1) {
            let up = tok.to_ascii_uppercase();
            if matches!(
                up.as_str(),
                "PRIMARY" | "NOT" | "NULL" | "UNIQUE" | "DEFAULT" | "CHECK" | "REFERENCES" | "COLLATE" | "GENERATED" | "CONSTRAINT"
            ) {
                break;
            }
            type_parts.push(tok);
        }
        let up = def.to_ascii_uppercase();
        let is_pk = up.contains("PRIMARY KEY");
        let nullable = !is_pk && !up.contains("NOT NULL");
        let data_type = if type_parts.is_empty() { "TEXT".into() } else { type_parts.join(" ") };
        cols.push(DbColumnInfo { name, data_type, nullable, is_primary_key: is_pk });
    }
    if !table_pks.is_empty() {
        for c in &mut cols {
            if table_pks.iter().any(|k| k.eq_ignore_ascii_case(&c.name)) {
                c.is_primary_key = true;
                c.nullable = false;
            }
        }
    }
    cols
}

fn row_str(row: &Value, keys: &[&str]) -> String {
    let Some(map) = row.as_object() else { return String::new(); };
    for &k in keys {
        if let Some(v) = map.get(k).or_else(|| map.iter().find(|(rk, _)| rk.eq_ignore_ascii_case(k)).map(|(_, v)| v)) {
            if let Some(s) = v.as_str() { return s.to_string(); }
            if !v.is_null() { return v.to_string(); }
        }
    }
    String::new()
}

/// Groups standard `information_schema` / catalog rows into `Vec<DbTableSchema>`.
pub fn parse_tabular_introspect_rows(rows: &[Value], default_schema: &str) -> Vec<DbTableSchema> {
    let mut grouped: BTreeMap<(String, String), DbTableSchema> = BTreeMap::new();
    for row in rows {
        let name = row_str(row, &["table_name", "name"]);
        if name.is_empty() { continue; }
        let schema = {
            let s = row_str(row, &["table_schema", "database", "schema"]);
            if s.is_empty() { default_schema.to_string() } else { s }
        };
        let table_type = {
            let t = row_str(row, &["table_type", "type"]);
            if t.is_empty() { "TABLE".into() } else { t.to_ascii_uppercase() }
        };
        let entry = grouped.entry((schema.clone(), name.clone())).or_insert_with(|| DbTableSchema {
            schema, name, table_type, columns: Vec::new(),
        });
        let col_name = row_str(row, &["column_name", "col_name"]);
        if !col_name.is_empty() && !entry.columns.iter().any(|c| c.name.eq_ignore_ascii_case(&col_name)) {
            let data_type = {
                let d = row_str(row, &["data_type", "column_type", "type"]);
                if d.is_empty() { "TEXT".into() } else { d }
            };
            let null_raw = row_str(row, &["is_nullable", "nullable"]).to_ascii_uppercase();
            let nullable = !matches!(null_raw.as_str(), "NO" | "N" | "FALSE" | "0");
            let key_raw = row_str(row, &["column_key", "key"]).to_ascii_uppercase();
            let is_primary_key = matches!(key_raw.as_str(), "PRI" | "PK" | "PRIMARY" | "TRUE" | "1");
            entry.columns.push(DbColumnInfo { name: col_name, data_type, nullable, is_primary_key });
        }
    }
    grouped.into_values().collect()
}

/// Parses MongoDB `listCollections` result into `Vec<DbTableSchema>`.
pub fn parse_mongo_collections(result: &Value, database: &str) -> Vec<DbTableSchema> {
    let batch = result
        .get("cursor").and_then(|c| c.get("firstBatch")).and_then(Value::as_array)
        .or_else(|| result.get("rows").and_then(Value::as_array));
    let Some(items) = batch else { return Vec::new(); };
    items.iter().filter_map(|item| {
        let name = row_str(item, &["name"]);
        if name.is_empty() { return None; }
        let ttype = {
            let t = row_str(item, &["type"]);
            if t.is_empty() { "COLLECTION".into() } else { t.to_ascii_uppercase() }
        };
        Some(DbTableSchema {
            schema: if database.is_empty() { "default".into() } else { database.to_string() },
            name,
            table_type: ttype,
            columns: vec![DbColumnInfo {
                name: "_id".into(), data_type: "ObjectId".into(), nullable: false, is_primary_key: true,
            }],
        })
    }).collect()
}

fn build_introspect_command(engine: &str, database: &str) -> Result<String, ApiForgeError> {
    let esc_db = database.trim().replace('\'', "''");
    match engine {
        "mysql" => Ok(format!(
            "SELECT t.TABLE_SCHEMA AS table_schema, t.TABLE_NAME AS table_name, t.TABLE_TYPE AS table_type, \
             c.COLUMN_NAME AS column_name, c.DATA_TYPE AS data_type, c.IS_NULLABLE AS is_nullable, c.COLUMN_KEY AS column_key \
             FROM information_schema.TABLES t LEFT JOIN information_schema.COLUMNS c \
             ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME \
             WHERE t.TABLE_SCHEMA = COALESCE(NULLIF('{esc_db}', ''), DATABASE()) \
             ORDER BY t.TABLE_NAME, c.ORDINAL_POSITION LIMIT 500"
        )),
        "postgres" | "postgresql" => Ok(
            "SELECT t.table_schema, t.table_name, t.table_type, c.column_name, c.data_type, c.is_nullable, \
             CASE WHEN k.column_name IS NOT NULL THEN 'PRI' ELSE '' END AS column_key \
             FROM information_schema.tables t LEFT JOIN information_schema.columns c \
             ON t.table_schema = c.table_schema AND t.table_name = c.table_name \
             LEFT JOIN information_schema.key_column_usage k \
             ON k.table_schema = c.table_schema AND k.table_name = c.table_name AND k.column_name = c.column_name \
             WHERE t.table_schema NOT IN ('pg_catalog', 'information_schema') \
             ORDER BY t.table_schema, t.table_name, c.ordinal_position LIMIT 500".into()
        ),
        "mssql" | "sqlserver" | "tds" => Ok(
            "SELECT TOP 500 t.TABLE_SCHEMA AS table_schema, t.TABLE_NAME AS table_name, t.TABLE_TYPE AS table_type, \
             c.COLUMN_NAME AS column_name, c.DATA_TYPE AS data_type, c.IS_NULLABLE AS is_nullable, '' AS column_key \
             FROM INFORMATION_SCHEMA.TABLES t LEFT JOIN INFORMATION_SCHEMA.COLUMNS c \
             ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME \
             ORDER BY t.TABLE_SCHEMA, t.TABLE_NAME, c.ORDINAL_POSITION".into()
        ),
        "clickhouse" | "ch" => Ok(
            "SELECT database AS table_schema, table AS table_name, 'TABLE' AS table_type, name AS column_name, \
             type AS data_type, if(position(type, 'Nullable') > 0, 'YES', 'NO') AS is_nullable, \
             if(is_in_primary_key = 1, 'PRI', '') AS column_key \
             FROM system.columns WHERE database = currentDatabase() ORDER BY table, position LIMIT 500".into()
        ),
        "oracle" | "ora" => Ok(
            "SELECT USER AS table_schema, table_name, 'TABLE' AS table_type, column_name, data_type, \
             nullable AS is_nullable, '' AS column_key FROM user_tab_columns WHERE ROWNUM <= 500 \
             ORDER BY table_name, column_id".into()
        ),
        "sqlite" | "sqlite3" => Ok(
            "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') \
             AND name NOT LIKE 'sqlite_%' ORDER BY name".into()
        ),
        "mongodb" | "mongo" => Ok(r#"{"listCollections": 1}"#.into()),
        _ => Err(ApiForgeError::InvalidInput(format!("schema introspection is not supported for engine: {engine}"))),
    }
}

/// Introspects tables/collections and column metadata across SQL and MongoDB engines.
pub async fn introspect_database_schema(req: &DbQueryRequest) -> Result<DbIntrospectResult, ApiForgeError> {
    let started = Instant::now();
    let engine = req.engine.trim().to_ascii_lowercase();
    let cmd = build_introspect_command(&engine, &req.database)?;
    let mut query_req = req.clone();
    query_req.command = cmd;
    let resp = execute_db_query(query_req).await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    if !resp.ok {
        let err = resp.error.unwrap_or_else(|| "database introspection query failed".into());
        return Ok(DbIntrospectResult {
            ok: false, engine, database: req.database.clone(), tables: Vec::new(),
            duration_ms, summary: format!("Introspection failed: {err}"), error: Some(err),
        });
    }
    let tables = if matches!(engine.as_str(), "mongodb" | "mongo") {
        parse_mongo_collections(&resp.result, &req.database)
    } else if matches!(engine.as_str(), "sqlite" | "sqlite3") {
        let rows = resp.result.get("rows").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
        rows.iter().filter_map(|r| {
            let name = row_str(r, &["name"]);
            if name.is_empty() { return None; }
            let table_type = { let t = row_str(r, &["type"]); if t.is_empty() { "TABLE".into() } else { t.to_ascii_uppercase() } };
            let columns = parse_sqlite_ddl_columns(&row_str(r, &["sql"]));
            Some(DbTableSchema { schema: "main".into(), name, table_type, columns })
        }).collect()
    } else {
        let rows = resp.result.get("rows").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
        parse_tabular_introspect_rows(rows, if req.database.is_empty() { "default" } else { &req.database })
    };
    let col_total: usize = tables.iter().map(|t| t.columns.len()).sum();
    let summary = format!("Discovered {} table(s) and {} column(s)", tables.len(), col_total);
    Ok(DbIntrospectResult {
        ok: true, engine, database: req.database.clone(), tables, duration_ms, summary, error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_sqlite_ddl_tabular_rows_and_mongo_collections() {
        let ddl = r#"CREATE TABLE "orders" (id INTEGER PRIMARY KEY, user_id INT NOT NULL, total DECIMAL(10,2), note TEXT, CONSTRAINT fk_u FOREIGN KEY (user_id) REFERENCES users(id))"#;
        let cols = parse_sqlite_ddl_columns(ddl);
        assert_eq!(cols.len(), 4);
        assert_eq!((cols[0].name.as_str(), cols[0].is_primary_key, cols[0].nullable), ("id", true, false));
        assert_eq!((cols[1].name.as_str(), cols[1].nullable, cols[2].data_type.as_str()), ("user_id", false, "DECIMAL(10,2)"));

        let rows = vec![
            json!({"table_schema": "public", "table_name": "users", "table_type": "BASE TABLE", "column_name": "id", "data_type": "bigint", "is_nullable": "NO", "column_key": "PRI"}),
            json!({"table_schema": "public", "table_name": "users", "table_type": "BASE TABLE", "column_name": "email", "data_type": "varchar", "is_nullable": "YES", "column_key": ""}),
        ];
        let tbls = parse_tabular_introspect_rows(&rows, "public");
        assert_eq!((tbls.len(), tbls[0].columns.len(), tbls[0].columns[0].is_primary_key), (1, 2, true));

        let mc = parse_mongo_collections(&json!({"cursor": {"firstBatch": [{"name": "events", "type": "collection"}]}}), "analytics");
        assert_eq!((mc.len(), mc[0].name.as_str(), mc[0].columns[0].name.as_str()), (1, "events", "_id"));
    }
}
