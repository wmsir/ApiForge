use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem};
use crate::workspace::yaml_store::sanitize_file_stem;

pub(crate) fn import_openapi_3(root: &Value) -> Result<CollectionFile, ApiForgeError> {
    let title = root
        .get("info")
        .and_then(|i| i.get("title"))
        .and_then(|t| t.as_str())
        .unwrap_or("Imported OpenAPI Spec")
        .to_string();
    let description = root
        .get("info")
        .and_then(|i| i.get("description"))
        .and_then(|d| d.as_str())
        .unwrap_or("")
        .to_string();
    let server_url = root
        .get("servers")
        .and_then(|s| s.as_array())
        .and_then(|arr| arr.first())
        .and_then(|s| s.get("url"))
        .and_then(|u| u.as_str())
        .unwrap_or("{{baseUrl}}")
        .trim_end_matches('/');

    let mut requests = Vec::new();
    let http_methods = ["get", "post", "put", "patch", "delete", "head", "options"];
    if let Some(paths) = root.get("paths").and_then(|p| p.as_object()) {
        for (path_key, path_item) in paths {
            let Some(obj) = path_item.as_object() else {
                continue;
            };
            let shared_params = obj.get("parameters").and_then(|p| p.as_array());
            for method_lc in http_methods {
                let Some(op) = obj.get(method_lc) else {
                    continue;
                };
                let summary = op
                    .get("summary")
                    .or_else(|| op.get("operationId"))
                    .and_then(|s| s.as_str())
                    .unwrap_or(path_key);
                let op_desc = op
                    .get("description")
                    .and_then(|d| d.as_str())
                    .unwrap_or("")
                    .to_string();
                let mut path_params = Vec::new();
                let mut params = Vec::new();
                let mut headers = vec![KeyValueItem {
                    key: "Accept".into(),
                    value: "application/json".into(),
                    enabled: true,
                }];
                let op_params = op.get("parameters").and_then(|p| p.as_array());
                for p in shared_params.into_iter().flatten().chain(op_params.into_iter().flatten()) {
                    let Some(k) = p.get("name").and_then(|n| n.as_str()) else {
                        continue;
                    };
                    let ex = p.get("example").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let kv = KeyValueItem { key: k.to_string(), value: ex, enabled: true };
                    match p.get("in").and_then(|i| i.as_str()) {
                        Some("path") => path_params.push(kv),
                        Some("query") => params.push(kv),
                        Some("header") => headers.push(kv),
                        _ => {}
                    }
                }
                let content = op.get("requestBody").and_then(|rb| rb.get("content"));
                let body = if content.and_then(|c| c.get("application/json")).is_some() {
                    BodyConfig::Json { content: "{\n  \n}".to_string() }
                } else if content.and_then(|c| c.get("multipart/form-data")).is_some() {
                    BodyConfig::Multipart { fields: Vec::new() }
                } else if content.and_then(|c| c.get("application/x-www-form-urlencoded")).is_some() {
                    BodyConfig::Form { fields: Vec::new() }
                } else {
                    BodyConfig::None
                };
                requests.push(HttpRequestSpec {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: summary.to_string(),
                    method: method_lc.to_ascii_uppercase(),
                    url: format!("{server_url}{path_key}"),
                    path_params,
                    params,
                    headers,
                    auth: AuthConfig::None,
                    body,
                    assertions: Vec::new(),
                    extractors: Vec::new(),
                    examples: Vec::new(),
                    timeout_ms: 15_000,
                    follow_redirects: true,
                    verify_tls: true,
                    use_cookie_jar: true,
                    description: op_desc,
                    pre_request_script: String::new(),
                    post_response_script: String::new(),
                    status_tag: String::new(),
                });
            }
        }
    }

    Ok(CollectionFile {
        id: uuid::Uuid::new_v4().to_string(),
        file_name: format!("{}.yaml", sanitize_file_stem(&title)),
        name: title,
        description,
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests,
    })
}
