use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem, MultipartField,
};
use crate::workspace::import_har::import_har;
use crate::workspace::import_http_file::{import_http_file, looks_like_http_file};
use crate::workspace::import_insomnia::import_insomnia_v4;
use crate::workspace::import_openapi::import_openapi_3;
use crate::workspace::import_swagger::import_swagger_2;
use crate::workspace::yaml_store::sanitize_file_stem;

/// Auto-detects Postman v2.1, Insomnia v4, OpenAPI 3.0, Swagger 2.0, HAR, or `.http` files.
pub fn import_api_spec(raw: &str) -> Result<CollectionFile, ApiForgeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("spec input is empty".into()));
    }
    if looks_like_http_file(trimmed) && !trimmed.starts_with('{') && !trimmed.starts_with('[') {
        return import_http_file(trimmed);
    }
    let val: Value = match serde_json::from_str::<Value>(trimmed)
        .or_else(|_| serde_yaml::from_str::<Value>(trimmed))
    {
        Ok(v) if v.is_object() => v,
        Ok(_) if looks_like_http_file(trimmed) => return import_http_file(trimmed),
        Err(_) if looks_like_http_file(trimmed) => return import_http_file(trimmed),
        Ok(_) => return Err(ApiForgeError::InvalidInput("spec root must be an object".into())),
        Err(e) => return Err(ApiForgeError::InvalidInput(format!("not valid JSON, YAML, or .http: {e}"))),
    };

    if val.get("_type").and_then(|t| t.as_str()) == Some("export")
        && val.get("resources").and_then(|r| r.as_array()).is_some()
    {
        return import_insomnia_v4(&val);
    }
    if val.get("log").and_then(|l| l.get("entries")).and_then(|e| e.as_array()).is_some() {
        return import_har(&val);
    }
    if val.get("info").and_then(|i| i.get("_postman_id")).is_some()
        || val.get("item").and_then(|i| i.as_array()).is_some()
    {
        return import_postman_v21(&val);
    }
    if val.get("swagger").and_then(|s| s.as_str()).is_some_and(|s| s.starts_with("2.")) {
        return import_swagger_2(&val);
    }
    if val.get("openapi").is_some() || val.get("paths").is_some() {
        return import_openapi_3(&val);
    }
    Err(ApiForgeError::InvalidInput(
        "unrecognized spec format (expected Postman v2.1, Insomnia v4, OpenAPI 3.0, Swagger 2.0, HAR, or .http)".into(),
    ))
}

fn extract_postman_description(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Object(obj)) => obj
            .get("content")
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string(),
        _ => String::new(),
    }
}

fn import_postman_v21(root: &Value) -> Result<CollectionFile, ApiForgeError> {
    let name = root
        .get("info")
        .and_then(|i| i.get("name"))
        .and_then(|n| n.as_str())
        .unwrap_or("Imported Postman Collection")
        .to_string();
    let description =
        extract_postman_description(root.get("info").and_then(|i| i.get("description")));
    let mut requests = Vec::new();
    if let Some(items) = root.get("item").and_then(|i| i.as_array()) {
        collect_postman_items(items, "", &mut requests);
    }
    Ok(CollectionFile {
        id: uuid::Uuid::new_v4().to_string(),
        file_name: format!("{}.yaml", sanitize_file_stem(&name)),
        name,
        description,
        auth: extract_postman_auth(root.get("auth")),
        headers: Vec::new(),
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
        let (url, params, path_params) = extract_postman_url(req.get("url"));
        let headers = parse_pm_kv_array(req.get("header").and_then(|h| h.as_array()));
        let body = extract_postman_body(req.get("body"));
        let auth = extract_postman_auth(req.get("auth"));
        let description = extract_postman_description(req.get("description"));
        let (pre_request_script, post_response_script) = extract_postman_events(item.get("event"));

        out.push(HttpRequestSpec {
            id: uuid::Uuid::new_v4().to_string(),
            name: full_name,
            method,
            url,
            path_params,
            params,
            headers,
            auth,
            body,
            assertions: Vec::new(),
            extractors: Vec::new(),
            examples: Vec::new(),
            timeout_ms: 15_000,
            follow_redirects: true,
            verify_tls: true,
            use_cookie_jar: true,
            description,
            pre_request_script,
            post_response_script,
            status_tag: String::new(),
        });
    }
}

fn parse_pm_kv_array(arr: Option<&Vec<Value>>) -> Vec<KeyValueItem> {
    arr.map(|list| {
        list.iter()
            .filter_map(|item| {
                let key = item.get("key")?.as_str()?.to_string();
                let value = item.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let enabled = !item.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false);
                Some(KeyValueItem { key, value, enabled })
            })
            .collect()
    })
    .unwrap_or_default()
}

fn extract_postman_url(url_val: Option<&Value>) -> (String, Vec<KeyValueItem>, Vec<KeyValueItem>) {
    let Some(v) = url_val else {
        return (String::new(), Vec::new(), Vec::new());
    };
    if let Some(s) = v.as_str() {
        return (s.to_string(), Vec::new(), Vec::new());
    }
    let raw = v.get("raw").and_then(|r| r.as_str()).unwrap_or("").to_string();
    let base = raw.split('?').next().unwrap_or(&raw).to_string();
    let params = parse_pm_kv_array(v.get("query").and_then(|q| q.as_array()));
    let path_params = parse_pm_kv_array(v.get("variable").and_then(|q| q.as_array()));
    (base, params, path_params)
}

fn extract_postman_body(body_val: Option<&Value>) -> BodyConfig {
    let Some(b) = body_val else {
        return BodyConfig::None;
    };
    match b.get("mode").and_then(|m| m.as_str()).unwrap_or("") {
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
                BodyConfig::Raw { content, content_type: "text/plain".into() }
            }
        }
        "urlencoded" => BodyConfig::Form {
            fields: parse_pm_kv_array(b.get("urlencoded").and_then(|u| u.as_array())),
        },
        "formdata" => {
            let fields = b
                .get("formdata")
                .and_then(|u| u.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|f| {
                            let key = f.get("key")?.as_str()?.to_string();
                            let raw_type = f.get("type").and_then(|t| t.as_str()).unwrap_or("text");
                            let is_file = raw_type.eq_ignore_ascii_case("file");
                            let value = if is_file {
                                f.get("src")
                                    .and_then(|s| {
                                        s.as_str().or_else(|| s.as_array()?.first()?.as_str())
                                    })
                                    .unwrap_or("")
                                    .to_string()
                            } else {
                                f.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string()
                            };
                            let content_type = f
                                .get("contentType")
                                .and_then(|c| c.as_str())
                                .unwrap_or("")
                                .to_string();
                            let enabled = !f.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false);
                            Some(MultipartField {
                                key,
                                value,
                                field_type: if is_file { "file".into() } else { "text".into() },
                                content_type,
                                enabled,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            BodyConfig::Multipart { fields }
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

fn pm_auth_field(section: Option<&Value>, key: &str) -> String {
    let Some(sec) = section else {
        return String::new();
    };
    if let Some(arr) = sec.as_array() {
        return arr
            .iter()
            .find(|i| i.get("key").and_then(|k| k.as_str()) == Some(key))
            .and_then(|i| i.get("value"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }
    sec.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string()
}

fn extract_postman_auth(auth_val: Option<&Value>) -> AuthConfig {
    let Some(a) = auth_val else {
        return AuthConfig::None;
    };
    match a.get("type").and_then(|t| t.as_str()).unwrap_or("") {
        "bearer" => AuthConfig::Bearer {
            token: pm_auth_field(a.get("bearer"), "token"),
        },
        "basic" => AuthConfig::Basic {
            username: pm_auth_field(a.get("basic"), "username"),
            password: pm_auth_field(a.get("basic"), "password"),
        },
        "apikey" => {
            let sec = a.get("apikey");
            let loc = pm_auth_field(sec, "in");
            AuthConfig::ApiKey {
                key: pm_auth_field(sec, "key"),
                value: pm_auth_field(sec, "value"),
                in_location: if loc.eq_ignore_ascii_case("query") {
                    "query".into()
                } else {
                    "header".into()
                },
            }
        }
        "awsv4" => {
            let sec = a.get("awsv4");
            AuthConfig::AwsSigV4 {
                access_key: pm_auth_field(sec, "accessKey"),
                secret_key: pm_auth_field(sec, "secretKey"),
                region: pm_auth_field(sec, "region"),
                service: pm_auth_field(sec, "service"),
                session_token: pm_auth_field(sec, "sessionToken"),
            }
        }
        "jwt" => {
            let sec = a.get("jwt");
            let alg = pm_auth_field(sec, "algorithm");
            let pfx = pm_auth_field(sec, "headerPrefix");
            let loc = pm_auth_field(sec, "addTokenTo");
            let qp = pm_auth_field(sec, "queryParamKey");
            AuthConfig::JwtBearer {
                secret: pm_auth_field(sec, "secret"),
                algorithm: if alg.is_empty() { "HS256".into() } else { alg },
                payload: pm_auth_field(sec, "payload"),
                header_prefix: if pfx.is_empty() { "Bearer".into() } else { pfx },
                in_location: if loc.eq_ignore_ascii_case("query") { "query".into() } else { "header".into() },
                query_param: if qp.is_empty() { "token".into() } else { qp },
            }
        }
        _ => AuthConfig::None,
    }
}

fn extract_postman_events(events_val: Option<&Value>) -> (String, String) {
    let mut pre = String::new();
    let mut post = String::new();
    if let Some(arr) = events_val.and_then(|v| v.as_array()) {
        for ev in arr {
            let listen = ev.get("listen").and_then(|v| v.as_str()).unwrap_or("");
            let code = ev
                .get("script")
                .and_then(|s| s.get("exec"))
                .and_then(|e| e.as_array())
                .map(|lines| lines.iter().filter_map(|l| l.as_str()).collect::<Vec<_>>().join("\n"))
                .unwrap_or_default();
            if listen == "prerequest" && !code.trim().is_empty() {
                pre = code;
            } else if listen == "test" && !code.trim().is_empty() {
                post = code;
            }
        }
    }
    (pre, post)
}

#[cfg(test)]
#[path = "import_tests.rs"]
mod tests;
