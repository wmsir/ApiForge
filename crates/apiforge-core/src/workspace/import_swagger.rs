use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem, MultipartField,
};
use crate::workspace::yaml_store::sanitize_file_stem;

/// Imports a Swagger 2.0 specification (JSON or YAML) into a `CollectionFile`.
pub(crate) fn import_swagger_2(root: &Value) -> Result<CollectionFile, ApiForgeError> {
    let title = root
        .get("info")
        .and_then(|i| i.get("title"))
        .and_then(|t| t.as_str())
        .unwrap_or("Imported Swagger 2.0 Spec")
        .to_string();
    let description = root
        .get("info")
        .and_then(|i| i.get("description"))
        .and_then(|d| d.as_str())
        .unwrap_or("")
        .to_string();

    let scheme = root
        .get("schemes")
        .and_then(|s| s.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .unwrap_or("https");
    let host = root.get("host").and_then(|h| h.as_str()).unwrap_or("").trim();
    let base_path = root
        .get("basePath")
        .and_then(|b| b.as_str())
        .unwrap_or("")
        .trim_end_matches('/');
    let server_url = if host.is_empty() {
        format!("{{{{baseUrl}}}}{base_path}")
    } else {
        format!("{scheme}://{host}{base_path}")
    };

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
                let mut form_items: Vec<MultipartField> = Vec::new();
                let mut has_body_param = false;
                let mut has_file_param = false;

                let op_params = op.get("parameters").and_then(|p| p.as_array());
                for p in shared_params
                    .into_iter()
                    .flatten()
                    .chain(op_params.into_iter().flatten())
                {
                    let loc = p.get("in").and_then(|i| i.as_str()).unwrap_or("");
                    let name = p.get("name").and_then(|n| n.as_str()).unwrap_or("");
                    let default_val = p
                        .get("default")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    match loc {
                        "path" if !name.is_empty() => path_params.push(KeyValueItem {
                            key: name.to_string(),
                            value: default_val,
                            enabled: true,
                        }),
                        "query" if !name.is_empty() => params.push(KeyValueItem {
                            key: name.to_string(),
                            value: default_val,
                            enabled: true,
                        }),
                        "header" if !name.is_empty() => headers.push(KeyValueItem {
                            key: name.to_string(),
                            value: default_val,
                            enabled: true,
                        }),
                        "formData" if !name.is_empty() => {
                            let is_file = p.get("type").and_then(|t| t.as_str()) == Some("file");
                            if is_file {
                                has_file_param = true;
                            }
                            form_items.push(MultipartField {
                                key: name.to_string(),
                                value: default_val,
                                field_type: if is_file { "file".into() } else { "text".into() },
                                content_type: String::new(),
                                enabled: true,
                            });
                        }
                        "body" => has_body_param = true,
                        _ => {}
                    }
                }

                let consumes_multipart = op
                    .get("consumes")
                    .or_else(|| root.get("consumes"))
                    .and_then(|c| c.as_array())
                    .is_some_and(|arr| {
                        arr.iter()
                            .any(|v| v.as_str().is_some_and(|s| s.contains("multipart/form-data")))
                    });

                let body = if !form_items.is_empty() {
                    if has_file_param || consumes_multipart {
                        BodyConfig::Multipart { fields: form_items }
                    } else {
                        BodyConfig::Form {
                            fields: form_items
                                .into_iter()
                                .map(|f| KeyValueItem {
                                    key: f.key,
                                    value: f.value,
                                    enabled: f.enabled,
                                })
                                .collect(),
                        }
                    }
                } else if has_body_param {
                    BodyConfig::Json { content: "{\n  \n}".to_string() }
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
