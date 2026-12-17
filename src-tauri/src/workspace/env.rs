use std::collections::HashMap;

use crate::models::{AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, KeyValueItem};

pub const SECRET_MASK: &str = "••••••••";

/// Interpolates `{{variable}}` placeholders using enabled environment variables.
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
            if let Some(val) = map.get(key) {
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

/// Masks any occurrence of `secret: true` variable values inside logs or exports.
pub fn redact_secrets_in_text(input: &str, vars: &[EnvVariable]) -> String {
    let mut out = input.to_string();
    for var in vars {
        if var.enabled && var.secret && !var.value.is_empty() {
            out = out.replace(&var.value, SECRET_MASK);
        }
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
        AuthConfig::Bearer { token } => AuthConfig::Bearer {
            token: interpolate_text(token, vars),
        },
        AuthConfig::Basic { username, password } => AuthConfig::Basic {
            username: interpolate_text(username, vars),
            password: interpolate_text(password, vars),
        },
        AuthConfig::ApiKey {
            key,
            value,
            in_location,
        } => AuthConfig::ApiKey {
            key: interpolate_text(key, vars),
            value: interpolate_text(value, vars),
            in_location: in_location.clone(),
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
        BodyConfig::Graphql { query, variables } => BodyConfig::Graphql {
            query: interpolate_text(query, vars),
            variables: interpolate_text(variables, vars),
        },
    };

    HttpRequestSpec {
        id: req.id.clone(),
        name: req.name.clone(),
        method: req.method.clone(),
        url: interpolate_text(&req.url, vars),
        params: interpolate_kv(&req.params, vars),
        headers: interpolate_kv(&req.headers, vars),
        auth,
        body,
        assertions: req.assertions.clone(),
        timeout_ms: req.timeout_ms,
        follow_redirects: req.follow_redirects,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interpolates_variables_and_preserves_unknown() {
        let vars = vec![
            EnvVariable {
                key: "baseUrl".into(),
                value: "https://api.example.com".into(),
                secret: false,
                enabled: true,
            },
            EnvVariable {
                key: "token".into(),
                value: "sk-live-9999".into(),
                secret: true,
                enabled: true,
            },
            EnvVariable {
                key: "disabledVar".into(),
                value: "nope".into(),
                secret: false,
                enabled: false,
            },
        ];
        assert_eq!(
            interpolate_text("{{ baseUrl }}/v1/users?k={{unknown}}&d={{disabledVar}}", &vars),
            "https://api.example.com/v1/users?k={{unknown}}&d={{disabledVar}}"
        );
        let leaked = "Authorization: Bearer sk-live-9999";
        assert_eq!(
            redact_secrets_in_text(leaked, &vars),
            format!("Authorization: Bearer {SECRET_MASK}")
        );
        let exported = redact_env_for_export(&vars);
        assert_eq!(exported[1].value, SECRET_MASK);
        assert_eq!(exported[0].value, "https://api.example.com");
    }
}
