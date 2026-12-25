use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem, MultipartField,
};
use crate::workspace::yaml_store::sanitize_file_stem;

const MAX_HAR_ENTRIES: usize = 500;

/// Imports an HTTP Archive (HAR 1.2) document (`log.entries`) into a `CollectionFile`.
pub(crate) fn import_har(root: &Value) -> Result<CollectionFile, ApiForgeError> {
    let log = root
        .get("log")
        .ok_or_else(|| ApiForgeError::InvalidInput("missing HAR log object".into()))?;
    let name = log
        .get("pages")
        .and_then(|p| p.as_array())
        .and_then(|arr| arr.first())
        .and_then(|p| p.get("title"))
        .and_then(|t| t.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            log.get("creator")
                .and_then(|c| c.get("name"))
                .and_then(|n| n.as_str())
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or("Imported HAR Capture")
        .to_string();

    let entries = log
        .get("entries")
        .and_then(|e| e.as_array())
        .ok_or_else(|| ApiForgeError::InvalidInput("missing HAR log.entries".into()))?;

    let mut requests = Vec::new();
    for entry in entries.iter().take(MAX_HAR_ENTRIES) {
        let Some(req) = entry.get("request") else {
            continue;
        };
        let method = req
            .get("method")
            .and_then(|m| m.as_str())
            .unwrap_or("GET")
            .to_ascii_uppercase();
        let raw_url = req.get("url").and_then(|u| u.as_str()).unwrap_or("").trim();
        if raw_url.is_empty() {
            continue;
        }

        let mut clean_url = raw_url.to_string();
        let mut params = Vec::new();
        let mut path_label = raw_url.to_string();
        if let Ok(mut parsed) = url::Url::parse(raw_url) {
            path_label = parsed.path().to_string();
            for (k, v) in parsed.query_pairs() {
                params.push(KeyValueItem {
                    key: k.into_owned(),
                    value: v.into_owned(),
                    enabled: true,
                });
            }
            parsed.set_query(None);
            clean_url = parsed.to_string();
        } else if let Some(qs) = req.get("queryString").and_then(|q| q.as_array()) {
            for q in qs {
                if let Some(k) = q.get("name").and_then(|n| n.as_str()) {
                    params.push(KeyValueItem {
                        key: k.to_string(),
                        value: q.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        enabled: true,
                    });
                }
            }
        }

        let mut auth = AuthConfig::None;
        let mut headers = Vec::new();
        if let Some(hdrs) = req.get("headers").and_then(|h| h.as_array()) {
            for h in hdrs {
                let Some(k) = h.get("name").and_then(|n| n.as_str()) else {
                    continue;
                };
                if k.starts_with(':')
                    || k.eq_ignore_ascii_case("content-length")
                    || k.eq_ignore_ascii_case("host")
                    || k.eq_ignore_ascii_case("connection")
                {
                    continue;
                }
                let v = h.get("value").and_then(|val| val.as_str()).unwrap_or("");
                if k.eq_ignore_ascii_case("authorization") {
                    if let Some(tok) = v
                        .strip_prefix("Bearer ")
                        .or_else(|| v.strip_prefix("bearer "))
                    {
                        auth = AuthConfig::Bearer { token: tok.trim().to_string() };
                        continue;
                    }
                }
                headers.push(KeyValueItem {
                    key: k.to_string(),
                    value: v.to_string(),
                    enabled: true,
                });
            }
        }

        let body = extract_har_body(req.get("postData"));
        requests.push(HttpRequestSpec {
            id: uuid::Uuid::new_v4().to_string(),
            name: format!("{method} {path_label}"),
            method,
            url: clean_url,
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
            description: String::new(),
            pre_request_script: String::new(),
            post_response_script: String::new(),
            status_tag: String::new(),
        });
    }

    Ok(CollectionFile {
        id: uuid::Uuid::new_v4().to_string(),
        file_name: format!("{}.yaml", sanitize_file_stem(&name)),
        name,
        description: "Imported from HAR archive".to_string(),
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests,
    })
}

fn extract_har_body(post_data: Option<&Value>) -> BodyConfig {
    let Some(pd) = post_data else {
        return BodyConfig::None;
    };
    let mime = pd
        .get("mimeType")
        .and_then(|m| m.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let text = pd.get("text").and_then(|t| t.as_str()).unwrap_or("");
    let params = pd.get("params").and_then(|p| p.as_array());

    if mime.contains("multipart/form-data") {
        if let Some(arr) = params {
            let fields = arr
                .iter()
                .filter_map(|p| {
                    let key = p.get("name")?.as_str()?.to_string();
                    let file_name = p.get("fileName").and_then(|f| f.as_str());
                    let is_file = file_name.is_some();
                    let value = if let Some(fnm) = file_name {
                        fnm.to_string()
                    } else {
                        p.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string()
                    };
                    let content_type = p
                        .get("contentType")
                        .and_then(|c| c.as_str())
                        .unwrap_or("")
                        .to_string();
                    Some(MultipartField {
                        key,
                        value,
                        field_type: if is_file { "file".into() } else { "text".into() },
                        content_type,
                        enabled: true,
                    })
                })
                .collect();
            return BodyConfig::Multipart { fields };
        }
    }
    if mime.contains("application/x-www-form-urlencoded") {
        if let Some(arr) = params {
            let fields = arr
                .iter()
                .filter_map(|p| {
                    Some(KeyValueItem {
                        key: p.get("name")?.as_str()?.to_string(),
                        value: p.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        enabled: true,
                    })
                })
                .collect();
            return BodyConfig::Form { fields };
        }
    }
    if mime.contains("json") {
        return BodyConfig::Json { content: text.to_string() };
    }
    if !text.is_empty() {
        return BodyConfig::Raw {
            content: text.to_string(),
            content_type: if mime.is_empty() { "text/plain".into() } else { mime },
        };
    }
    BodyConfig::None
}
