use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, HttpRequestSpec, KeyValueItem, MultipartField};

#[path = "curl_export.rs"]
mod curl_export;
pub use curl_export::export_curl;
use curl_export::{extract_path_params_from_url, parse_curl_form_field};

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
    let mut form_fields: Vec<MultipartField> = Vec::new();
    let mut force_get = false;
    let mut follow_redirects = true;
    let mut verify_tls = true;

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
                            if let Some(tok) = val
                                .strip_prefix("Bearer ")
                                .or_else(|| val.strip_prefix("bearer "))
                            {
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
            "-F" | "--form" => {
                if let Some(f) = tokens.get(i + 1) {
                    if let Some(field) = parse_curl_form_field(f, false) {
                        form_fields.push(field);
                    }
                    i += 1;
                }
            }
            "--form-string" => {
                if let Some(f) = tokens.get(i + 1) {
                    if let Some(field) = parse_curl_form_field(f, true) {
                        form_fields.push(field);
                    }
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
            "-k" | "--insecure" => verify_tls = false,
            "--url" => {
                if let Some(u) = tokens.get(i + 1) {
                    url_str = u.clone();
                    i += 1;
                }
            }
            flag if flag.starts_with('-') => {
                if matches!(
                    flag,
                    "-A" | "--user-agent"
                        | "-e"
                        | "--referer"
                        | "-b"
                        | "--cookie"
                        | "-m"
                        | "--max-time"
                        | "--connect-timeout"
                ) {
                    i += 1;
                }
            }
            positional => {
                if url_str.is_empty()
                    && (positional.starts_with("http://")
                        || positional.starts_with("https://")
                        || positional.contains('.'))
                {
                    url_str = positional.to_string();
                }
            }
        }
        i += 1;
    }

    if url_str.is_empty() {
        return Err(ApiForgeError::InvalidInput("no URL found in cURL command".into()));
    }
    if !url_str.starts_with("http://")
        && !url_str.starts_with("https://")
        && !url_str.starts_with("{{")
    {
        url_str = format!("https://{url_str}");
    }

    let mut params = Vec::new();
    let (before_frag, frag_opt) = match url_str.split_once('#') {
        Some((b, f)) => (b, Some(f)),
        None => (url_str.as_str(), None),
    };
    let clean_url = if let Some((base, query)) = before_frag.split_once('?') {
        for (k, v) in url::form_urlencoded::parse(query.as_bytes()) {
            params.push(KeyValueItem {
                key: k.into_owned(),
                value: v.into_owned(),
                enabled: true,
            });
        }
        match frag_opt {
            Some(f) => format!("{base}#{f}"),
            None => base.to_string(),
        }
    } else {
        url_str.clone()
    };
    let path_params = extract_path_params_from_url(&clean_url);

    let final_method = if force_get {
        "GET".to_string()
    } else if let Some(m) = method {
        m
    } else if !form_fields.is_empty() || !data_parts.is_empty() {
        "POST".to_string()
    } else {
        "GET".to_string()
    };

    let body = if force_get {
        BodyConfig::None
    } else if !form_fields.is_empty() {
        BodyConfig::Multipart { fields: form_fields }
    } else if data_parts.is_empty() {
        BodyConfig::None
    } else {
        let combined = data_parts.join("&");
        let is_json = headers.iter().any(|h| {
            h.key.eq_ignore_ascii_case("content-type")
                && h.value.to_ascii_lowercase().contains("json")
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
        name: format!(
            "{final_method} {}",
            clean_url.split('/').next_back().unwrap_or("Imported")
        ),
        method: final_method,
        url: clean_url,
        path_params,
        params,
        headers,
        auth,
        body,
        assertions: Vec::new(),
        extractors: Vec::new(),
        examples: Vec::new(),
        timeout_ms: 15_000,
        follow_redirects,
        verify_tls,
        use_cookie_jar: true,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    })
}

#[cfg(test)]
#[path = "curl_tests.rs"]
mod tests;
