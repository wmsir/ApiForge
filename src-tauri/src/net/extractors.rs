use regex::Regex;
use serde_json::Value;

use crate::models::{ExtractedVarResult, ExtractorSource, KeyValueItem, ResponseExtractor};

#[derive(Debug, Clone, PartialEq, Eq)]
enum PathToken {
    Key(String),
    Index(isize),
    Wildcard,
    RecursiveKey(String),
}

fn parse_json_path(expr: &str) -> Result<Vec<PathToken>, String> {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return Err("empty JSONPath expression".into());
    }
    let bytes: Vec<char> = trimmed.chars().collect();
    let mut i = 0;
    if bytes[0] == '$' {
        i = 1;
    }
    let mut tokens = Vec::new();
    while i < bytes.len() {
        match bytes[i] {
            '.' => {
                let recursive = i + 1 < bytes.len() && bytes[i + 1] == '.';
                i += if recursive { 2 } else { 1 };
                if i >= bytes.len() {
                    return Err("trailing dot in JSONPath".into());
                }
                if bytes[i] == '*' {
                    tokens.push(PathToken::Wildcard);
                    i += 1;
                } else if bytes[i] == '[' {
                    let (tok, next_i) = parse_bracket(&bytes, i, recursive)?;
                    tokens.push(tok);
                    i = next_i;
                } else {
                    let start = i;
                    while i < bytes.len() && bytes[i] != '.' && bytes[i] != '[' {
                        i += 1;
                    }
                    let seg: String = bytes[start..i].iter().collect();
                    if seg.is_empty() {
                        return Err("empty segment in JSONPath".into());
                    }
                    if recursive {
                        tokens.push(PathToken::RecursiveKey(seg));
                    } else if let Ok(idx) = seg.parse::<isize>() {
                        tokens.push(PathToken::Index(idx));
                    } else {
                        tokens.push(PathToken::Key(seg));
                    }
                }
            }
            '[' => {
                let (tok, next_i) = parse_bracket(&bytes, i, false)?;
                tokens.push(tok);
                i = next_i;
            }
            _ => {
                let start = i;
                while i < bytes.len() && bytes[i] != '.' && bytes[i] != '[' {
                    i += 1;
                }
                let seg: String = bytes[start..i].iter().collect();
                if let Ok(idx) = seg.parse::<isize>() {
                    tokens.push(PathToken::Index(idx));
                } else {
                    tokens.push(PathToken::Key(seg));
                }
            }
        }
    }
    Ok(tokens)
}

fn parse_bracket(bytes: &[char], start: usize, recursive: bool) -> Result<(PathToken, usize), String> {
    let mut i = start + 1;
    while i < bytes.len() && bytes[i].is_whitespace() {
        i += 1;
    }
    if i >= bytes.len() {
        return Err("unclosed bracket in JSONPath".into());
    }
    if bytes[i] == '*' {
        i += 1;
        while i < bytes.len() && bytes[i].is_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != ']' {
            return Err("expected ']' after '*'".into());
        }
        return Ok((PathToken::Wildcard, i + 1));
    }
    if bytes[i] == '\'' || bytes[i] == '"' {
        let quote = bytes[i];
        i += 1;
        let mut key = String::new();
        let mut closed = false;
        while i < bytes.len() {
            if bytes[i] == '\\' && i + 1 < bytes.len() {
                key.push(bytes[i + 1]);
                i += 2;
                continue;
            }
            if bytes[i] == quote {
                i += 1;
                closed = true;
                break;
            }
            key.push(bytes[i]);
            i += 1;
        }
        if !closed {
            return Err("unclosed quote in JSONPath".into());
        }
        while i < bytes.len() && bytes[i].is_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != ']' {
            return Err("expected ']' after quoted key".into());
        }
        let tok = if recursive {
            PathToken::RecursiveKey(key)
        } else {
            PathToken::Key(key)
        };
        return Ok((tok, i + 1));
    }
    let num_start = i;
    while i < bytes.len() && bytes[i] != ']' {
        i += 1;
    }
    if i >= bytes.len() {
        return Err("unclosed bracket in JSONPath".into());
    }
    let raw: String = bytes[num_start..i].iter().collect();
    let idx = raw
        .trim()
        .parse::<isize>()
        .map_err(|_| format!("invalid array index: {}", raw.trim()))?;
    Ok((PathToken::Index(idx), i + 1))
}

fn collect_recursive<'a>(node: &'a Value, target: &str, out: &mut Vec<&'a Value>) {
    match node {
        Value::Object(map) => {
            if let Some(v) = map.get(target) {
                out.push(v);
            }
            for v in map.values() {
                collect_recursive(v, target, out);
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_recursive(item, target, out);
            }
        }
        _ => {}
    }
}

pub fn query_json_path<'a>(root: &'a Value, expr: &str) -> Result<Vec<&'a Value>, String> {
    let tokens = parse_json_path(expr)?;
    let mut current = vec![root];
    for tok in tokens {
        let mut next = Vec::new();
        for node in current {
            match &tok {
                PathToken::Key(k) => {
                    if let Value::Object(map) = node {
                        if let Some(v) = map.get(k) {
                            next.push(v);
                        }
                    }
                }
                PathToken::Index(idx) => {
                    if let Value::Array(arr) = node {
                        let resolved = if *idx < 0 {
                            arr.len().checked_sub(idx.unsigned_abs())
                        } else {
                            Some(*idx as usize)
                        };
                        if let Some(pos) = resolved {
                            if let Some(v) = arr.get(pos) {
                                next.push(v);
                            }
                        }
                    } else if let Value::Object(map) = node {
                        if let Some(v) = map.get(&idx.to_string()) {
                            next.push(v);
                        }
                    }
                }
                PathToken::Wildcard => match node {
                    Value::Array(arr) => next.extend(arr.iter()),
                    Value::Object(map) => next.extend(map.values()),
                    _ => {}
                },
                PathToken::RecursiveKey(k) => collect_recursive(node, k, &mut next),
            }
        }
        current = next;
        if current.is_empty() {
            break;
        }
    }
    Ok(current)
}

fn value_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".to_string(),
        other => other.to_string(),
    }
}

pub fn evaluate_extractors(
    extractors: &[ResponseExtractor],
    raw_headers: &[KeyValueItem],
    body: &str,
) -> Vec<ExtractedVarResult> {
    let parsed_json: Option<Value> = serde_json::from_str(body).ok();
    extractors
        .iter()
        .filter(|e| e.enabled && !e.expression.trim().is_empty())
        .map(|ext| evaluate_one(ext, raw_headers, body, parsed_json.as_ref()))
        .collect()
}

fn evaluate_one(
    ext: &ResponseExtractor,
    raw_headers: &[KeyValueItem],
    body: &str,
    parsed_json: Option<&Value>,
) -> ExtractedVarResult {
    let (value, error) = match ext.source {
        ExtractorSource::JsonPath => match parsed_json {
            None => (None, Some("response body is not valid JSON".to_string())),
            Some(root) => match query_json_path(root, &ext.expression) {
                Err(e) => (None, Some(e)),
                Ok(matches) if matches.is_empty() => (None, None),
                Ok(matches) if matches.len() == 1 => (Some(value_to_string(matches[0])), None),
                Ok(matches) => {
                    let arr: Vec<Value> = matches.into_iter().cloned().collect();
                    (Some(Value::Array(arr).to_string()), None)
                }
            },
        },
        ExtractorSource::Header => {
            let needle = ext.expression.trim();
            let found = raw_headers
                .iter()
                .find(|h| h.key.eq_ignore_ascii_case(needle))
                .map(|h| h.value.clone());
            (found, None)
        }
        ExtractorSource::Regex => match Regex::new(&ext.expression) {
            Err(e) => (None, Some(format!("invalid regex: {e}"))),
            Ok(re) => {
                let found = re.captures(body).and_then(|caps| {
                    caps.get(1)
                        .or_else(|| caps.get(0))
                        .map(|m| m.as_str().to_string())
                });
                (found, None)
            }
        },
    };

    ExtractedVarResult {
        extractor_id: ext.id.clone(),
        name: if ext.name.trim().is_empty() {
            ext.target_var.clone()
        } else {
            ext.name.clone()
        },
        target_var: ext.target_var.trim().to_string(),
        source: ext.source.clone(),
        expression: ext.expression.clone(),
        matched: value.is_some(),
        value,
        secret: ext.secret,
        error,
    }
}

#[cfg(test)]
mod tests {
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
}
