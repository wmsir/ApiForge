use super::*;
#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
use serde_json::json;

#[test]
fn splits_multi_statement_sql_preserving_quotes_comments_and_triggers() {
    let script = r#"
        -- leading comment; not a split
        CREATE TABLE items (id INTEGER PRIMARY KEY, note TEXT);
        INSERT INTO items VALUES (1, 'hello; world ''quoted''');
        /* block comment; ignore; */
        CREATE TRIGGER tr_items AFTER INSERT ON items BEGIN
            INSERT INTO log(msg) VALUES ('x;y');
        END;
        SELECT * FROM items;
    "#;
    let stmts = split_sql_statements(script);
    assert_eq!(stmts.len(), 4);
    assert!(stmts[0].starts_with("-- leading"));
    assert!(stmts[1].contains("'hello; world ''quoted'''"));
    assert!(stmts[2].contains("CREATE TRIGGER") && stmts[2].ends_with("END"));
    assert_eq!(stmts[3], "SELECT * FROM items");
}

#[tokio::test]
async fn rejects_empty_path_and_empty_sql() {
    assert!(execute_sqlite_native(SqliteNativeRequest {
        db_path: "  ".into(),
        sql: "SELECT 1".into(),
        limit: None,
        offset: None,
        read_only: false,
    })
    .await
    .is_err());

    assert!(execute_sqlite_native(SqliteNativeRequest {
        db_path: ":memory:".into(),
        sql: "   ".into(),
        limit: None,
        offset: None,
        read_only: false,
    })
    .await
    .is_err());
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
#[tokio::test]
async fn executes_full_sqlite_ddl_dml_cte_window_blob_and_pagination() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_file = dir.path().join("native_test.db");
    let db_path = db_file.to_string_lossy().to_string();

    let setup = execute_sqlite_native(SqliteNativeRequest {
        db_path: db_path.clone(),
        sql: r#"
            BEGIN;
            CREATE TABLE departments (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
            CREATE TABLE employees (
                id INTEGER PRIMARY KEY,
                dept_id INTEGER NOT NULL REFERENCES departments(id),
                name TEXT NOT NULL,
                salary REAL,
                tag BLOB,
                note TEXT
            );
            INSERT INTO departments VALUES (1, 'Eng'), (2, 'Ops');
            INSERT INTO employees VALUES
                (1, 1, 'Alice', 120.5, X'DEADBEEF', NULL),
                (2, 1, 'Bob', 110.0, X'0102', 'lead'),
                (3, 2, 'Cara', 130.0, NULL, 'oncall'),
                (4, 2, 'Dan', 95.25, X'FF', 'junior');
            COMMIT;
        "#
        .into(),
        limit: None,
        offset: None,
        read_only: false,
    })
    .await
    .expect("setup");
    assert!(setup.ok, "setup error: {:?}", setup.error);
    assert_eq!(setup.mode, "native");
    assert_eq!(setup.rows_affected, 6);

    let paged = execute_sqlite_native(SqliteNativeRequest {
        db_path: db_path.clone(),
        sql: r#"
            WITH ranked AS (
                SELECT e.id, e.name, e.salary, e.tag, e.note,
                       ROW_NUMBER() OVER (ORDER BY e.salary DESC) AS rn
                FROM employees e
            )
            SELECT id, name, salary, tag, note, rn FROM ranked ORDER BY rn ASC
        "#
        .into(),
        limit: Some(2),
        offset: Some(1),
        read_only: true,
    })
    .await
    .expect("paged query");
    assert!(paged.ok, "query error: {:?}", paged.error);
    assert_eq!(paged.total_count, Some(4));
    assert_eq!(paged.page_limit, 2);
    assert_eq!(paged.page_offset, 1);
    assert_eq!(paged.rows.len(), 2);
    assert_eq!(paged.rows[0]["name"], json!("Alice"));
    assert_eq!(paged.rows[0]["tag"], json!("0xdeadbeef"));
    assert_eq!(paged.rows[0]["note"], Value::Null);
    assert_eq!(paged.rows[0]["rn"], json!(2));
    assert_eq!(paged.rows[1]["name"], json!("Bob"));

    let ro_write = execute_sqlite_native(SqliteNativeRequest {
        db_path: db_path.clone(),
        sql: "INSERT INTO departments VALUES (99, 'Fail')".into(),
        limit: None,
        offset: None,
        read_only: true,
    })
    .await
    .expect("read only resp");
    assert!(!ro_write.ok);
    assert!(ro_write.error.is_some());

    let fk_err = execute_sqlite_native(SqliteNativeRequest {
        db_path,
        sql: "INSERT INTO employees VALUES (9, 999, 'Ghost', 50.0, NULL, NULL)".into(),
        limit: None,
        offset: None,
        read_only: false,
    })
    .await
    .expect("fk resp");
    assert!(!fk_err.ok);
    assert!(fk_err
        .error
        .as_deref()
        .unwrap_or("")
        .to_ascii_uppercase()
        .contains("FOREIGN KEY"));
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
#[tokio::test]
async fn supports_in_memory_pragma_and_multi_statement_select() {
    let resp = execute_sqlite_native(SqliteNativeRequest {
        db_path: ":memory:".into(),
        sql: "CREATE TABLE t(k TEXT, v INT); INSERT INTO t VALUES ('a', 7); PRAGMA table_info(t);"
            .into(),
        limit: Some(50),
        offset: Some(0),
        read_only: false,
    })
    .await
    .expect("pragma");
    assert!(resp.ok);
    assert_eq!(resp.rows.len(), 2);
    assert_eq!(resp.rows[0]["name"], json!("k"));
    assert_eq!(resp.rows[1]["name"], json!("v"));
    assert_eq!(resp.rows_affected, 1);
}
