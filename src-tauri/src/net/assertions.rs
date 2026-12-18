use serde_json::Value;

use crate::models::{AssertionKind, AssertionResult, AssertionRule, KeyValueItem};

pub fn evaluate_assertions(
    rules: &[AssertionRule],
    status: u16,
    duration_ms: u64,
    headers: &[KeyValueItem],
    body: &str,
) -> Vec<AssertionResult> {
    let needs_json = rules
        .iter()
        .any(|r| r.enabled && r.kind == AssertionKind::JsonFieldEquals);
    let parsed_json: Option<Value> = if needs_json {
        serde_json::from_str(body).ok()
    } else {
        None
    };
    evaluate_assertions_with_json(rules, status, duration_ms, headers, body, parsed_json.as_ref())
}

pub fn evaluate_assertions_with_json(
    rules: &[AssertionRule],
    status: u16,
    duration_ms: u64,
    headers: &[KeyValueItem],
    body: &str,
    parsed_json: Option<&Value>,
) -> Vec<AssertionResult> {
    rules
        .iter()
        .filter(|r| r.enabled)
        .map(|rule| evaluate_single(rule, status, duration_ms, headers, body, parsed_json))
        .collect()
}

fn evaluate_single(
    rule: &AssertionRule,
    status: u16,
    duration_ms: u64,
    headers: &[KeyValueItem],
    body: &str,
    parsed_json: Option<&Value>,
) -> AssertionResult {
    let (passed, actual) = match rule.kind {
        AssertionKind::StatusEquals => {
            let actual = status.to_string();
            (actual == rule.expected.trim(), actual)
        }
        AssertionKind::DurationLt => {
            let threshold = rule.expected.trim().parse::<u64>().unwrap_or(0);
            (duration_ms < threshold, format!("{duration_ms}ms"))
        }
        AssertionKind::BodyContains => {
            let ok = body.contains(&rule.expected);
            let preview = if ok {
                format!("contains '{}'", rule.expected)
            } else {
                "not found".to_string()
            };
            (ok, preview)
        }
        AssertionKind::HeaderExists => {
            let needle = if !rule.target.trim().is_empty() {
                rule.target.trim()
            } else {
                rule.expected.trim()
            };
            let found = headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case(needle));
            match found {
                Some(h) => (true, h.value.clone()),
                None => (false, "missing".to_string()),
            }
        }
        AssertionKind::JsonFieldEquals => match parsed_json {
            None => (false, "response is not valid JSON".to_string()),
            Some(root) => match resolve_json_path(root, &rule.target) {
                Some(val) => {
                    let actual = json_value_to_string(val);
                    (actual == rule.expected.trim(), actual)
                }
                None => (false, "field not found".to_string()),
            },
        },
    };

    AssertionResult {
        rule_id: rule.id.clone(),
        kind: rule.kind.clone(),
        target: rule.target.clone(),
        expected: rule.expected.clone(),
        actual,
        passed,
    }
}

fn resolve_json_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let cleaned = path.trim().trim_start_matches("$.").trim_start_matches('.');
    if cleaned.is_empty() {
        return Some(root);
    }
    let mut current = root;
    for segment in cleaned.split('.') {
        current = match current {
            Value::Object(obj) => obj.get(segment)?,
            Value::Array(arr) => arr.get(segment.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(current)
}

fn json_value_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_all_assertion_kinds() {
        let headers = vec![KeyValueItem {
            key: "X-Request-Id".into(),
            value: "req-42".into(),
            enabled: true,
        }];
        let body = r#"{"status":"ok","items":[{"id":7,"name":"prism"}]}"#;
        let rules = vec![
            AssertionRule { id: "1".into(), kind: AssertionKind::StatusEquals, target: "".into(), expected: "200".into(), enabled: true },
            AssertionRule { id: "2".into(), kind: AssertionKind::DurationLt, target: "".into(), expected: "500".into(), enabled: true },
            AssertionRule { id: "3".into(), kind: AssertionKind::BodyContains, target: "".into(), expected: "prism".into(), enabled: true },
            AssertionRule { id: "4".into(), kind: AssertionKind::HeaderExists, target: "x-request-id".into(), expected: "".into(), enabled: true },
            AssertionRule { id: "5".into(), kind: AssertionKind::JsonFieldEquals, target: "items.0.name".into(), expected: "prism".into(), enabled: true },
            AssertionRule { id: "6".into(), kind: AssertionKind::JsonFieldEquals, target: "items.0.id".into(), expected: "99".into(), enabled: true },
        ];
        let results = evaluate_assertions(&rules, 200, 120, &headers, body);
        assert_eq!(results.len(), 6);
        assert!(results[0].passed);
        assert!(results[1].passed);
        assert!(results[2].passed);
        assert!(results[3].passed);
        assert!(results[4].passed);
        assert!(!results[5].passed);
        assert_eq!(results[5].actual, "7");
    }
}
