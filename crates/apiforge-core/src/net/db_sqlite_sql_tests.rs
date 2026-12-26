use serde_json::{json, Value};

use super::eval_sqlite_sql;

fn sample_rows() -> (Vec<String>, Vec<Value>) {
    let cols = vec!["id".into(), "name".into(), "score".into(), "tag".into()];
    let rows = vec![
        json!({"id": 1, "name": "Alice", "score": 90, "tag": "vip"}),
        json!({"id": 2, "name": "Bob", "score": 70, "tag": null}),
        json!({"id": 3, "name": "Alicia", "score": 80, "tag": "std"}),
        json!({"id": 4, "name": "Carl", "score": 100, "tag": "vip"}),
    ];
    (cols, rows)
}

#[test]
fn evaluates_where_like_in_null_order_limit_and_projection() {
    let (cols, rows) = sample_rows();
    let (c, r) = eval_sqlite_sql(
        "SELECT name AS student, score FROM users WHERE (name LIKE 'ali%' OR id IN (4, 99)) AND tag IS NOT NULL ORDER BY score DESC LIMIT 2 OFFSET 1",
        &cols, rows.clone(), 500,
    ).expect("sql");
    assert_eq!(c, vec!["student", "score"]);
    assert_eq!(r, vec![json!({"student": "Alice", "score": 90}), json!({"student": "Alicia", "score": 80})]);

    let (_, nul) = eval_sqlite_sql("SELECT name FROM users WHERE tag IS NULL AND score <> 90 AND score <= 70", &cols, rows, 500).expect("null");
    assert_eq!(nul, vec![json!({"name": "Bob"})]);
}

#[test]
fn evaluates_count_sum_min_max_avg_aggregates() {
    let (cols, rows) = sample_rows();
    let (c, r) = eval_sqlite_sql(
        "SELECT COUNT(*) AS total, COUNT(tag) AS tagged, SUM(score) AS s, MIN(score) AS mn, MAX(score) AS mx, AVG(score) AS av FROM users",
        &cols, rows, 500,
    ).expect("agg");
    assert_eq!(c, vec!["total", "tagged", "s", "mn", "mx", "av"]);
    assert_eq!(r, vec![json!({"total": 4, "tagged": 3, "s": 340, "mn": 70, "mx": 100, "av": 85.0})]);
}
