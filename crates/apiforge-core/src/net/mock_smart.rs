use crate::models::{AssertionKind, BodyConfig, CollectionFile, EnvVariable, KeyValueItem, MockRule};
use crate::workspace::env::interpolate_text;

const MAX_MOCK_BODY_BYTES: usize = 2 * 1024 * 1024;

fn trim_trailing_slash(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() && path.starts_with('/') {
        "/"
    } else {
        trimmed
    }
}

fn percent_decode_segment(seg: &str) -> String {
    url::form_urlencoded::parse(format!("v={seg}").as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| seg.to_string())
}

fn extract_param_placeholder(seg: &str) -> Option<&str> {
    if let Some(name) = seg.strip_prefix(':') {
        if !name.is_empty() {
            return Some(name);
        }
    }
    if seg.starts_with('{') && seg.ends_with('}') && !seg.starts_with("{{") && seg.len() > 2 {
        let inner = seg[1..seg.len() - 1].trim();
        if !inner.is_empty() && !inner.contains('{') && !inner.contains('}') {
            return Some(inner);
        }
    }
    None
}

/// Matches a request path against a `MockRule`, supporting exact, prefix, and `:param` / `{param}`
/// path templates. Returns captured `(param_name, value)` pairs on match.
pub(crate) fn match_route_and_extract(
    rule: &MockRule,
    req_path: &str,
) -> Option<Vec<(String, String)>> {
    let norm_rule = trim_trailing_slash(rule.path.trim());
    let norm_req = trim_trailing_slash(req_path.trim());

    let has_template = norm_rule
        .split('/')
        .any(|seg| extract_param_placeholder(seg).is_some());

    if !has_template {
        if rule.match_prefix {
            if norm_rule == "/"
                || norm_req == norm_rule
                || (norm_req.starts_with(norm_rule)
                    && norm_req.as_bytes().get(norm_rule.len()) == Some(&b'/'))
            {
                return Some(Vec::new());
            }
        } else if norm_req == norm_rule {
            return Some(Vec::new());
        }
        return None;
    }

    let rule_segs: Vec<&str> = norm_rule.split('/').filter(|s| !s.is_empty()).collect();
    let req_segs: Vec<&str> = norm_req.split('/').filter(|s| !s.is_empty()).collect();
    if rule.match_prefix {
        if req_segs.len() < rule_segs.len() {
            return None;
        }
    } else if req_segs.len() != rule_segs.len() {
        return None;
    }

    let mut params = Vec::new();
    for (r_seg, p_seg) in rule_segs.iter().zip(req_segs.iter()) {
        if let Some(name) = extract_param_placeholder(r_seg) {
            params.push((name.to_string(), percent_decode_segment(p_seg)));
        } else if r_seg != p_seg {
            return None;
        }
    }
    Some(params)
}

pub(crate) fn parse_query_params(raw_target: &str) -> Vec<(String, String)> {
    match raw_target.split_once('?') {
        Some((_, q)) => url::form_urlencoded::parse(q.as_bytes())
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect(),
        None => Vec::new(),
    }
}

fn cap_utf8_bytes(mut s: String, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s.truncate(end);
    s
}

/// Renders mock response templates using `{{$uuid}}`, `{{$timestamp}}`, `{{$randomInt}}`,
/// `{{$randomEmail}}`, plus `{{path.<name>}}` and `{{query.<name>}}`.
pub(crate) fn render_mock_body(
    template: &str,
    path_params: &[(String, String)],
    query_params: &[(String, String)],
) -> String {
    if !template.contains("{{") {
        return cap_utf8_bytes(template.to_string(), MAX_MOCK_BODY_BYTES);
    }
    let mut vars = Vec::with_capacity(path_params.len() + query_params.len());
    for (k, v) in path_params {
        vars.push(EnvVariable {
            key: format!("path.{k}"),
            value: v.clone(),
            secret: false,
            enabled: true,
        });
    }
    for (k, v) in query_params {
        vars.push(EnvVariable {
            key: format!("query.{k}"),
            value: v.clone(),
            secret: false,
            enabled: true,
        });
    }
    cap_utf8_bytes(interpolate_text(template, &vars), MAX_MOCK_BODY_BYTES)
}

pub(crate) fn extract_clean_mock_path(raw_url: &str) -> String {
    let base = raw_url.split(['?', '#']).next().unwrap_or(raw_url).trim();
    if let Ok(parsed) = url::Url::parse(base) {
        let p = parsed.path();
        return if p.is_empty() { "/".to_string() } else { p.to_string() };
    }
    let after_var = if base.starts_with("{{") {
        if let Some(close) = base.find("}}") {
            base[close + 2..].trim()
        } else {
            base
        }
    } else {
        base
    };
    if after_var.is_empty() {
        "/".to_string()
    } else if after_var.starts_with('/') {
        after_var.to_string()
    } else {
        format!("/{after_var}")
    }
}

/// Generates ready-to-run Smart Mock rules from all endpoints in a `CollectionFile`.
pub fn generate_rules_from_collection(col: &CollectionFile) -> Vec<MockRule> {
    col.requests
        .iter()
        .map(|req| {
            let method = req.method.trim().to_ascii_uppercase();
            let path = extract_clean_mock_path(&req.url);
            let path_param_names: Vec<String> = path
                .split('/')
                .filter_map(|seg| extract_param_placeholder(seg).map(str::to_string))
                .collect();

            let asserted_status = req.assertions.iter().find_map(|a| {
                if a.enabled && a.kind == AssertionKind::StatusEquals {
                    a.expected.trim().parse::<u16>().ok().filter(|c| (100..=599).contains(c))
                } else {
                    None
                }
            });
            let status = asserted_status.unwrap_or(match method.as_str() {
                "POST" => 201,
                _ => 200,
            });

            let body = build_stub_body(&method, &req.name, &path_param_names, &req.body);
            MockRule {
                id: format!("mock-gen-{}", req.id),
                name: if req.name.trim().is_empty() {
                    format!("{method} {path}")
                } else {
                    req.name.clone()
                },
                method,
                path,
                match_prefix: false,
                status,
                delay_ms: 0,
                headers: vec![KeyValueItem {
                    key: "Content-Type".into(),
                    value: "application/json; charset=utf-8".into(),
                    enabled: true,
                }],
                body,
                enabled: true,
                hit_count: 0,
            }
        })
        .collect()
}

fn build_stub_body(
    method: &str,
    name: &str,
    path_params: &[String],
    req_body: &BodyConfig,
) -> String {
    let mut obj = serde_json::Map::new();
    obj.insert("ok".into(), serde_json::Value::Bool(true));
    obj.insert("endpoint".into(), serde_json::Value::String(name.to_string()));
    obj.insert("requestId".into(), serde_json::Value::String("{{$uuid}}".into()));
    obj.insert("timestamp".into(), serde_json::Value::String("{{$isoTimestamp}}".into()));

    for p in path_params {
        obj.insert(p.clone(), serde_json::Value::String(format!("{{{{path.{p}}}}}")));
    }

    match method {
        "POST" => {
            obj.insert("created".into(), serde_json::Value::Bool(true));
            if !obj.contains_key("id") {
                obj.insert("id".into(), serde_json::Value::String("{{$uuid}}".into()));
            }
            if let BodyConfig::Json { content } = req_body {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(content) {
                    obj.insert("data".into(), parsed);
                }
            }
        }
        "PUT" | "PATCH" => {
            obj.insert("updated".into(), serde_json::Value::Bool(true));
        }
        "DELETE" => {
            obj.insert("deleted".into(), serde_json::Value::Bool(true));
        }
        _ => {
            if path_params.is_empty() {
                obj.insert(
                    "items".into(),
                    serde_json::json!([
                        {
                            "id": "{{$randomInt}}",
                            "name": "Sample Resource",
                            "email": "{{$randomEmail}}"
                        }
                    ]),
                );
                obj.insert("total".into(), serde_json::json!(1));
            } else {
                obj.insert(
                    "data".into(),
                    serde_json::json!({
                        "name": "Sample Resource",
                        "email": "{{$randomEmail}}"
                    }),
                );
            }
        }
    }

    serde_json::to_string_pretty(&serde_json::Value::Object(obj))
        .unwrap_or_else(|_| r#"{"ok":true}"#.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AuthConfig, HttpRequestSpec};

    #[test]
    fn matches_colon_and_brace_templates_and_renders_dynamic_body() {
        let rule = MockRule {
            id: "r1".into(),
            name: "User Detail".into(),
            method: "GET".into(),
            path: "/api/users/:id/posts/{postId}".into(),
            match_prefix: false,
            status: 200,
            delay_ms: 0,
            headers: vec![],
            body: r#"{"uid":"{{path.id}}","pid":"{{path.postId}}","tab":"{{query.tab}}","rid":"{{$uuid}}"}"#.into(),
            enabled: true,
            hit_count: 0,
        };
        let path_params = match_route_and_extract(&rule, "/api/users/42/posts/99").expect("match");
        let query_params = parse_query_params("/api/users/42/posts/99?tab=bio");
        let rendered = render_mock_body(&rule.body, &path_params, &query_params);
        let parsed: serde_json::Value = serde_json::from_str(&rendered).expect("valid json");
        assert_eq!(parsed["uid"], "42");
        assert_eq!(parsed["pid"], "99");
        assert_eq!(parsed["tab"], "bio");
        assert_eq!(parsed["rid"].as_str().unwrap_or("").len(), 36);
        assert!(match_route_and_extract(&rule, "/api/users/42").is_none());

        assert_eq!(trim_trailing_slash("///"), "/");
        let mut pfx = rule;
        pfx.path = "/api/items".into();
        pfx.match_prefix = true;
        assert!(match_route_and_extract(&pfx, "/api/items/123").is_some());
        assert!(match_route_and_extract(&pfx, "/api/items-admin").is_none());
    }

    #[test]
    fn generates_smart_mock_rules_from_collection() {
        let col = CollectionFile {
            id: "col-1".into(),
            name: "Demo".into(),
            file_name: "demo.yaml".into(),
            description: String::new(),
            auth: AuthConfig::None, headers: Vec::new(),
            requests: vec![HttpRequestSpec {
                id: "req-1".into(),
                name: "Get User".into(),
                method: "GET".into(),
                url: "{{baseUrl}}/v1/users/:userId?active=true".into(),
                path_params: vec![],
                params: vec![],
                headers: vec![],
                auth: AuthConfig::None,
                body: BodyConfig::None,
                assertions: vec![],
                extractors: vec![],
                examples: vec![],
                timeout_ms: 15_000,
                follow_redirects: true,
                verify_tls: true,
                use_cookie_jar: true, description: String::new(),
                pre_request_script: String::new(), post_response_script: String::new(), status_tag: String::new(),
            }],
        };
        let rules = generate_rules_from_collection(&col);
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].path, "/v1/users/:userId");
        assert!(rules[0].body.contains("{{path.userId}}"));
        assert!(rules[0].body.contains("{{$uuid}}"));
    }
}
