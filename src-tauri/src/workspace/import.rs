use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem};
use crate::workspace::yaml_store::sanitize_file_stem;

/// Auto-detects Postman v2.1 JSON or OpenAPI 3.0 (JSON/YAML) and converts to a `CollectionFile`.
pub fn import_api_spec(raw: &str) -> Result<CollectionFile, ApiForgeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("spec input is empty".into()));
    }
    let val: Value = serde_json::from_str(trimmed)
        .or_else(|_| serde_yaml::from_str(trimmed))
        .map_err(|e| ApiForgeError::InvalidInput(format!("not valid JSON or YAML: {e}")))?;

    if val.get("info").and_then(|i| i.get("_postman_id")).is_some()
        || val.get("item").and_then(|i| i.as_array()).is_some()
    {
        return import_postman_v21(&val);
    }
    if val.get("openapi").is_some() || val.get("paths").is_some() {
        return import_openapi_3(&val);
    }
    Err(ApiForgeError::InvalidInput(
        "unrecognized spec format (expected Postman v2.1 or OpenAPI 3.0)".into(),
    ))
}

fn import_postman_v21(root: &Value) -> Result<CollectionFile, ApiForgeError> {
    let name = root
        .get("info")
        .and_then(|i| i.get("name"))
        .and_then(|n| n.as_str())
        .unwrap_or("Imported Postman Collection")
        .to_string();
    let description = root
        .get("info")
        .and_then(|i| i.get("description"))
        .and_then(|d| d.as_str())
        .unwrap_or("")
        .to_string();
    let mut requests = Vec::new();
    if let Some(items) = root.get("item").and_then(|i| i.as_array()) {
        collect_postman_items(items, "", &mut requests);
    }
    Ok(CollectionFile {
        id: uuid::Uuid::new_v4().to_string(),
        file_name: format!("{}.yaml", sanitize_file_stem(&name)),
        name,
        description,
        requests,
    })
}

fn collect_postman_items(items: &[Value], prefix: &str, out: &mut Vec<HttpRequestSpec>) {
    for item in items {
        let item_name = item.get("name").and_then(|n| n.as_str()).unwrap_or("Request");
        let full_name = if prefix.is_empty() {
            item_name.to_string()
        } else {
            format!("{prefix} / {item_name}")
        };
        if let Some(sub) = item.get("item").and_then(|i| i.as_array()) {
            collect_postman_items(sub, &full_name, out);
            continue;
        }
        let Some(req) = item.get("request") else {
            continue;
        };
        let method = req
            .get("method")
            .and_then(|m| m.as_str())
            .unwrap_or("GET")
            .to_ascii_uppercase();
        let (url, params) = extract_postman_url(req.get("url"));
        let headers = req
            .get("header")
            .and_then(|h| h.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|h| {
                        let key = h.get("key")?.as_str()?.to_string();
                        let value = h.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string();
                        let enabled = !h.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false);
                        Some(KeyValueItem { key, value, enabled })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let body = extract_postman_body(req.get("body"));
        let auth = extract_postman_auth(req.get("auth"));

        out.push(HttpRequestSpec {
            id: uuid::Uuid::new_v4().to_string(),
            name: full_name,
            method,
            url,
            params,
            headers,
            auth,
            body,
            assertions: Vec::new(),
            extractors: Vec::new(),
            timeout_ms: 15_000,
            follow_redirects: true,
        });
    }
}

fn extract_postman_url(url_val: Option<&Value>) -> (String, Vec<KeyValueItem>) {
    let Some(v) = url_val else {
        return (String::new(), Vec::new());
    };
    if let Some(s) = v.as_str() {
        return (s.to_string(), Vec::new());
    }
    let raw = v.get("raw").and_then(|r| r.as_str()).unwrap_or("").to_string();
    let base = raw.split('?').next().unwrap_or(&raw).to_string();
    let params = v
        .get("query")
        .and_then(|q| q.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|q| {
                    let key = q.get("key")?.as_str()?.to_string();
                    let value = q.get("value").and_then(|val| val.as_str()).unwrap_or("").to_string();
                    let enabled = !q.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false);
                    Some(KeyValueItem { key, value, enabled })
                })
                .collect()
        })
        .unwrap_or_default();
    (base, params)
}

fn extract_postman_body(body_val: Option<&Value>) -> BodyConfig {
    let Some(b) = body_val else {
        return BodyConfig::None;
    };
    let mode = b.get("mode").and_then(|m| m.as_str()).unwrap_or("");
    match mode {
        "raw" => {
            let content = b.get("raw").and_then(|r| r.as_str()).unwrap_or("").to_string();
            let lang = b
                .get("options")
                .and_then(|o| o.get("raw"))
                .and_then(|r| r.get("language"))
                .and_then(|l| l.as_str())
                .unwrap_or("json");
            if lang == "json" || content.trim_start().starts_with('{') {
                BodyConfig::Json { content }
            } else {
                BodyConfig::Raw {
                    content,
                    content_type: "text/plain".into(),
                }
            }
        }
        "urlencoded" => {
            let fields = b
                .get("urlencoded")
                .and_then(|u| u.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|f| {
                            Some(KeyValueItem {
                                key: f.get("key")?.as_str()?.to_string(),
                                value: f.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                                enabled: !f.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            BodyConfig::Form { fields }
        }
        "graphql" => {
            let gql = b.get("graphql");
            BodyConfig::Graphql {
                query: gql.and_then(|g| g.get("query")).and_then(|q| q.as_str()).unwrap_or("").to_string(),
                variables: gql.and_then(|g| g.get("variables")).and_then(|v| v.as_str()).unwrap_or("{}").to_string(),
            }
        }
        _ => BodyConfig::None,
    }
}

fn extract_postman_auth(auth_val: Option<&Value>) -> AuthConfig {
    let Some(a) = auth_val else {
        return AuthConfig::None;
    };
    if a.get("type").and_then(|t| t.as_str()) == Some("bearer") {
        let token = a
            .get("bearer")
            .and_then(|arr| arr.as_array())
            .and_then(|arr| arr.iter().find(|i| i.get("key").and_then(|k| k.as_str()) == Some("token")))
            .and_then(|i| i.get("value"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        return AuthConfig::Bearer { token };
    }
    AuthConfig::None
}

fn import_openapi_3(root: &Value) -> Result<CollectionFile, ApiForgeError> {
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
            for method_lc in http_methods {
                let Some(op) = obj.get(method_lc) else {
                    continue;
                };
                let summary = op
                    .get("summary")
                    .or_else(|| op.get("operationId"))
                    .and_then(|s| s.as_str())
                    .unwrap_or(path_key);
                let mut params = Vec::new();
                if let Some(param_list) = op.get("parameters").and_then(|p| p.as_array()) {
                    for p in param_list {
                        if p.get("in").and_then(|i| i.as_str()) == Some("query") {
                            if let Some(k) = p.get("name").and_then(|n| n.as_str()) {
                                params.push(KeyValueItem {
                                    key: k.to_string(),
                                    value: String::new(),
                                    enabled: true,
                                });
                            }
                        }
                    }
                }
                let has_json_body = op
                    .get("requestBody")
                    .and_then(|rb| rb.get("content"))
                    .and_then(|c| c.get("application/json"))
                    .is_some();
                let body = if has_json_body {
                    BodyConfig::Json {
                        content: "{\n  \n}".to_string(),
                    }
                } else {
                    BodyConfig::None
                };
                requests.push(HttpRequestSpec {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: summary.to_string(),
                    method: method_lc.to_ascii_uppercase(),
                    url: format!("{server_url}{path_key}"),
                    params,
                    headers: vec![KeyValueItem {
                        key: "Accept".into(),
                        value: "application/json".into(),
                        enabled: true,
                    }],
                    auth: AuthConfig::None,
                    body,
                    assertions: Vec::new(),
                    extractors: Vec::new(),
                    timeout_ms: 15_000,
                    follow_redirects: true,
                });
            }
        }
    }

    Ok(CollectionFile {
        id: uuid::Uuid::new_v4().to_string(),
        file_name: format!("{}.yaml", sanitize_file_stem(&title)),
        name: title,
        description,
        requests,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_postman_v21_collection() {
        let json = r#"{
            "info": { "_postman_id": "abc", "name": "Demo Postman" },
            "item": [{
                "name": "Users",
                "item": [{
                    "name": "List Users",
                    "request": {
                        "method": "GET",
                        "url": { "raw": "https://api.test/users?page=1", "query": [{"key":"page","value":"1"}] },
                        "header": [{"key":"Accept","value":"application/json"}]
                    }
                }]
            }]
        }"#;
        let col = import_api_spec(json).expect("import postman");
        assert_eq!(col.name, "Demo Postman");
        assert_eq!(col.requests.len(), 1);
        assert_eq!(col.requests[0].name, "Users / List Users");
        assert_eq!(col.requests[0].params[0].key, "page");
    }

    #[test]
    fn imports_openapi_3_yaml() {
        let yaml = "openapi: 3.0.3\ninfo:\n  title: Pet API\nservers:\n  - url: https://pets.dev\npaths:\n  /pets:\n    get:\n      summary: List Pets\n    post:\n      summary: Create Pet\n      requestBody:\n        content:\n          application/json: {}\n";
        let col = import_api_spec(yaml).expect("import openapi");
        assert_eq!(col.name, "Pet API");
        assert_eq!(col.requests.len(), 2);
        assert!(col.requests.iter().any(|r| r.method == "POST" && matches!(r.body, BodyConfig::Json { .. })));
    }
}
