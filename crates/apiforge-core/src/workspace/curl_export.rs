use crate::models::{
    AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, KeyValueItem, MultipartField,
};
use crate::net::http_client::apply_path_params;
use crate::net::redact::{
    is_sensitive_header, is_sensitive_query_param, redact_url_query, REDACTED_VALUE,
};
use crate::workspace::env::{interpolate_request, redact_secrets_in_text};

pub(crate) fn parse_curl_form_field(raw: &str, force_text: bool) -> Option<MultipartField> {
    let (key, rhs) = raw.split_once('=')?;
    let key = key.trim().to_string();
    if key.is_empty() {
        return None;
    }
    let mut value_part = rhs;
    let mut content_type = String::new();
    if let Some((val_seg, rest)) = rhs.split_once(';') {
        value_part = val_seg;
        for attr in rest.split(';') {
            if let Some((ak, av)) = attr.split_once('=') {
                if ak.trim().eq_ignore_ascii_case("type") {
                    content_type = av.trim().to_string();
                }
            }
        }
    }
    let (field_type, value) = if !force_text && value_part.starts_with('@') {
        let stripped = value_part[1..].trim().trim_matches('"');
        ("file".to_string(), stripped.to_string())
    } else {
        ("text".to_string(), value_part.to_string())
    };
    Some(MultipartField {
        key,
        value,
        field_type,
        content_type,
        enabled: true,
    })
}

pub(crate) fn extract_path_params_from_url(raw_url: &str) -> Vec<KeyValueItem> {
    let before_qf = raw_url.split(['?', '#']).next().unwrap_or(raw_url);
    let path = if let Some(scheme_pos) = before_qf.find("://") {
        let after = scheme_pos + 3;
        match before_qf[after..].find('/') {
            Some(rel) => &before_qf[after + rel..],
            None => return Vec::new(),
        }
    } else {
        before_qf
    };
    let mut out: Vec<KeyValueItem> = Vec::new();
    let mut push_unique = |name: &str| {
        if !name.is_empty() && !out.iter().any(|p| p.key == name) {
            out.push(KeyValueItem {
                key: name.to_string(),
                value: String::new(),
                enabled: true,
            });
        }
    };
    for seg in path.split('/') {
        if let Some(rest) = seg.strip_prefix(':') {
            let ident_end = rest
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
                .unwrap_or(rest.len());
            if ident_end > 0 && !rest[..ident_end].chars().all(|c| c.is_ascii_digit()) {
                push_unique(&rest[..ident_end]);
            }
        }
        let bytes = seg.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'{' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'{' {
                    if let Some(rel) = seg[i + 2..].find("}}") {
                        i += rel + 4;
                        continue;
                    }
                } else if let Some(rel) = seg[i + 1..].find('}') {
                    let inner = seg[i + 1..i + 1 + rel].trim();
                    if !inner.is_empty() && !inner.contains('{') {
                        push_unique(inner);
                        i += rel + 2;
                        continue;
                    }
                }
            }
            i += 1;
        }
    }
    out
}

fn sq(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn mask_val(val: &str, mask_secrets: bool) -> String {
    if !mask_secrets || val.is_empty() {
        val.to_string()
    } else {
        REDACTED_VALUE.to_string()
    }
}

fn mask_param(key: &str, val: &str, mask_secrets: bool) -> String {
    if mask_secrets && is_sensitive_query_param(key) && !val.is_empty() {
        REDACTED_VALUE.to_string()
    } else {
        val.to_string()
    }
}

pub fn export_curl(req: &HttpRequestSpec, vars: &[EnvVariable], mask_secrets: bool) -> String {
    let resolved = interpolate_request(req, vars);
    let mut parts = vec!["curl".to_string()];
    if !resolved.verify_tls {
        parts.push("-k".into());
    }
    if !resolved.method.eq_ignore_ascii_case("GET") {
        parts.push("-X".into());
        parts.push(resolved.method.to_ascii_uppercase());
    }
    let safe_path_params: Vec<KeyValueItem> = resolved
        .path_params
        .iter()
        .map(|p| KeyValueItem {
            key: p.key.clone(),
            value: mask_param(&p.key, &p.value, mask_secrets),
            enabled: p.enabled,
        })
        .collect();
    let mut final_url = apply_path_params(&resolved.url, &safe_path_params);
    if mask_secrets {
        final_url = redact_url_query(&final_url);
    }

    let mut query_serializer = url::form_urlencoded::Serializer::new(String::new());
    let mut has_query = false;
    for p in resolved.params.iter().filter(|p| p.enabled && !p.key.is_empty()) {
        let val = mask_param(&p.key, &p.value, mask_secrets);
        query_serializer.append_pair(&p.key, &val);
        has_query = true;
    }
    if let AuthConfig::ApiKey { key, value, in_location } = &resolved.auth {
        if in_location == "query" && !key.trim().is_empty() {
            let val = mask_val(value, mask_secrets);
            query_serializer.append_pair(key.trim(), &val);
            has_query = true;
        }
    }
    if has_query {
        let sep = if final_url.contains('?') { '&' } else { '?' };
        final_url = format!("{final_url}{sep}{}", query_serializer.finish());
    }
    parts.push(sq(&final_url));

    for h in resolved.headers.iter().filter(|h| h.enabled && !h.key.is_empty()) {
        let val = if mask_secrets && is_sensitive_header(&h.key) {
            mask_val(&h.value, true)
        } else {
            h.value.clone()
        };
        parts.push("-H".into());
        parts.push(sq(&format!("{}: {}", h.key, val)));
    }
    match &resolved.auth {
        AuthConfig::None | AuthConfig::Inherit => {}
        AuthConfig::Bearer { token } if !token.is_empty() => {
            parts.push("-H".into());
            parts.push(sq(&format!("Authorization: Bearer {}", mask_val(token, mask_secrets))));
        }
        AuthConfig::Basic { username, password } => {
            let safe_user = if password.is_empty() {
                mask_val(username, mask_secrets)
            } else {
                username.clone()
            };
            parts.push("-u".into());
            parts.push(sq(&format!("{safe_user}:{}", mask_val(password, mask_secrets))));
        }
        AuthConfig::ApiKey { key, value, in_location }
            if in_location == "header" && !key.is_empty() =>
        {
            parts.push("-H".into());
            parts.push(sq(&format!("{key}: {}", mask_val(value, mask_secrets))));
        }
        AuthConfig::AwsSigV4 { access_key, secret_key, region, service, session_token } => {
            let reg = if region.trim().is_empty() { "us-east-1" } else { region.trim() };
            let svc = if service.trim().is_empty() { "execute-api" } else { service.trim() };
            parts.push("--aws-sigv4".into());
            parts.push(sq(&format!("aws:amz:{reg}:{svc}")));
            parts.push("--user".into());
            parts.push(sq(&format!("{access_key}:{}", mask_val(secret_key, mask_secrets))));
            if !session_token.trim().is_empty() {
                parts.push("-H".into());
                parts.push(sq(&format!(
                    "x-amz-security-token: {}",
                    mask_val(session_token, mask_secrets)
                )));
            }
        }
        AuthConfig::JwtBearer { header_prefix, in_location, .. } if in_location != "query" => {
            let pfx = if header_prefix.trim().is_empty() { "Bearer" } else { header_prefix.trim() };
            parts.push("-H".into());
            parts.push(sq(&format!("Authorization: {pfx} <JWT_SIGNED_AT_RUNTIME>")));
        }
        AuthConfig::Digest { username, password, .. } => {
            parts.push("--digest".into());
            parts.push("-u".into());
            parts.push(sq(&format!("{username}:{}", mask_val(password, mask_secrets))));
        }
        AuthConfig::Hawk { id, .. } => {
            parts.push("-H".into());
            parts.push(sq(&format!("Authorization: Hawk id=\"{id}\", mac=\"<SIGNED_AT_RUNTIME>\"")));
        }
        AuthConfig::Ntlm { username, password, domain, .. } => {
            let user = if domain.trim().is_empty() { username.clone() } else { format!("{}\\{username}", domain.trim()) };
            parts.push("--ntlm".into());
            parts.push("-u".into());
            parts.push(sq(&format!("{user}:{}", mask_val(password, mask_secrets))));
        }
        AuthConfig::OAuth1 { consumer_key, signature_method, .. } => {
            parts.push("-H".into());
            parts.push(sq(&format!("Authorization: OAuth oauth_consumer_key=\"{consumer_key}\", oauth_signature_method=\"{signature_method}\", oauth_signature=\"<SIGNED_AT_RUNTIME>\"")));
        }
        AuthConfig::AkamaiEdgeGrid { client_token, access_token, .. } => {
            parts.push("-H".into());
            parts.push(sq(&format!("Authorization: EG1-HMAC-SHA256 client_token={client_token};access_token={access_token};signature=<SIGNED_AT_RUNTIME>")));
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
            let mut ser = url::form_urlencoded::Serializer::new(String::new());
            let mut count = 0usize;
            for f in fields.iter().filter(|f| f.enabled && !f.key.is_empty()) {
                ser.append_pair(&f.key, &mask_param(&f.key, &f.value, mask_secrets));
                count += 1;
            }
            if count > 0 {
                parts.push("-d".into());
                parts.push(sq(&ser.finish()));
            }
        }
        BodyConfig::Multipart { fields } => {
            for f in fields.iter().filter(|f| f.enabled && !f.key.trim().is_empty()) {
                let mut spec = if f.field_type.eq_ignore_ascii_case("file") {
                    format!("{}=@{}", f.key, f.value)
                } else {
                    format!("{}={}", f.key, mask_param(&f.key, &f.value, mask_secrets))
                };
                if !f.content_type.trim().is_empty() {
                    spec.push_str(&format!(";type={}", f.content_type.trim()));
                }
                parts.push("-F".into());
                parts.push(sq(&spec));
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
