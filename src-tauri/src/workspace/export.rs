use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, BodyConfig, CollectionFile, EnvVariable, ExportFormat, ExportSpecResult,
    HttpRequestSpec, KeyValueItem,
};
use crate::net::redact::{is_sensitive_header, REDACTED_VALUE};
use crate::workspace::export_openapi::export_openapi_30;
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

pub(crate) fn scrub_secret_env_values(input: &str, env_vars: &[EnvVariable]) -> String {
    let mut out = input.to_string();
    for v in env_vars {
        if v.secret && !v.value.is_empty() {
            out = out.replace(&v.value, REDACTED_VALUE);
        }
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

    if !col.requests.is_empty() {
        md.push_str("## Table of Contents\n\n");
        for (i, req) in col.requests.iter().enumerate() {
            md.push_str(&format!(
                "{}. `{}` **{}** — `{}`\n",
                i + 1,
                req.method.to_uppercase(),
                req.name,
                req.url
            ));
        }
        md.push('\n');
    }

    for (i, req) in col.requests.iter().enumerate() {
        md.push_str(&format!("---\n\n## {}. {}\n\n", i + 1, req.name));
        md.push_str(&format!("```http\n{} {}\n```\n\n", req.method.to_uppercase(), req.url));
        append_md_auth(&mut md, &req.auth, mask_secrets);
        append_md_kv(&mut md, "Query Parameters", &req.params, false);
        append_md_kv(&mut md, "Headers", &req.headers, mask_secrets);
        append_md_body(&mut md, &req.body);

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
    }
    md
}

fn append_md_auth(md: &mut String, auth: &AuthConfig, mask_secrets: bool) {
    match auth {
        AuthConfig::None => {}
        AuthConfig::Bearer { token } => {
            md.push_str(&format!(
                "**Auth**: Bearer Token (`{}`)\n\n",
                mask_value_if_needed(token, mask_secrets)
            ));
        }
        AuthConfig::Basic { username, password } => {
            md.push_str(&format!(
                "**Auth**: Basic (`{}` : `{}`)\n\n",
                username,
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
    }
}

fn append_md_kv(md: &mut String, title: &str, items: &[KeyValueItem], mask_secrets: bool) {
    let active: Vec<&KeyValueItem> = items
        .iter()
        .filter(|i| i.enabled && !i.key.trim().is_empty())
        .collect();
    if active.is_empty() {
        return;
    }
    md.push_str(&format!("### {title}\n\n| Key | Value |\n|-----|-------|\n"));
    for item in active {
        let val = mask_header_if_needed(item, mask_secrets).replace('|', "\\|");
        md.push_str(&format!("| `{}` | `{}` |\n", item.key, val));
    }
    md.push('\n');
}

fn append_md_body(md: &mut String, body: &BodyConfig) {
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
            append_md_kv(md, "Form Body (`application/x-www-form-urlencoded`)", fields, false);
        }
        BodyConfig::Graphql { query, variables } => {
            md.push_str(&format!(
                "### GraphQL Query\n\n```graphql\n{query}\n```\n\n```json\n{variables}\n```\n\n"
            ));
        }
    }
}

fn export_postman_v21(col: &CollectionFile, mask_secrets: bool) -> Result<String, ApiForgeError> {
    let items: Vec<Value> = col
        .requests
        .iter()
        .map(|req| build_postman_item(req, mask_secrets))
        .collect();

    let doc = json!({
        "info": {
            "_postman_id": col.id,
            "name": col.name,
            "description": col.description,
            "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
        },
        "item": items
    });
    Ok(serde_json::to_string_pretty(&doc)?)
}

fn build_postman_item(req: &HttpRequestSpec, mask_secrets: bool) -> Value {
    let headers: Vec<Value> = req
        .headers
        .iter()
        .filter(|h| !h.key.trim().is_empty())
        .map(|h| {
            json!({
                "key": h.key,
                "value": mask_header_if_needed(h, mask_secrets),
                "disabled": !h.enabled
            })
        })
        .collect();

    let query: Vec<Value> = req
        .params
        .iter()
        .filter(|p| !p.key.trim().is_empty())
        .map(|p| json!({ "key": p.key, "value": p.value, "disabled": !p.enabled }))
        .collect();

    let mut raw_url = req.url.clone();
    let enabled_q: Vec<String> = req
        .params
        .iter()
        .filter(|p| p.enabled && !p.key.trim().is_empty())
        .map(|p| format!("{}={}", p.key, p.value))
        .collect();
    if !enabled_q.is_empty() {
        let sep = if raw_url.contains('?') { '&' } else { '?' };
        raw_url = format!("{raw_url}{sep}{}", enabled_q.join("&"));
    }

    let mut request_obj = json!({
        "method": req.method.to_uppercase(),
        "header": headers,
        "url": { "raw": raw_url, "query": query }
    });

    if let Some(auth_val) = build_postman_auth(&req.auth, mask_secrets) {
        request_obj["auth"] = auth_val;
    }
    if let Some(body_val) = build_postman_body(&req.body) {
        request_obj["body"] = body_val;
    }

    json!({
        "name": req.name,
        "request": request_obj
    })
}

fn build_postman_auth(auth: &AuthConfig, mask_secrets: bool) -> Option<Value> {
    match auth {
        AuthConfig::None => None,
        AuthConfig::Bearer { token } => Some(json!({
            "type": "bearer",
            "bearer": [{ "key": "token", "value": mask_value_if_needed(token, mask_secrets), "type": "string" }]
        })),
        AuthConfig::Basic { username, password } => Some(json!({
            "type": "basic",
            "basic": [
                { "key": "username", "value": username, "type": "string" },
                { "key": "password", "value": mask_value_if_needed(password, mask_secrets), "type": "string" }
            ]
        })),
        AuthConfig::ApiKey { key, value, in_location } => Some(json!({
            "type": "apikey",
            "apikey": [
                { "key": "key", "value": key, "type": "string" },
                { "key": "value", "value": mask_value_if_needed(value, mask_secrets), "type": "string" },
                { "key": "in", "value": in_location, "type": "string" }
            ]
        })),
    }
}

fn build_postman_body(body: &BodyConfig) -> Option<Value> {
    match body {
        BodyConfig::None => None,
        BodyConfig::Json { content } => Some(json!({
            "mode": "raw",
            "raw": content,
            "options": { "raw": { "language": "json" } }
        })),
        BodyConfig::Raw { content, .. } => Some(json!({
            "mode": "raw",
            "raw": content,
            "options": { "raw": { "language": "text" } }
        })),
        BodyConfig::Form { fields } => Some(json!({
            "mode": "urlencoded",
            "urlencoded": fields.iter().map(|f| json!({
                "key": f.key, "value": f.value, "disabled": !f.enabled
            })).collect::<Vec<_>>()
        })),
        BodyConfig::Graphql { query, variables } => Some(json!({
            "mode": "graphql",
            "graphql": { "query": query, "variables": variables }
        })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ExtractorSource, ResponseExtractor};
    use crate::workspace::import::import_api_spec;

    fn sample_collection() -> CollectionFile {
        CollectionFile {
            id: "col-demo".into(),
            name: "Payments API".into(),
            file_name: "payments-api.yaml".into(),
            description: "Payment endpoints".into(),
            requests: vec![HttpRequestSpec {
                id: "r1".into(),
                name: "Create Charge".into(),
                method: "POST".into(),
                url: "https://api.pay.test/v1/charges".into(),
                params: vec![KeyValueItem { key: "currency".into(), value: "usd".into(), enabled: true }],
                headers: vec![
                    KeyValueItem { key: "Authorization".into(), value: "Bearer raw-live-secret".into(), enabled: true },
                    KeyValueItem { key: "X-Api-Key".into(), value: "ak-secret-42".into(), enabled: true },
                    KeyValueItem { key: "Accept".into(), value: "application/json".into(), enabled: true },
                ],
                auth: AuthConfig::Bearer { token: "bearer-raw-secret".into() },
                body: BodyConfig::Json { content: r#"{"amount":100,"capture":true}"#.into() },
                assertions: vec![],
                extractors: vec![ResponseExtractor {
                    id: "ex1".into(), enabled: true, name: "Charge ID".into(),
                    source: ExtractorSource::JsonPath, expression: "$.id".into(),
                    target_var: "charge_id".into(), secret: false,
                }],
                timeout_ms: 15_000,
                follow_redirects: true,
            }],
        }
    }

    #[test]
    fn exports_markdown_postman_and_openapi_with_secret_redaction() {
        let col = sample_collection();
        let envs = vec![EnvVariable {
            key: "envSecret".into(), value: "ak-secret-42".into(), secret: true, enabled: true,
        }];

        let md = export_collection(&col, &envs, ExportFormat::Markdown, true).expect("md");
        assert!(md.content.contains("# Payments API"));
        assert!(md.content.contains("Variable Extractors"));
        assert!(!md.content.contains("raw-live-secret"));
        assert!(!md.content.contains("bearer-raw-secret"));
        assert!(!md.content.contains("ak-secret-42"));

        let pm = export_collection(&col, &envs, ExportFormat::PostmanV21, true).expect("postman");
        assert!(!pm.content.contains("raw-live-secret"));
        assert!(!pm.content.contains("bearer-raw-secret"));
        let reimported = import_api_spec(&pm.content).expect("roundtrip postman");
        assert_eq!(reimported.requests.len(), 1);
        assert_eq!(reimported.requests[0].method, "POST");

        let oapi = export_collection(&col, &envs, ExportFormat::OpenApi30, true).expect("openapi");
        assert!(oapi.content.contains("openapi: 3.0.3"));
        assert!(oapi.content.contains("/v1/charges"));
        assert!(!oapi.content.contains("raw-live-secret"));
        let reimported_oapi = import_api_spec(&oapi.content).expect("roundtrip openapi");
        assert_eq!(reimported_oapi.requests.len(), 1);
    }
}
