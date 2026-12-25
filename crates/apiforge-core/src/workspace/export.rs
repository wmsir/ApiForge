use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, BodyConfig, CollectionFile, EnvVariable, ExportFormat, ExportSpecResult,
    KeyValueItem,
};
use crate::net::redact::{
    is_sensitive_header, is_sensitive_query_param, redact_url_query, REDACTED_VALUE,
};
use crate::workspace::export_http_file::export_http_file;
use crate::workspace::export_openapi::export_openapi_30;
use crate::workspace::export_postman::export_postman_v21;
use crate::workspace::yaml_store::sanitize_file_stem;

pub(crate) fn is_template_placeholder(val: &str) -> bool {
    let t = val.trim();
    t.starts_with("{{") && t.ends_with("}}") && t.len() > 4 && !t[2..t.len() - 2].contains("}}")
}

pub(crate) fn mask_value_if_needed(val: &str, mask_secrets: bool) -> String {
    if !mask_secrets || val.trim().is_empty() || is_template_placeholder(val) {
        val.to_string()
    } else {
        REDACTED_VALUE.to_string()
    }
}

pub(crate) fn mask_header_if_needed(h: &KeyValueItem, mask_secrets: bool) -> String {
    if mask_secrets && is_sensitive_header(&h.key) {
        mask_value_if_needed(&h.value, true)
    } else {
        h.value.clone()
    }
}

pub(crate) fn mask_param_if_needed(key: &str, value: &str, mask_secrets: bool) -> String {
    if mask_secrets && is_sensitive_query_param(key) {
        mask_value_if_needed(value, true)
    } else {
        value.to_string()
    }
}

pub(crate) fn mask_url_if_needed(raw_url: &str, mask_secrets: bool) -> String {
    if !mask_secrets {
        return raw_url.to_string();
    }
    redact_url_query(raw_url)
}

pub(crate) fn scrub_secret_env_values(input: &str, env_vars: &[EnvVariable]) -> String {
    let mut secrets: Vec<&str> = env_vars
        .iter()
        .filter(|v| v.secret && !v.value.is_empty())
        .map(|v| v.value.as_str())
        .collect();
    secrets.sort_by_key(|a| std::cmp::Reverse(a.len()));
    let mut out = input.to_string();
    for secret in secrets {
        out = out.replace(secret, REDACTED_VALUE);
    }
    out
}

pub fn export_collection(
    collection: &CollectionFile,
    env_vars: &[EnvVariable],
    format: ExportFormat,
    mask_secrets: bool,
) -> Result<ExportSpecResult, ApiForgeError> {
    let stem = sanitize_file_stem(&collection.name);
    let (raw, suggested_filename, mime_type) = match format {
        ExportFormat::Markdown => (
            export_markdown(collection, mask_secrets),
            format!("{stem}.md"),
            "text/markdown".to_string(),
        ),
        ExportFormat::PostmanV21 => (
            export_postman_v21(collection, mask_secrets)?,
            format!("{stem}.postman_collection.json"),
            "application/json".to_string(),
        ),
        ExportFormat::OpenApi30 => (
            export_openapi_30(collection, mask_secrets)?,
            format!("{stem}.openapi.yaml"),
            "application/yaml".to_string(),
        ),
        ExportFormat::HttpFile => (
            export_http_file(collection, mask_secrets),
            format!("{stem}.http"),
            "text/plain".to_string(),
        ),
    };

    let content = if mask_secrets {
        scrub_secret_env_values(&raw, env_vars)
    } else {
        raw
    };

    Ok(ExportSpecResult {
        format,
        suggested_filename,
        mime_type,
        content,
    })
}

fn export_markdown(col: &CollectionFile, mask_secrets: bool) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", col.name));
    if !col.description.trim().is_empty() {
        md.push_str(&format!("{}\n\n", col.description.trim()));
    }
    md.push_str(&format!(
        "> Exported by **ApiForge** · {} endpoint(s)\n\n",
        col.requests.len()
    ));
    append_md_auth(&mut md, &col.auth, mask_secrets);
    append_md_kv(&mut md, "Collection Headers", &col.headers, mask_secrets, true);

    if !col.requests.is_empty() {
        md.push_str("## Table of Contents\n\n");
        for (i, req) in col.requests.iter().enumerate() {
            md.push_str(&format!(
                "{}. `{}` **{}** — `{}`\n",
                i + 1,
                req.method.to_uppercase(),
                req.name,
                mask_url_if_needed(&req.url, mask_secrets)
            ));
        }
        md.push('\n');
    }

    for (i, req) in col.requests.iter().enumerate() {
        md.push_str(&format!("---\n\n## {}. {}\n\n", i + 1, req.name));
        if !req.description.trim().is_empty() {
            md.push_str(&format!("{}\n\n", req.description.trim()));
        }
        md.push_str(&format!(
            "```http\n{} {}\n```\n\n",
            req.method.to_uppercase(),
            mask_url_if_needed(&req.url, mask_secrets)
        ));
        append_md_auth(&mut md, &req.auth, mask_secrets);
        append_md_kv(&mut md, "Path Parameters", &req.path_params, mask_secrets, false);
        append_md_kv(&mut md, "Query Parameters", &req.params, mask_secrets, false);
        append_md_kv(&mut md, "Headers", &req.headers, mask_secrets, true);
        append_md_body(&mut md, &req.body, mask_secrets);

        if !req.assertions.is_empty() {
            md.push_str("### Assertions\n\n| Kind | Target | Expected | Enabled |\n|------|--------|----------|---------|\n");
            for a in &req.assertions {
                md.push_str(&format!(
                    "| `{:?}` | `{}` | `{}` | {} |\n",
                    a.kind,
                    a.target,
                    a.expected,
                    if a.enabled { "yes" } else { "no" }
                ));
            }
            md.push('\n');
        }
        if !req.extractors.is_empty() {
            md.push_str("### Variable Extractors\n\n| Source | Expression | Target Variable | Secret |\n|--------|------------|-----------------|--------|\n");
            for ex in &req.extractors {
                md.push_str(&format!(
                    "| `{:?}` | `{}` | `{{{{{}}}}}` | {} |\n",
                    ex.source,
                    ex.expression,
                    ex.target_var,
                    if ex.secret { "yes" } else { "no" }
                ));
            }
            md.push('\n');
        }
        if !req.examples.is_empty() {
            md.push_str("### Saved Response Examples\n\n");
            for ex in &req.examples {
                md.push_str(&format!("#### {} (`HTTP {}`)\n\n", ex.name, ex.status));
                if !ex.body.trim().is_empty() {
                    let lang = if ex.content_type.contains("json") { "json" } else { "" };
                    md.push_str(&format!("```{lang}\n{}\n```\n\n", ex.body.trim()));
                }
            }
        }
    }
    md
}

fn append_md_auth(md: &mut String, auth: &AuthConfig, mask_secrets: bool) {
    match auth {
        AuthConfig::None => {}
        AuthConfig::Inherit => {
            md.push_str("**Auth**: Inherit from collection\n\n");
        }
        AuthConfig::Bearer { token } => {
            md.push_str(&format!(
                "**Auth**: Bearer Token (`{}`)\n\n",
                mask_value_if_needed(token, mask_secrets)
            ));
        }
        AuthConfig::Basic { username, password } => {
            let safe_user = if password.is_empty() {
                mask_value_if_needed(username, mask_secrets)
            } else {
                username.clone()
            };
            md.push_str(&format!(
                "**Auth**: Basic (`{}` : `{}`)\n\n",
                safe_user,
                mask_value_if_needed(password, mask_secrets)
            ));
        }
        AuthConfig::ApiKey { key, value, in_location } => {
            md.push_str(&format!(
                "**Auth**: API Key `{}` in `{}` (`{}`)\n\n",
                key,
                in_location,
                mask_value_if_needed(value, mask_secrets)
            ));
        }
        AuthConfig::AwsSigV4 { region, service, .. } => {
            md.push_str(&format!(
                "**Auth**: AWS Signature v4 (`{}` / `{}`)\n\n",
                region, service
            ));
        }
        AuthConfig::JwtBearer { algorithm, in_location, .. } => {
            md.push_str(&format!("**Auth**: JWT Bearer (`{algorithm}` in `{in_location}`)\n\n"));
        }
        AuthConfig::Digest { username, algorithm, .. } => {
            md.push_str(&format!("**Auth**: Digest `{algorithm}` (`{username}`)\n\n"));
        }
        AuthConfig::Hawk { id, algorithm, .. } => {
            md.push_str(&format!("**Auth**: Hawk `{algorithm}` (`{id}`)\n\n"));
        }
        AuthConfig::Ntlm { username, domain, .. } => {
            md.push_str(&format!("**Auth**: NTLM (`{domain}\\{username}`)\n\n"));
        }
        AuthConfig::OAuth1 { consumer_key, signature_method, .. } => {
            md.push_str(&format!("**Auth**: OAuth 1.0a `{signature_method}` (`{consumer_key}`)\n\n"));
        }
        AuthConfig::AkamaiEdgeGrid { client_token, .. } => {
            md.push_str(&format!("**Auth**: Akamai EdgeGrid (`{client_token}`)\n\n"));
        }
    }
}

fn append_md_kv(
    md: &mut String,
    title: &str,
    items: &[KeyValueItem],
    mask_secrets: bool,
    is_header: bool,
) {
    let active: Vec<&KeyValueItem> = items
        .iter()
        .filter(|i| i.enabled && !i.key.trim().is_empty())
        .collect();
    if active.is_empty() {
        return;
    }
    md.push_str(&format!("### {title}\n\n| Key | Value |\n|-----|-------|\n"));
    for item in active {
        let masked = if is_header {
            mask_header_if_needed(item, mask_secrets)
        } else {
            mask_param_if_needed(&item.key, &item.value, mask_secrets)
        };
        let val = masked.replace('|', "\\|");
        md.push_str(&format!("| `{}` | `{}` |\n", item.key, val));
    }
    md.push('\n');
}

fn append_md_body(md: &mut String, body: &BodyConfig, mask_secrets: bool) {
    match body {
        BodyConfig::None => {}
        BodyConfig::Json { content } => {
            md.push_str("### Request Body (`application/json`)\n\n```json\n");
            md.push_str(content);
            md.push_str("\n```\n\n");
        }
        BodyConfig::Raw { content, content_type } => {
            md.push_str(&format!("### Request Body (`{content_type}`)\n\n```\n{content}\n```\n\n"));
        }
        BodyConfig::Form { fields } => {
            append_md_kv(
                md,
                "Form Body (`application/x-www-form-urlencoded`)",
                fields,
                mask_secrets,
                false,
            );
        }
        BodyConfig::Multipart { fields } => {
            let active: Vec<_> = fields
                .iter()
                .filter(|f| f.enabled && !f.key.trim().is_empty())
                .collect();
            if !active.is_empty() {
                md.push_str("### Multipart Body (`multipart/form-data`)\n\n| Key | Type | Value | Content-Type |\n|-----|------|-------|--------------|\n");
                for f in active {
                    let raw_val = if f.field_type.eq_ignore_ascii_case("file") {
                        f.value.clone()
                    } else {
                        mask_param_if_needed(&f.key, &f.value, mask_secrets)
                    };
                    let val = raw_val.replace('|', "\\|");
                    md.push_str(&format!(
                        "| `{}` | `{}` | `{}` | `{}` |\n",
                        f.key, f.field_type, val, f.content_type
                    ));
                }
                md.push('\n');
            }
        }
        BodyConfig::Graphql { query, variables } => {
            md.push_str(&format!(
                "### GraphQL Query\n\n```graphql\n{query}\n```\n\n```json\n{variables}\n```\n\n"
            ));
        }
    }
}

#[cfg(test)]
#[path = "export_tests.rs"]
mod tests;
