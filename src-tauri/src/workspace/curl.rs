use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, KeyValueItem};
use crate::workspace::env::{interpolate_request, redact_secrets_in_text};

/// Tokenizes a shell command supporting single quotes, double quotes, and backslash escapes.
pub fn shell_tokenize(input: &str) -> Result<Vec<String>, ApiForgeError> {
    let normalized = input.replace("\\\r\n", " ").replace("\\\n", " ");
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let mut had_token = false;

    for ch in normalized.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            had_token = true;
            continue;
        }
        if in_single {
            if ch == '\'' {
                in_single = false;
            } else {
                current.push(ch);
            }
            had_token = true;
            continue;
        }
        if in_double {
            match ch {
                '\\' => escaped = true,
                '"' => in_double = false,
                _ => current.push(ch),
            }
            had_token = true;
            continue;
        }
        match ch {
            '\\' => escaped = true,
            '\'' => {
                in_single = true;
                had_token = true;
            }
            '"' => {
                in_double = true;
                had_token = true;
            }
            c if c.is_whitespace() => {
                if had_token {
                    tokens.push(std::mem::take(&mut current));
                    had_token = false;
                }
            }
            other => {
                current.push(other);
                had_token = true;
            }
        }
    }
    if in_single || in_double {
        return Err(ApiForgeError::InvalidInput("unclosed quote in cURL command".into()));
    }
    if had_token {
        tokens.push(current);
    }
    Ok(tokens)
}

pub fn parse_curl(command: &str) -> Result<HttpRequestSpec, ApiForgeError> {
    let tokens = shell_tokenize(command.trim())?;
    if tokens.is_empty() {
        return Err(ApiForgeError::InvalidInput("empty cURL command".into()));
    }
    let start_idx = if tokens[0].eq_ignore_ascii_case("curl") { 1 } else { 0 };
    let mut method: Option<String> = None;
    let mut url_str = String::new();
    let mut headers: Vec<KeyValueItem> = Vec::new();
    let mut auth = AuthConfig::None;
    let mut data_parts: Vec<String> = Vec::new();
    let mut force_get = false;
    let mut follow_redirects = true;

    let mut i = start_idx;
    while i < tokens.len() {
        let tok = &tokens[i];
        match tok.as_str() {
            "-X" | "--request" => {
                if let Some(m) = tokens.get(i + 1) {
                    method = Some(m.to_ascii_uppercase());
                    i += 1;
                }
            }
            "-H" | "--header" => {
                if let Some(h) = tokens.get(i + 1) {
                    if let Some((k, v)) = h.split_once(':') {
                        let key = k.trim().to_string();
                        let val = v.trim().to_string();
                        if key.eq_ignore_ascii_case("authorization") {
                            if let Some(tok) = val.strip_prefix("Bearer ").or_else(|| val.strip_prefix("bearer ")) {
                                auth = AuthConfig::Bearer { token: tok.trim().to_string() };
                            } else {
                                headers.push(KeyValueItem { key, value: val, enabled: true });
                            }
                        } else {
                            headers.push(KeyValueItem { key, value: val, enabled: true });
                        }
                    }
                    i += 1;
                }
            }
            "-d" | "--data" | "--data-raw" | "--data-binary" | "--data-ascii" | "--data-urlencode" => {
                if let Some(d) = tokens.get(i + 1) {
                    data_parts.push(d.clone());
                    i += 1;
                }
            }
            "-u" | "--user" => {
                if let Some(u) = tokens.get(i + 1) {
                    let (username, password) = u.split_once(':').unwrap_or((u, ""));
                    auth = AuthConfig::Basic {
                        username: username.to_string(),
                        password: password.to_string(),
                    };
                    i += 1;
                }
            }
            "-G" | "--get" => force_get = true,
            "-L" | "--location" => follow_redirects = true,
            "--url" => {
                if let Some(u) = tokens.get(i + 1) {
                    url_str = u.clone();
                    i += 1;
                }
            }
            flag if flag.starts_with('-') => {
                // Skip known value-taking flags we don't map directly
                if matches!(flag, "-A" | "--user-agent" | "-e" | "--referer" | "-b" | "--cookie" | "-m" | "--max-time" | "--connect-timeout") {
                    i += 1;
                }
            }
            positional => {
                if url_str.is_empty() && (positional.starts_with("http://") || positional.starts_with("https://") || positional.contains('.')) {
                    url_str = positional.to_string();
                }
            }
        }
        i += 1;
    }

    if url_str.is_empty() {
        return Err(ApiForgeError::InvalidInput("no URL found in cURL command".into()));
    }
    if !url_str.starts_with("http://") && !url_str.starts_with("https://") && !url_str.starts_with("{{") {
        url_str = format!("https://{url_str}");
    }

    let mut params = Vec::new();
    let mut clean_url = url_str.clone();
    if let Ok(parsed) = url::Url::parse(&url_str) {
        if parsed.query().is_some() {
            for (k, v) in parsed.query_pairs() {
                params.push(KeyValueItem {
                    key: k.to_string(),
                    value: v.to_string(),
                    enabled: true,
                });
            }
            let mut stripped = parsed;
            stripped.set_query(None);
            clean_url = stripped.to_string();
        }
    }

    let final_method = if force_get {
        "GET".to_string()
    } else if let Some(m) = method {
        m
    } else if !data_parts.is_empty() {
        "POST".to_string()
    } else {
        "GET".to_string()
    };

    let body = if data_parts.is_empty() || force_get {
        BodyConfig::None
    } else {
        let combined = data_parts.join("&");
        let is_json = headers.iter().any(|h| {
            h.key.eq_ignore_ascii_case("content-type") && h.value.to_ascii_lowercase().contains("json")
        }) || combined.trim_start().starts_with('{')
            || combined.trim_start().starts_with('[');
        if is_json {
            BodyConfig::Json { content: combined }
        } else {
            BodyConfig::Raw {
                content: combined,
                content_type: "text/plain".to_string(),
            }
        }
    };

    Ok(HttpRequestSpec {
        id: uuid::Uuid::new_v4().to_string(),
        name: format!("{final_method} {}", clean_url.split('/').next_back().unwrap_or("Imported")),
        method: final_method,
        url: clean_url,
        params,
        headers,
        auth,
        body,
        assertions: Vec::new(),
        extractors: Vec::new(),
        timeout_ms: 15_000,
        follow_redirects,
    })
}

fn sq(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

pub fn export_curl(req: &HttpRequestSpec, vars: &[EnvVariable], mask_secrets: bool) -> String {
    let resolved = interpolate_request(req, vars);
    let mut parts = vec!["curl".to_string()];
    if !resolved.method.eq_ignore_ascii_case("GET") {
        parts.push("-X".into());
        parts.push(resolved.method.to_ascii_uppercase());
    }
    let mut final_url = resolved.url.clone();
    let enabled_params: Vec<&KeyValueItem> = resolved
        .params
        .iter()
        .filter(|p| p.enabled && !p.key.is_empty())
        .collect();
    if !enabled_params.is_empty() {
        let sep = if final_url.contains('?') { '&' } else { '?' };
        let q: Vec<String> = enabled_params
            .iter()
            .map(|p| format!("{}={}", p.key, p.value))
            .collect();
        final_url = format!("{final_url}{sep}{}", q.join("&"));
    }
    parts.push(sq(&final_url));

    for h in resolved.headers.iter().filter(|h| h.enabled && !h.key.is_empty()) {
        parts.push("-H".into());
        parts.push(sq(&format!("{}: {}", h.key, h.value)));
    }
    match &resolved.auth {
        AuthConfig::None => {}
        AuthConfig::Bearer { token } if !token.is_empty() => {
            parts.push("-H".into());
            parts.push(sq(&format!("Authorization: Bearer {token}")));
        }
        AuthConfig::Basic { username, password } => {
            parts.push("-u".into());
            parts.push(sq(&format!("{username}:{password}")));
        }
        AuthConfig::ApiKey { key, value, in_location } if in_location == "header" && !key.is_empty() => {
            parts.push("-H".into());
            parts.push(sq(&format!("{key}: {value}")));
        }
        _ => {}
    }
    match &resolved.body {
        BodyConfig::None => {}
        BodyConfig::Json { content } => {
            parts.push("--data-raw".into());
            parts.push(sq(content));
        }
        BodyConfig::Raw { content, .. } => {
            parts.push("--data-raw".into());
            parts.push(sq(content));
        }
        BodyConfig::Form { fields } => {
            let encoded: Vec<String> = fields
                .iter()
                .filter(|f| f.enabled && !f.key.is_empty())
                .map(|f| format!("{}={}", f.key, f.value))
                .collect();
            if !encoded.is_empty() {
                parts.push("-d".into());
                parts.push(sq(&encoded.join("&")));
            }
        }
        BodyConfig::Graphql { query, variables } => {
            let vars_val: serde_json::Value =
                serde_json::from_str(variables).unwrap_or(serde_json::json!({}));
            let payload = serde_json::json!({ "query": query, "variables": vars_val });
            parts.push("--data-raw".into());
            parts.push(sq(&payload.to_string()));
        }
    }
    let cmd = parts.join(" ");
    if mask_secrets {
        redact_secrets_in_text(&cmd, vars)
    } else {
        cmd
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_exports_curl_roundtrip() {
        let raw = r#"curl -X POST 'https://api.example.com/v1/chat?stream=false' \
            -H 'Content-Type: application/json' \
            -H 'Authorization: Bearer secret-123' \
            --data-raw '{"hello":"world"}'"#;
        let parsed = parse_curl(raw).expect("parse curl");
        assert_eq!(parsed.method, "POST");
        assert_eq!(parsed.url, "https://api.example.com/v1/chat");
        assert_eq!(parsed.params.len(), 1);
        assert_eq!(parsed.params[0].key, "stream");
        assert!(matches!(parsed.auth, AuthConfig::Bearer { ref token } if token == "secret-123"));
        assert!(matches!(parsed.body, BodyConfig::Json { ref content } if content.contains("hello")));

        let vars = vec![EnvVariable {
            key: "tok".into(),
            value: "secret-123".into(),
            secret: true,
            enabled: true,
        }];
        let masked = export_curl(&parsed, &vars, true);
        assert!(!masked.contains("secret-123"));
        assert!(masked.contains("POST"));
    }
}
