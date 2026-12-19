use super::*;

fn rule(id: &str, kind: AssertionKind, target: &str, expected: &str) -> AssertionRule {
    AssertionRule {
        id: id.into(),
        kind,
        target: target.into(),
        expected: expected.into(),
        enabled: true,
    }
}

#[test]
fn evaluates_all_assertion_kinds_including_jsonpath_and_regex() {
    let headers = vec![
        KeyValueItem { key: "X-Request-Id".into(), value: "req-42".into(), enabled: true },
        KeyValueItem { key: "Content-Type".into(), value: "application/json; charset=utf-8".into(), enabled: true },
    ];
    let body = r#"{"status":"ok","data":{"items":[{"id":7,"name":"prism"},{"id":8,"name":"forge"}]}}"#;
    let rules = vec![
        rule("1", AssertionKind::StatusEquals, "", "200"),
        rule("2", AssertionKind::StatusIn, "", "200,201"),
        rule("3", AssertionKind::StatusIn, "", "2xx"),
        rule("4", AssertionKind::StatusIn, "", "4xx,500"),
        rule("5", AssertionKind::DurationLt, "", "500"),
        rule("6", AssertionKind::BodyContains, "", "prism"),
        rule("7", AssertionKind::BodyMatchesRegex, "", r#""id":\s*7"#),
        rule("8", AssertionKind::HeaderExists, "x-request-id", ""),
        rule("9", AssertionKind::HeaderEquals, "x-request-id", "req-42"),
        rule("10", AssertionKind::HeaderEquals, "x-request-id", "req-99"),
        rule("11", AssertionKind::JsonFieldEquals, "$.data.items[0].name", "prism"),
        rule("12", AssertionKind::JsonFieldEquals, "$..id", "7"),
        rule("13", AssertionKind::JsonFieldNotEquals, "$.status", "error"),
        rule("14", AssertionKind::JsonFieldNotEquals, "$.status", "ok"),
        rule("15", AssertionKind::JsonFieldExists, "$.data.items[1].name", ""),
        rule("16", AssertionKind::JsonFieldExists, "$.data.missing", ""),
        rule("17", AssertionKind::JsonArrayLength, "$.data.items", "2"),
        rule("18", AssertionKind::JsonArrayLength, "$.data.items", ">=1"),
        rule("19", AssertionKind::JsonArrayLength, "$.data.items", ">0"),
        rule("20", AssertionKind::JsonArrayLength, "$.data.items", "<=5"),
        rule("21", AssertionKind::JsonArrayLength, "$.data.items", "<2"),
    ];

    let results = evaluate_assertions(&rules, 200, 120, &headers, body);
    assert_eq!(results.len(), 21);
    assert!(results[0].passed);
    assert!(results[1].passed);
    assert!(results[2].passed);
    assert!(!results[3].passed);
    assert!(results[4].passed);
    assert!(results[5].passed);
    assert!(results[6].passed);
    assert!(results[7].passed);
    assert!(results[8].passed);
    assert!(!results[9].passed);
    assert!(results[10].passed);
    assert!(results[11].passed);
    assert!(results[12].passed);
    assert!(!results[13].passed);
    assert!(results[14].passed);
    assert!(!results[15].passed);
    assert!(results[16].passed);
    assert!(results[17].passed);
    assert!(results[18].passed);
    assert!(results[19].passed);
    assert!(!results[20].passed);
    assert_eq!(results[20].actual, "2");
}

#[test]
fn handles_invalid_regex_and_non_array_length_gracefully() {
    let rules = [
        rule("r1", AssertionKind::BodyMatchesRegex, "", "[unclosed"),
        rule("r2", AssertionKind::JsonArrayLength, "$.name", "1"),
        rule("r3", AssertionKind::JsonArrayLength, "", "3"),
    ];
    let res1 = evaluate_assertions(&rules[..2], 200, 10, &[], r#"{"name":"a"}"#);
    assert!(!res1[0].passed);
    assert!(res1[0].actual.contains("invalid regex"));
    assert!(!res1[1].passed);
    assert!(res1[1].actual.contains("not a JSON array"));

    let res2 = evaluate_assertions(&rules[2..], 200, 10, &[], "[1,2,3]");
    assert!(res2[0].passed);
    assert_eq!(res2[0].actual, "3");
}

#[test]
fn redacts_sensitive_header_values_in_assertion_actuals() {
    let headers = [KeyValueItem {
        key: "Set-Cookie".into(),
        value: "sid=secret-cookie-123".into(),
        enabled: true,
    }];
    let rules = [
        rule("h1", AssertionKind::HeaderExists, "set-cookie", ""),
        rule("h2", AssertionKind::HeaderEquals, "set-cookie", "sid=secret-cookie-123"),
        rule("h3", AssertionKind::HeaderEquals, "set-cookie", "other"),
    ];
    let res = evaluate_assertions(&rules, 200, 5, &headers, "");
    assert!(res[0].passed);
    assert_eq!(res[0].actual, "[REDACTED]");
    assert!(res[1].passed);
    assert_eq!(res[1].actual, "[REDACTED]");
    assert!(!res[2].passed);
    assert_eq!(res[2].actual, "[REDACTED]");
}

#[test]
fn assertions_need_json_covers_all_json_variants() {
    assert!(!assertions_need_json(&[rule("1", AssertionKind::StatusIn, "", "2xx")]));
    assert!(assertions_need_json(&[rule("2", AssertionKind::JsonFieldExists, "$.a", "")]));
    assert!(assertions_need_json(&[rule("3", AssertionKind::JsonFieldNotEquals, "$.a", "1")]));
    assert!(assertions_need_json(&[rule("4", AssertionKind::JsonArrayLength, "$.a", ">=1")]));
}
