use std::collections::HashMap;

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem};
use crate::workspace::yaml_store::sanitize_file_stem;

const HTTP_VERBS: &[&str] = &[
    "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE",
];

/// Returns true if `raw` resembles a VS Code REST Client / JetBrains `.http` file.
pub(crate) fn looks_like_http_file(raw: &str) -> bool {
    for line in raw.lines() {
        let t = line.trim();
        if t.is_empty() || t.starts_with("//") {
            continue;
        }
        if t.starts_with("###") || (t.starts_with('@') && t.contains('=')) {
            return true;
        }
        if t.starts_with('#') {
            continue;
        }
        if parse_request_line(t).is_some() {
            return true;
        }
        break;
    }
    false
}

/// Imports a `.http` / `.rest` file into a `CollectionFile`.
pub(crate) fn import_http_file(raw: &str) -> Result<CollectionFile, ApiForgeError> {
    let mut vars: HashMap<String, String> = HashMap::new();
    let mut requests: Vec<HttpRequestSpec> = Vec::new();

    let mut sections: Vec<(String, Vec<&str>)> = Vec::new();
    let mut current_title = String::new();
    let mut current_lines: Vec<&str> = Vec::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("###") {
            if !current_lines.is_empty() {
                sections.push((std::mem::take(&mut current_title), std::mem::take(&mut current_lines)));
            }
            current_title = rest.trim().to_string();
        } else {
            current_lines.push(line);
        }
    }
    if !current_lines.is_empty() {
        sections.push((current_title, current_lines));
    }

    for (sec_idx, (title, lines)) in sections.into_iter().enumerate() {
        let mut explicit_name = title;
        let mut req_idx: Option<usize> = None;
        let mut method = String::new();
        let mut raw_url = String::new();

        for (i, &line) in lines.iter().enumerate() {
            let t = line.trim();
            if t.is_empty() {
                continue;
            }
            if let Some(rest) = t.strip_prefix('#').or_else(|| t.strip_prefix("//")) {
                let comment = rest.trim();
                if let Some(nm) = comment.strip_prefix("@name ") {
                    explicit_name = nm.trim().to_string();
                } else if let Some(nm) = comment.strip_prefix("@name=") {
                    explicit_name = nm.trim().to_string();
                }
                continue;
            }
            if let Some(var_def) = t.strip_prefix('@') {
                if let Some((k, v)) = var_def.split_once('=') {
                    let key = k.trim().to_string();
                    let val = substitute_file_vars(v.trim(), &vars);
                    if !key.is_empty() {
                        vars.insert(key, val);
                    }
                    continue;
                }
            }
            if let Some((m, u)) = parse_request_line(t) {
                method = m;
                raw_url = substitute_file_vars(&u, &vars);
                req_idx = Some(i);
                break;
            }
        }

        let Some(start) = req_idx else {
            continue;
        };

        let mut headers = Vec::new();
        let mut auth = AuthConfig::None;
        let mut body_start = lines.len();

        for (offset, &line) in lines[start + 1..].iter().enumerate() {
            let t = line.trim();
            if t.is_empty() {
                body_start = start + 1 + offset + 1;
                break;
            }
            if t.starts_with('#') || t.starts_with("//") {
                continue;
            }
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim().to_string();
                let val = substitute_file_vars(v.trim(), &vars);
                if key.eq_ignore_ascii_case("authorization") {
                    if let Some(tok) = val
                        .strip_prefix("Bearer ")
                        .or_else(|| val.strip_prefix("bearer "))
                    {
                        auth = AuthConfig::Bearer { token: tok.trim().to_string() };
                        continue;
                    }
                }
                if !key.is_empty() {
                    headers.push(KeyValueItem { key, value: val, enabled: true });
                }
            }
        }

        let body_text = if body_start < lines.len() {
            substitute_file_vars(lines[body_start..].join("\n").trim(), &vars)
        } else {
            String::new()
        };

        let ct = headers
            .iter()
            .find(|h| h.key.eq_ignore_ascii_case("content-type"))
            .map(|h| h.value.to_ascii_lowercase())
            .unwrap_or_default();

        let body = if body_text.is_empty() {
            BodyConfig::None
        } else if ct.contains("x-www-form-urlencoded") {
            let fields = url::form_urlencoded::parse(body_text.as_bytes())
                .map(|(k, v)| KeyValueItem {
                    key: k.into_owned(),
                    value: v.into_owned(),
                    enabled: true,
                })
                .collect();
            BodyConfig::Form { fields }
        } else if ct.contains("json")
            || body_text.starts_with('{')
            || body_text.starts_with('[')
        {
            BodyConfig::Json { content: body_text }
        } else {
            BodyConfig::Raw {
                content: body_text,
                content_type: if ct.is_empty() { "text/plain".into() } else { ct },
            }
        };

        let (clean_url, params) = split_query_params(&raw_url);
        let name = if !explicit_name.is_empty() {
            explicit_name
        } else {
            format!("{} {}", method, url_tail(&clean_url, sec_idx + 1))
        };

        requests.push(HttpRequestSpec {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            method,
            url: clean_url,
            path_params: Vec::new(),
            params,
            headers,
            auth,
            body,
            assertions: Vec::new(),
            extractors: Vec::new(),
            examples: Vec::new(),
            timeout_ms: 15_000,
            follow_redirects: true,
            verify_tls: true,
            use_cookie_jar: true,
            description: String::new(),
            pre_request_script: String::new(),
            post_response_script: String::new(),
            status_tag: String::new(),
        });
    }

    if requests.is_empty() {
        return Err(ApiForgeError::InvalidInput(
            "no HTTP requests found in .http document".into(),
        ));
    }

    let col_name = "Imported HTTP File".to_string();
    Ok(CollectionFile {
        id: uuid::Uuid::new_v4().to_string(),
        file_name: format!("{}.yaml", sanitize_file_stem(&col_name)),
        name: col_name,
        description: "Imported from .http / .rest file".to_string(),
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests,
    })
}

fn parse_request_line(line: &str) -> Option<(String, String)> {
    let mut parts = line.split_whitespace();
    let first = parts.next()?;
    let upper = first.to_ascii_uppercase();
    if HTTP_VERBS.contains(&upper.as_str()) {
        let target = parts.next()?;
        if target.starts_with("http://")
            || target.starts_with("https://")
            || target.starts_with("{{")
            || target.starts_with('/')
        {
            return Some((upper, target.to_string()));
        }
        return None;
    }
    if first.starts_with("http://") || first.starts_with("https://") {
        return Some(("GET".to_string(), first.to_string()));
    }
    None
}

fn substitute_file_vars(input: &str, vars: &HashMap<String, String>) -> String {
    if vars.is_empty() || !input.contains("{{") {
        return input.to_string();
    }
    let mut out = input.to_string();
    for (k, v) in vars {
        out = out.replace(&format!("{{{{{k}}}}}"), v);
    }
    out
}

fn split_query_params(raw_url: &str) -> (String, Vec<KeyValueItem>) {
    let Some((base, query)) = raw_url.split_once('?') else {
        return (raw_url.to_string(), Vec::new());
    };
    let params = url::form_urlencoded::parse(query.as_bytes())
        .map(|(k, v)| KeyValueItem {
            key: k.into_owned(),
            value: v.into_owned(),
            enabled: true,
        })
        .collect();
    (base.to_string(), params)
}

fn url_tail(url: &str, idx: usize) -> String {
    url.rsplit('/')
        .find(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("Request {idx}"))
}
