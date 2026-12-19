use super::*;

#[test]
fn extracts_jsonpath_header_and_regex_values() {
    let headers = vec![
        KeyValueItem { key: "X-Auth-Token".into(), value: "hdr-secret-99".into(), enabled: true },
        KeyValueItem { key: "Content-Type".into(), value: "application/json".into(), enabled: true },
    ];
    let body = r#"{"data":{"token":"tok_abc123","items":[{"id":10,"meta":{"tag":"v1"}},{"id":20,"meta":{"tag":"v2"}}]},"meta.info":"dotted"}"#;
    let rules = vec![
        ResponseExtractor {
            id: "e1".into(), enabled: true, name: "Token".into(),
            source: ExtractorSource::JsonPath, expression: "$.data.token".into(),
            target_var: "auth_token".into(), secret: true,
        },
        ResponseExtractor {
            id: "e2".into(), enabled: true, name: "All IDs".into(),
            source: ExtractorSource::JsonPath, expression: "$.data.items[*].id".into(),
            target_var: "item_ids".into(), secret: false,
        },
        ResponseExtractor {
            id: "e3".into(), enabled: true, name: "Deep Tag".into(),
            source: ExtractorSource::JsonPath, expression: "$..tag".into(),
            target_var: "tags".into(), secret: false,
        },
        ResponseExtractor {
            id: "e4".into(), enabled: true, name: "Quoted Key".into(),
            source: ExtractorSource::JsonPath, expression: "$['meta.info']".into(),
            target_var: "meta_info".into(), secret: false,
        },
        ResponseExtractor {
            id: "e5".into(), enabled: true, name: "Header".into(),
            source: ExtractorSource::Header, expression: "x-auth-token".into(),
            target_var: "hdr_tok".into(), secret: true,
        },
        ResponseExtractor {
            id: "e6".into(), enabled: true, name: "Regex".into(),
            source: ExtractorSource::Regex, expression: r#""token":"([^"]+)""#.into(),
            target_var: "re_tok".into(), secret: true,
        },
        ResponseExtractor {
            id: "e7".into(), enabled: true, name: "Bad Regex".into(),
            source: ExtractorSource::Regex, expression: "[unclosed".into(),
            target_var: "broken".into(), secret: false,
        },
    ];

    let results = evaluate_extractors(&rules, &headers, body);
    assert_eq!(results.len(), 7);
    assert_eq!(results[0].value.as_deref(), Some("tok_abc123"));
    assert!(results[0].secret);
    assert_eq!(results[1].value.as_deref(), Some("[10,20]"));
    assert_eq!(results[2].value.as_deref(), Some(r#"["v1","v2"]"#));
    assert_eq!(results[3].value.as_deref(), Some("dotted"));
    assert_eq!(results[4].value.as_deref(), Some("hdr-secret-99"));
    assert_eq!(results[5].value.as_deref(), Some("tok_abc123"));
    assert!(!results[6].matched);
    assert!(results[6].error.is_some());
}

#[test]
fn rejects_pathological_regex_exceeding_size_limit() {
    let rules = vec![ResponseExtractor {
        id: "re-dos".into(),
        enabled: true,
        name: "Huge Repetition".into(),
        source: ExtractorSource::Regex,
        expression: "(a{1000}){1000}".into(),
        target_var: "boom".into(),
        secret: false,
    }];
    let results = evaluate_extractors(&rules, &[], "aaaaaaa");
    assert_eq!(results.len(), 1);
    assert!(!results[0].matched);
    let err = results[0].error.as_deref().unwrap_or("");
    assert!(
        err.contains("invalid regex") && err.to_lowercase().contains("limit"),
        "expected regex size limit rejection, got: {err}"
    );
}

#[test]
fn caps_recursive_jsonpath_exponential_fanout() {
    let mut node = serde_json::json!({"a": 1});
    for _ in 0..12 {
        node = serde_json::json!({"a": [node.clone(), node]});
    }
    let res = query_json_path(&node, "$..a..a..a");
    assert!(res.is_err(), "expected JSONPath safety limit error");
}
