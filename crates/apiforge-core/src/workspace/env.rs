use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::models::{
    AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, KeyValueItem, MultipartField,
};

pub const SECRET_MASK: &str = "••••••••";

/// Formats Unix seconds as an ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`).
fn format_iso_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;

    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

/// Evaluates built-in dynamic `{{$...}}` tokens freshly on every occurrence.
pub fn resolve_dynamic_var(key: &str) -> Option<String> {
    if !key.starts_with('$') {
        return None;
    }
    match key {
        "$uuid" | "$guid" => Some(uuid::Uuid::new_v4().to_string()),
        "$timestamp" => {
            let secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some(secs.to_string())
        }
        "$timestampMs" => {
            let ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            Some(ms.to_string())
        }
        "$isoTimestamp" => {
            let secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            Some(format_iso_utc(secs))
        }
        "$randomInt" => {
            let b = *uuid::Uuid::new_v4().as_bytes();
            let raw = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            let val = 1000 + (raw % 999_000);
            Some(val.to_string())
        }
        "$randomString" => {
            const ALNUM: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
            let bytes = *uuid::Uuid::new_v4().as_bytes();
            let s: String = bytes[..12]
                .iter()
                .map(|&b| ALNUM[(b as usize) % ALNUM.len()] as char)
                .collect();
            Some(s)
        }
        "$randomHex" => {
            let bytes = *uuid::Uuid::new_v4().as_bytes();
            let hex: String = bytes[..8].iter().map(|b| format!("{b:02x}")).collect();
            Some(hex)
        }
        "$randomEmail" => {
            const LOWER: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
            let bytes = *uuid::Uuid::new_v4().as_bytes();
            let suffix: String = bytes[..8]
                .iter()
                .map(|&b| LOWER[(b as usize) % LOWER.len()] as char)
                .collect();
            Some(format!("user_{suffix}@example.test"))
        }
        _ => None,
    }
}

/// Interpolates `{{variable}}` and dynamic `{{$builtin}}` placeholders.
pub fn interpolate_text(input: &str, vars: &[EnvVariable]) -> String {
    if !input.contains("{{") {
        return input.to_string();
    }
    let map: HashMap<&str, &str> = vars
        .iter()
        .filter(|v| v.enabled && !v.key.trim().is_empty())
        .map(|v| (v.key.trim(), v.value.as_str()))
        .collect();

    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        if let Some(end) = after_open.find("}}") {
            let key = after_open[..end].trim();
            if let Some(dyn_val) = resolve_dynamic_var(key) {
                out.push_str(&dyn_val);
            } else if let Some(val) = map.get(key) {
                out.push_str(val);
            } else {
                out.push_str("{{");
                out.push_str(&after_open[..end]);
                out.push_str("}}");
            }
            rest = &after_open[end + 2..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

/// Masks any occurrence of `secret: true` variable values inside logs or exports (longest-first).
pub fn redact_secrets_in_text(input: &str, vars: &[EnvVariable]) -> String {
    let mut secrets: Vec<&str> = vars
        .iter()
        .filter(|v| v.enabled && v.secret && !v.value.is_empty())
        .map(|v| v.value.as_str())
        .collect();
    if secrets.is_empty() {
        return input.to_string();
    }
    secrets.sort_by_key(|a| std::cmp::Reverse(a.len()));
    let mut out = input.to_string();
    for secret in secrets {
        out = out.replace(secret, SECRET_MASK);
    }
    out
}

/// Returns a copy of `vars` where `secret: true` values are masked for safe export/logging.
pub fn redact_env_for_export(vars: &[EnvVariable]) -> Vec<EnvVariable> {
    vars.iter()
        .map(|v| EnvVariable {
            key: v.key.clone(),
            value: if v.secret && !v.value.is_empty() {
                SECRET_MASK.to_string()
            } else {
                v.value.clone()
            },
            secret: v.secret,
            enabled: v.enabled,
        })
        .collect()
}

fn interpolate_kv(items: &[KeyValueItem], vars: &[EnvVariable]) -> Vec<KeyValueItem> {
    items
        .iter()
        .map(|item| KeyValueItem {
            key: interpolate_text(&item.key, vars),
            value: interpolate_text(&item.value, vars),
            enabled: item.enabled,
        })
        .collect()
}

pub fn interpolate_request(req: &HttpRequestSpec, vars: &[EnvVariable]) -> HttpRequestSpec {
    let auth = match &req.auth {
        AuthConfig::None => AuthConfig::None,
        AuthConfig::Inherit => AuthConfig::Inherit,
        AuthConfig::Bearer { token } => AuthConfig::Bearer { token: interpolate_text(token, vars) },
        AuthConfig::Basic { username, password } => AuthConfig::Basic {
            username: interpolate_text(username, vars),
            password: interpolate_text(password, vars),
        },
        AuthConfig::ApiKey { key, value, in_location } => AuthConfig::ApiKey {
            key: interpolate_text(key, vars),
            value: interpolate_text(value, vars),
            in_location: in_location.clone(),
        },
        AuthConfig::AwsSigV4 { access_key, secret_key, region, service, session_token } => AuthConfig::AwsSigV4 {
            access_key: interpolate_text(access_key, vars),
            secret_key: interpolate_text(secret_key, vars),
            region: interpolate_text(region, vars),
            service: interpolate_text(service, vars),
            session_token: interpolate_text(session_token, vars),
        },
        AuthConfig::JwtBearer { secret, algorithm, payload, header_prefix, in_location, query_param } => AuthConfig::JwtBearer {
            secret: interpolate_text(secret, vars),
            algorithm: algorithm.clone(),
            payload: interpolate_text(payload, vars),
            header_prefix: header_prefix.clone(),
            in_location: in_location.clone(),
            query_param: interpolate_text(query_param, vars),
        },
        AuthConfig::Digest { username, password, realm, algorithm } => AuthConfig::Digest {
            username: interpolate_text(username, vars), password: interpolate_text(password, vars),
            realm: interpolate_text(realm, vars), algorithm: algorithm.clone(),
        },
        AuthConfig::Hawk { id, key, algorithm, ext } => AuthConfig::Hawk {
            id: interpolate_text(id, vars), key: interpolate_text(key, vars),
            algorithm: algorithm.clone(), ext: interpolate_text(ext, vars),
        },
        AuthConfig::Ntlm { username, password, domain, workstation } => AuthConfig::Ntlm {
            username: interpolate_text(username, vars), password: interpolate_text(password, vars),
            domain: interpolate_text(domain, vars), workstation: interpolate_text(workstation, vars),
        },
        AuthConfig::OAuth1 { consumer_key, consumer_secret, token, token_secret, signature_method, realm } => AuthConfig::OAuth1 {
            consumer_key: interpolate_text(consumer_key, vars), consumer_secret: interpolate_text(consumer_secret, vars),
            token: interpolate_text(token, vars), token_secret: interpolate_text(token_secret, vars),
            signature_method: signature_method.clone(), realm: interpolate_text(realm, vars),
        },
        AuthConfig::AkamaiEdgeGrid { client_token, client_secret, access_token, headers_to_sign } => AuthConfig::AkamaiEdgeGrid {
            client_token: interpolate_text(client_token, vars), client_secret: interpolate_text(client_secret, vars),
            access_token: interpolate_text(access_token, vars), headers_to_sign: interpolate_text(headers_to_sign, vars),
        },
    };

    let body = match &req.body {
        BodyConfig::None => BodyConfig::None,
        BodyConfig::Json { content } => BodyConfig::Json {
            content: interpolate_text(content, vars),
        },
        BodyConfig::Raw {
            content,
            content_type,
        } => BodyConfig::Raw {
            content: interpolate_text(content, vars),
            content_type: interpolate_text(content_type, vars),
        },
        BodyConfig::Form { fields } => BodyConfig::Form {
            fields: interpolate_kv(fields, vars),
        },
        BodyConfig::Multipart { fields } => BodyConfig::Multipart {
            fields: fields
                .iter()
                .map(|f| MultipartField {
                    key: interpolate_text(&f.key, vars),
                    value: interpolate_text(&f.value, vars),
                    field_type: f.field_type.clone(),
                    content_type: interpolate_text(&f.content_type, vars),
                    enabled: f.enabled,
                })
                .collect(),
        },
        BodyConfig::Graphql { query, variables } => BodyConfig::Graphql {
            query: interpolate_text(query, vars),
            variables: interpolate_text(variables, vars),
        },
    };

    HttpRequestSpec {
        id: req.id.clone(), name: req.name.clone(), method: req.method.clone(),
        url: interpolate_text(&req.url, vars), path_params: interpolate_kv(&req.path_params, vars),
        params: interpolate_kv(&req.params, vars), headers: interpolate_kv(&req.headers, vars),
        auth, body, assertions: req.assertions.clone(), extractors: req.extractors.clone(),
        examples: req.examples.clone(), timeout_ms: req.timeout_ms, follow_redirects: req.follow_redirects,
        verify_tls: req.verify_tls, use_cookie_jar: req.use_cookie_jar, description: req.description.clone(),
        pre_request_script: req.pre_request_script.clone(), post_response_script: req.post_response_script.clone(),
        status_tag: req.status_tag.clone(),
    }
}

/// Returns `true` if `input` contains a dynamic built-in `{{$...}}` placeholder.
pub fn text_has_dynamic_var(input: &str) -> bool {
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find("}}") else {
            break;
        };
        if after_open[..end].trim().starts_with('$') {
            return true;
        }
        rest = &after_open[end + 2..];
    }
    false
}

/// Returns `true` if any active field of `req` references a dynamic `{{$...}}` variable.
pub fn request_has_dynamic_vars(req: &HttpRequestSpec) -> bool {
    let kv_dynamic = |items: &[KeyValueItem]| {
        items
            .iter()
            .filter(|i| i.enabled)
            .any(|i| text_has_dynamic_var(&i.key) || text_has_dynamic_var(&i.value))
    };
    if text_has_dynamic_var(&req.url)
        || kv_dynamic(&req.path_params)
        || kv_dynamic(&req.params)
        || kv_dynamic(&req.headers)
    {
        return true;
    }
    let auth_dyn = match &req.auth {
        AuthConfig::None | AuthConfig::Inherit => false,
        AuthConfig::Bearer { token } => text_has_dynamic_var(token),
        AuthConfig::Basic { username, password } => text_has_dynamic_var(username) || text_has_dynamic_var(password),
        AuthConfig::ApiKey { key, value, .. } => text_has_dynamic_var(key) || text_has_dynamic_var(value),
        AuthConfig::AwsSigV4 { access_key, secret_key, region, service, session_token } => {
            text_has_dynamic_var(access_key) || text_has_dynamic_var(secret_key)
                || text_has_dynamic_var(region) || text_has_dynamic_var(service)
                || text_has_dynamic_var(session_token)
        }
        AuthConfig::JwtBearer { secret, payload, query_param, .. } => {
            text_has_dynamic_var(secret) || text_has_dynamic_var(payload) || text_has_dynamic_var(query_param)
        }
        AuthConfig::Digest { username, password, realm, .. } => {
            text_has_dynamic_var(username) || text_has_dynamic_var(password) || text_has_dynamic_var(realm)
        }
        AuthConfig::Hawk { id, key, ext, .. } => {
            text_has_dynamic_var(id) || text_has_dynamic_var(key) || text_has_dynamic_var(ext)
        }
        AuthConfig::Ntlm { username, password, domain, workstation } => {
            text_has_dynamic_var(username) || text_has_dynamic_var(password) || text_has_dynamic_var(domain) || text_has_dynamic_var(workstation)
        }
        AuthConfig::OAuth1 { consumer_key, consumer_secret, token, token_secret, realm, .. } => {
            text_has_dynamic_var(consumer_key) || text_has_dynamic_var(consumer_secret)
                || text_has_dynamic_var(token) || text_has_dynamic_var(token_secret) || text_has_dynamic_var(realm)
        }
        AuthConfig::AkamaiEdgeGrid { client_token, client_secret, access_token, headers_to_sign } => {
            text_has_dynamic_var(client_token) || text_has_dynamic_var(client_secret) || text_has_dynamic_var(access_token) || text_has_dynamic_var(headers_to_sign)
        }
    };
    if auth_dyn { return true; }
    match &req.body {
        BodyConfig::None => false,
        BodyConfig::Json { content } => text_has_dynamic_var(content),
        BodyConfig::Raw { content, content_type } => text_has_dynamic_var(content) || text_has_dynamic_var(content_type),
        BodyConfig::Form { fields } => kv_dynamic(fields),
        BodyConfig::Multipart { fields } => fields.iter().filter(|f| f.enabled).any(|f| {
            text_has_dynamic_var(&f.key) || text_has_dynamic_var(&f.value) || text_has_dynamic_var(&f.content_type)
        }),
        BodyConfig::Graphql { query, variables } => text_has_dynamic_var(query) || text_has_dynamic_var(variables),
    }
}

#[cfg(test)]
#[path = "env_tests.rs"]
mod tests;
