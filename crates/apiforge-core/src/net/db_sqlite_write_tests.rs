use super::*;
use serde_json::json;

#[test]
fn executes_crud_cte_and_in_subquery_via_overlay() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = dir.path().join("demo.db").to_string_lossy().into_owned();

    let r1 = execute_sqlite_overlay(&db, "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, role TEXT)").expect("create");
    assert!(r1.ok && r1.result["mode"] == json!("pure-overlay"));

    let r2 = execute_sqlite_overlay(
        &db,
        "INSERT INTO users (id, name, role) VALUES (1, 'Alice', 'admin'), (2, 'Bob', 'dev'), (3, 'O''Brien', 'admin')",
    ).expect("insert");
    assert!(r2.ok && r2.result["changes"] == json!(3));

    let r3 = execute_sqlite_overlay(&db, "UPDATE users SET role = 'lead' WHERE id = 2").expect("update");
    assert!(r3.ok && r3.result["changes"] == json!(1));

    let cte = execute_sqlite_overlay(
        &db,
        "WITH admins AS (SELECT id, name FROM users WHERE role = 'admin') SELECT name FROM admins ORDER BY id ASC",
    ).expect("cte");
    assert!(cte.ok && cte.result["rowCount"] == json!(2));
    assert_eq!(cte.result["rows"][0]["name"], json!("Alice"));
    assert_eq!(cte.result["rows"][1]["name"], json!("O'Brien"));

    execute_sqlite_overlay(&db, "CREATE TABLE audit (uid INTEGER, action TEXT)").expect("audit");
    execute_sqlite_overlay(&db, "INSERT INTO audit (uid, action) VALUES (1, 'login'), (2, 'deploy')").expect("audit ins");

    let sub = execute_sqlite_overlay(
        &db,
        "SELECT name FROM users WHERE id IN (SELECT uid FROM audit WHERE action = 'deploy')",
    ).expect("subquery");
    assert!(sub.ok && sub.result["rowCount"] == json!(1));
    assert_eq!(sub.result["rows"][0]["name"], json!("Bob"));

    let del = execute_sqlite_overlay(&db, "DELETE FROM users WHERE id = 3").expect("delete");
    assert!(del.ok && del.result["changes"] == json!(1));

    let drop_res = execute_sqlite_overlay(&db, "DROP TABLE IF EXISTS audit").expect("drop");
    assert!(drop_res.ok);
    assert!(execute_sqlite_overlay(&db, "SELECT * FROM audit").is_err());
}

#[test]
fn exports_csv_json_and_sql_insert_with_proper_escaping() {
    let rows = vec![
        json!({ "id": 1, "name": "Alice, \"Pro\"", "note": "line1\nline2", "active": true }),
        json!({ "id": 2, "name": "O'Reilly", "note": null, "active": false }),
    ];
    let cols = vec!["id".into(), "name".into(), "note".into(), "active".into()];

    let csv = export_db_result(DbExportRequest {
        format: "csv".into(), table_name: "users".into(), columns: cols.clone(), rows: rows.clone(),
    }).expect("csv");
    assert_eq!(csv.suggested_extension, "csv");
    assert_eq!(csv.row_count, 2);
    assert!(csv.content.contains("\"Alice, \"\"Pro\"\"\""));
    assert!(csv.content.contains("\"line1\nline2\""));

    let js = export_db_result(DbExportRequest {
        format: "json".into(), table_name: "users".into(), columns: vec![], rows: rows.clone(),
    }).expect("json");
    assert_eq!(js.suggested_extension, "json");
    let parsed: Value = serde_json::from_str(&js.content).expect("valid json");
    assert_eq!(parsed.as_array().map(Vec::len), Some(2));

    let sql = export_db_result(DbExportRequest {
        format: "sql_insert".into(), table_name: "app_users".into(), columns: cols, rows,
    }).expect("sql");
    assert_eq!(sql.suggested_extension, "sql");
    assert!(sql.content.contains("INSERT INTO \"app_users\" (\"id\", \"name\", \"note\", \"active\") VALUES (2, 'O''Reilly', NULL, FALSE);"));

    assert!(export_db_result(DbExportRequest {
        format: "xml".into(), table_name: String::new(), columns: vec![], rows: vec![],
    }).is_err());
}
