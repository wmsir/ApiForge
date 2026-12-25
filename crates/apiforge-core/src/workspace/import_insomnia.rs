use std::collections::HashMap;

use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem, MultipartField,
};
use crate::workspace::yaml_store::sanitize_file_stem;

/// Imports an Insomnia v4 export JSON (`_type == "export"` with `resources`) into a `CollectionFile`.
pub(crate) fn import_insomnia_v4(root: &Value) -> Result<CollectionFile, ApiForgeError> {
    let resources = root
        .get("resources")
        .and_then(|r| r.as_array())
        .ok_or_else(|| ApiForgeError::InvalidInput("missing Insomnia resources array".into()))?;

    let mut name = "Imported Insomnia Collection".to_string();
    let mut description = String::new();
    let mut groups: HashMap<String, (String, String)> = HashMap::new();

    for res in resources {
        let rtype = res.get("_type").and_then(|t| t.as_str()).unwrap_or("");
        if rtype == "workspace" {
            if let Some(n) = res.get("name").and_then(|v| v.as_str()) {
                if !n.trim().is_empty() {
                    name = n.trim().to_string();
                }
            }
            if let Some(d) = res.get("description").and_then(|v| v.as_str()) {
                description = d.to_string();
            }
        } else if rtype == "request_group" {
            if let Some(id) = res.get("_id").and_then(|v| v.as_str()) {
                let gname = res.get("name").and_then(|v| v.as_str()).unwrap_or("Folder");
                let parent = res.get("parentId").and_then(|v| v.as_str()).unwrap_or("");
                groups.insert(id.to_string(), (gname.to_string(), parent.to_string()));
            }
        }
    }

    let mut requests = Vec::new();
    for res in resources {
        if res.get("_type").and_then(|t| t.as_str()) != Some("request") {
            continue;
        }
        let req_name = res.get("name").and_then(|v| v.as_str()).unwrap_or("Request");
        let parent_id = res.get("parentId").and_then(|v| v.as_str()).unwrap_or("");
        let folder_path = resolve_group_path(parent_id, &groups);
        let full_name = if folder_path.is_empty() {
            req_name.to_string()
        } else {
            format!("{folder_path} / {req_name}")
        };
        let method = res
            .get("method")
            .and_then(|v| v.as_str())
            .unwrap_or("GET")
            .to_ascii_uppercase();
        let url = res.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let req_desc = res
            .get("description")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let params = parse_insomnia_kv(res.get("parameters").and_then(|v| v.as_array()));
        let headers = parse_insomnia_kv(res.get("headers").and_then(|v| v.as_array()));
        let auth = parse_insomnia_auth(res.get("authentication"));
        let body = parse_insomnia_body(res.get("body"));

        requests.push(HttpRequestSpec {
            id: uuid::Uuid::new_v4().to_string(),
            name: full_name,
            method,
            url,
            path_params: Vec::new(),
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
            description: req_desc,
            pre_request_script: String::new(),
            post_response_script: String::new(),
            status_tag: String::new(),
        });
    }

    Ok(CollectionFile {
        id: uuid::Uuid::new_v4().to_string(),
        file_name: format!("{}.yaml", sanitize_file_stem(&name)),
        name,
        description,
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests,
    })
}

fn resolve_group_path(parent_id: &str, groups: &HashMap<String, (String, String)>) -> String {
    let mut parts = Vec::new();
    let mut cur = parent_id;
    for _ in 0..16 {
        let Some((gname, next)) = groups.get(cur) else {
            break;
        };
        parts.push(gname.as_str());
        cur = next.as_str();
    }
    parts.reverse();
    parts.join(" / ")
}

fn parse_insomnia_kv(arr: Option<&Vec<Value>>) -> Vec<KeyValueItem> {
    arr.map(|list| {
        list.iter()
            .filter_map(|item| {
                let key = item.get("name")?.as_str()?.to_string();
                if key.trim().is_empty() {
                    return None;
                }
                let value = item.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let enabled = !item.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false);
                Some(KeyValueItem { key, value, enabled })
            })
            .collect()
    })
    .unwrap_or_default()
}

fn parse_insomnia_auth(auth_val: Option<&Value>) -> AuthConfig {
    let Some(a) = auth_val else {
        return AuthConfig::None;
    };
    if a.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false) {
        return AuthConfig::None;
    }
    let field = |k: &str| a.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
    match a.get("type").and_then(|t| t.as_str()).unwrap_or("") {
        "bearer" => AuthConfig::Bearer { token: field("token") },
        "basic" => AuthConfig::Basic {
            username: field("username"),
            password: field("password"),
        },
        "apikey" => AuthConfig::ApiKey {
            key: field("key"),
            value: field("value"),
            in_location: if field("addTo").eq_ignore_ascii_case("queryParams") {
                "query".into()
            } else {
                "header".into()
            },
        },
        "iam" | "aws" | "awsv4" => AuthConfig::AwsSigV4 {
            access_key: field("accessKeyId"),
            secret_key: field("secretAccessKey"),
            region: field("region"),
            service: field("service"),
            session_token: field("sessionToken"),
        },
        _ => AuthConfig::None,
    }
}

fn parse_insomnia_body(body_val: Option<&Value>) -> BodyConfig {
    let Some(b) = body_val else {
        return BodyConfig::None;
    };
    let mime = b.get("mimeType").and_then(|m| m.as_str()).unwrap_or("");
    let text = b.get("text").and_then(|t| t.as_str()).unwrap_or("");

    if mime.contains("graphql") {
        if let Ok(parsed) = serde_json::from_str::<Value>(text) {
            let query = parsed.get("query").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let variables = parsed
                .get("variables")
                .map(|v| serde_json::to_string_pretty(v).unwrap_or_else(|_| "{}".into()))
                .unwrap_or_else(|| "{}".into());
            return BodyConfig::Graphql { query, variables };
        }
    }
    if mime.contains("json") {
        return BodyConfig::Json { content: text.to_string() };
    }
    if mime.contains("x-www-form-urlencoded") {
        return BodyConfig::Form {
            fields: parse_insomnia_kv(b.get("params").and_then(|p| p.as_array())),
        };
    }
    if mime.contains("multipart/form-data") {
        let fields = b
            .get("params")
            .and_then(|p| p.as_array())
            .map(|list| {
                list.iter()
                    .filter_map(|p| {
                        let key = p.get("name")?.as_str()?.to_string();
                        let is_file = p.get("type").and_then(|t| t.as_str()) == Some("file");
                        let value = if is_file {
                            p.get("fileName").and_then(|v| v.as_str()).unwrap_or("").to_string()
                        } else {
                            p.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string()
                        };
                        let enabled = !p.get("disabled").and_then(|d| d.as_bool()).unwrap_or(false);
                        Some(MultipartField {
                            key,
                            value,
                            field_type: if is_file { "file".into() } else { "text".into() },
                            content_type: String::new(),
                            enabled,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        return BodyConfig::Multipart { fields };
    }
    if !text.is_empty() {
        return BodyConfig::Raw {
            content: text.to_string(),
            content_type: if mime.is_empty() { "text/plain".into() } else { mime.to_string() },
        };
    }
    BodyConfig::None
}
