use regex::RegexBuilder;
use serde_json::Value;

use crate::models::{AssertionKind, AssertionResult, AssertionRule, KeyValueItem};
use crate::net::extractors::query_json_path;
use crate::net::redact::redact_header_value;

const REGEX_SIZE_LIMIT: usize = 1 << 20;
const REGEX_DFA_SIZE_LIMIT: usize = 1 << 20;

pub fn assertions_need_json(rules: &[AssertionRule]) -> bool {
    rules.iter().any(|r| {
        r.enabled
            && matches!(
                r.kind,
                AssertionKind::JsonFieldEquals
                    | AssertionKind::JsonFieldNotEquals
                    | AssertionKind::JsonFieldExists
                    | AssertionKind::JsonArrayLength
            )
    })
}

pub fn evaluate_assertions(
    rules: &[AssertionRule],
    status: u16,
    duration_ms: u64,
    headers: &[KeyValueItem],
    body: &str,
) -> Vec<AssertionResult> {
    let parsed_json: Option<Value> = if assertions_need_json(rules) {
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
        AssertionKind::StatusIn => (matches_status_in(status, &rule.expected), status.to_string()),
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
        AssertionKind::BodyMatchesRegex => evaluate_regex(&rule.expected, body),
        AssertionKind::HeaderExists => {
            let needle = if !rule.target.trim().is_empty() {
                rule.target.trim()
            } else {
                rule.expected.trim()
            };
            match headers.iter().find(|h| h.key.eq_ignore_ascii_case(needle)) {
                Some(h) => (true, redact_header_value(&h.key, &h.value)),
                None => (false, "missing".to_string()),
            }
        }
        AssertionKind::HeaderEquals => {
            let needle = rule.target.trim();
            let matching: Vec<&KeyValueItem> = headers
                .iter()
                .filter(|h| h.key.eq_ignore_ascii_case(needle))
                .collect();
            if matching.is_empty() {
                (false, "missing".to_string())
            } else if let Some(hit) = matching
                .iter()
                .find(|h| h.value.trim() == rule.expected.trim())
            {
                (true, redact_header_value(&hit.key, &hit.value))
            } else {
                (false, redact_header_value(&matching[0].key, &matching[0].value))
            }
        }
        AssertionKind::JsonFieldEquals => evaluate_json_eq(parsed_json, &rule.target, &rule.expected, true),
        AssertionKind::JsonFieldNotEquals => evaluate_json_eq(parsed_json, &rule.target, &rule.expected, false),
        AssertionKind::JsonFieldExists => evaluate_json_exists(parsed_json, &rule.target),
        AssertionKind::JsonArrayLength => evaluate_json_array_len(parsed_json, &rule.target, &rule.expected),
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

fn matches_status_in(status: u16, expected: &str) -> bool {
    for raw_tok in expected.split([',', '|', ' ']) {
        let tok = raw_tok.trim().to_ascii_lowercase();
        if tok.is_empty() {
            continue;
        }
        if tok.len() == 3 && tok.ends_with("xx") {
            if let Some(d) = tok.as_bytes()[0].checked_sub(b'0') {
                if (1..=5).contains(&d) {
                    let lo = u16::from(d) * 100;
                    if (lo..=lo + 99).contains(&status) {
                        return true;
                    }
                }
            }
        } else if let Some((a, b)) = tok.split_once('-') {
            if let (Ok(lo), Ok(hi)) = (a.trim().parse::<u16>(), b.trim().parse::<u16>()) {
                if lo <= status && status <= hi {
                    return true;
                }
            }
        } else if let Ok(code) = tok.parse::<u16>() {
            if code == status {
                return true;
            }
        }
    }
    false
}

fn evaluate_regex(pattern: &str, body: &str) -> (bool, String) {
    match RegexBuilder::new(pattern)
        .size_limit(REGEX_SIZE_LIMIT)
        .dfa_size_limit(REGEX_DFA_SIZE_LIMIT)
        .build()
    {
        Err(e) => (false, format!("invalid regex: {e}")),
        Ok(re) => match re.find(body) {
            Some(m) => {
                let snippet: String = m.as_str().chars().take(80).collect();
                (true, format!("matched '{snippet}'"))
            }
            None => (false, "no match".to_string()),
        },
    }
}

fn resolve_first<'a>(root: &'a Value, target: &str) -> Result<Option<&'a Value>, String> {
    let expr = if target.trim().is_empty() { "$" } else { target.trim() };
    let matches = query_json_path(root, expr)?;
    Ok(matches.into_iter().next())
}

fn evaluate_json_eq(
    parsed_json: Option<&Value>,
    target: &str,
    expected: &str,
    expect_equal: bool,
) -> (bool, String) {
    let Some(root) = parsed_json else {
        return (false, "response is not valid JSON".to_string());
    };
    match resolve_first(root, target) {
        Err(e) => (false, format!("invalid JSONPath: {e}")),
        Ok(None) => (false, "field not found".to_string()),
        Ok(Some(val)) => {
            let actual = json_value_to_string(val);
            let eq = actual == expected.trim();
            (if expect_equal { eq } else { !eq }, actual)
        }
    }
}

fn evaluate_json_exists(parsed_json: Option<&Value>, target: &str) -> (bool, String) {
    let Some(root) = parsed_json else {
        return (false, "response is not valid JSON".to_string());
    };
    match resolve_first(root, target) {
        Err(e) => (false, format!("invalid JSONPath: {e}")),
        Ok(None) => (false, "field not found".to_string()),
        Ok(Some(val)) => (true, json_value_to_string(val)),
    }
}

fn evaluate_json_array_len(
    parsed_json: Option<&Value>,
    target: &str,
    expected: &str,
) -> (bool, String) {
    let Some(root) = parsed_json else {
        return (false, "response is not valid JSON".to_string());
    };
    match resolve_first(root, target) {
        Err(e) => (false, format!("invalid JSONPath: {e}")),
        Ok(None) => (false, "field not found".to_string()),
        Ok(Some(Value::Array(arr))) => {
            let len = arr.len();
            match compare_length(len, expected.trim()) {
                Some(ok) => (ok, len.to_string()),
                None => (false, format!("length={len} (invalid rule '{}')", expected.trim())),
            }
        }
        Ok(Some(_)) => (false, "target is not a JSON array".to_string()),
    }
}

fn compare_length(len: usize, expr: &str) -> Option<bool> {
    if let Some(rest) = expr.strip_prefix(">=") {
        return Some(len >= rest.trim().parse::<usize>().ok()?);
    }
    if let Some(rest) = expr.strip_prefix("<=") {
        return Some(len <= rest.trim().parse::<usize>().ok()?);
    }
    if let Some(rest) = expr.strip_prefix("!=") {
        return Some(len != rest.trim().parse::<usize>().ok()?);
    }
    if let Some(rest) = expr.strip_prefix("==") {
        return Some(len == rest.trim().parse::<usize>().ok()?);
    }
    if let Some(rest) = expr.strip_prefix('>') {
        return Some(len > rest.trim().parse::<usize>().ok()?);
    }
    if let Some(rest) = expr.strip_prefix('<') {
        return Some(len < rest.trim().parse::<usize>().ok()?);
    }
    if let Some(rest) = expr.strip_prefix('=') {
        return Some(len == rest.trim().parse::<usize>().ok()?);
    }
    Some(len == expr.parse::<usize>().ok()?)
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
#[path = "assertions_tests.rs"]
mod tests;
