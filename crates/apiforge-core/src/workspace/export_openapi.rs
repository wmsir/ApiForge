use serde_json::{json, Map, Value};

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, CollectionFile};
use crate::net::http_exec::apply_collection_defaults;
use crate::net::redact::is_sensitive_header;
use crate::workspace::export::{mask_param_if_needed, mask_url_if_needed};

pub fn export_openapi_30(col: &CollectionFile, mask_secrets: bool) -> Result<String, ApiForgeError> {
    let mut server_url = String::new();
    let mut paths = Map::new();
    let mut security_schemes = Map::new();

    for raw_req in &col.requests {
        let req = apply_collection_defaults(raw_req, Some(&col.auth), Some(&col.headers));
        let safe_url = mask_url_if_needed(&req.url, mask_secrets);
        let (origin, raw_path) = split_origin_and_path(&safe_url);
        let path = normalize_openapi_path(&raw_path);
        if server_url.is_empty() && !origin.is_empty() {
            server_url = origin;
        }
        let method_lc = req.method.trim().to_ascii_lowercase();
        let mut operation = Map::new();
        operation.insert("summary".into(), Value::String(req.name.clone()));
        if !req.description.trim().is_empty() {
            operation.insert("description".into(), Value::String(req.description.clone()));
        }

        let mut parameters = Vec::new();
        for p in req.path_params.iter().filter(|p| p.enabled && !p.key.trim().is_empty()) {
            parameters.push(json!({
                "name": p.key,
                "in": "path",
                "required": true,
                "schema": { "type": "string" },
                "example": mask_param_if_needed(&p.key, &p.value, mask_secrets)
            }));
        }
        for p in req.params.iter().filter(|p| p.enabled && !p.key.trim().is_empty()) {
            parameters.push(json!({
                "name": p.key,
                "in": "query",
                "required": false,
                "schema": { "type": "string" },
                "example": mask_param_if_needed(&p.key, &p.value, mask_secrets)
            }));
        }
        for h in req.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
            if mask_secrets && is_sensitive_header(&h.key) {
                continue;
            }
            if h.key.eq_ignore_ascii_case("content-type") || h.key.eq_ignore_ascii_case("accept") {
                continue;
            }
            parameters.push(json!({
                "name": h.key,
                "in": "header",
                "required": false,
                "schema": { "type": "string" },
                "example": h.value
            }));
        }
        if !parameters.is_empty() {
            operation.insert("parameters".into(), Value::Array(parameters));
        }

        register_security(&req.auth, &mut security_schemes, &mut operation);

        if let Some(rb) = build_request_body(&req.body, mask_secrets) {
            operation.insert("requestBody".into(), rb);
        }

        let mut responses = Map::new();
        for ex in &req.examples {
            let ct = if ex.content_type.trim().is_empty() {
                "application/json"
            } else {
                ex.content_type.split(';').next().unwrap_or("application/json").trim()
            };
            let media = match serde_json::from_str::<Value>(&ex.body) {
                Ok(parsed) => json!({ "schema": infer_json_schema(&parsed), "example": parsed }),
                Err(_) => json!({ "schema": { "type": "string" }, "example": ex.body }),
            };
            responses.insert(
                ex.status.to_string(),
                json!({ "description": ex.name, "content": { ct: media } }),
            );
        }
        if responses.is_empty() {
            responses.insert("200".into(), json!({ "description": "Successful response" }));
        }
        operation.insert("responses".into(), Value::Object(responses));

        let entry = paths
            .entry(path)
            .or_insert_with(|| Value::Object(Map::new()));
        if let Value::Object(path_obj) = entry {
            path_obj.insert(method_lc, Value::Object(operation));
        }
    }

    if server_url.is_empty() {
        server_url = "https://api.example.com".to_string();
    }

    let mut root = Map::new();
    root.insert("openapi".into(), Value::String("3.0.3".into()));
    root.insert(
        "info".into(),
        json!({
            "title": col.name,
            "version": "1.0.0",
            "description": col.description
        }),
    );
    root.insert("servers".into(), json!([{ "url": server_url }]));
    root.insert("paths".into(), Value::Object(paths));
    if !security_schemes.is_empty() {
        root.insert(
            "components".into(),
            json!({ "securitySchemes": Value::Object(security_schemes) }),
        );
    }

    Ok(serde_yaml::to_string(&Value::Object(root))?)
}

fn normalize_openapi_path(path: &str) -> String {
    path.split('/')
        .map(|seg| {
            if let Some(name) = seg.strip_prefix(':') {
                if !name.is_empty() {
                    return format!("{{{name}}}");
                }
            }
            seg.to_string()
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn split_origin_and_path(raw_url: &str) -> (String, String) {
    let base = raw_url.split('?').next().unwrap_or(raw_url).trim();
    if let Ok(parsed) = url::Url::parse(base) {
        let mut origin = format!("{}://{}", parsed.scheme(), parsed.host_str().unwrap_or(""));
        if let Some(port) = parsed.port() {
            origin.push_str(&format!(":{port}"));
        }
        let path = if parsed.path().is_empty() {
            "/".to_string()
        } else {
            parsed.path().to_string()
        };
        return (origin, path);
    }
    if let Some(close_idx) = base.find("}}") {
        let origin = base[..close_idx + 2].to_string();
        let rest = base[close_idx + 2..].trim();
        let path = if rest.is_empty() {
            "/".to_string()
        } else if rest.starts_with('/') {
            rest.to_string()
        } else {
            format!("/{rest}")
        };
        return (origin, path);
    }
    let path = if base.starts_with('/') {
        base.to_string()
    } else {
        format!("/{base}")
    };
    (String::new(), path)
}

fn register_security(
    auth: &AuthConfig,
    schemes: &mut Map<String, Value>,
    operation: &mut Map<String, Value>,
) {
    match auth {
        AuthConfig::None | AuthConfig::Inherit => {}
        AuthConfig::Bearer { .. } => {
            schemes.insert(
                "bearerAuth".into(),
                json!({ "type": "http", "scheme": "bearer" }),
            );
            operation.insert("security".into(), json!([{ "bearerAuth": [] }]));
        }
        AuthConfig::Basic { .. } => {
            schemes.insert(
                "basicAuth".into(),
                json!({ "type": "http", "scheme": "basic" }),
            );
            operation.insert("security".into(), json!([{ "basicAuth": [] }]));
        }
        AuthConfig::ApiKey { key, in_location, .. } => {
            schemes.insert(
                "apiKeyAuth".into(),
                json!({ "type": "apiKey", "name": key, "in": in_location }),
            );
            operation.insert("security".into(), json!([{ "apiKeyAuth": [] }]));
        }
        AuthConfig::AwsSigV4 { .. } => {
            schemes.insert(
                "awsSigV4".into(),
                json!({ "type": "apiKey", "name": "Authorization", "in": "header" }),
            );
            operation.insert("security".into(), json!([{ "awsSigV4": [] }]));
        }
        AuthConfig::JwtBearer { .. } => {
            schemes.insert("jwtBearer".into(), json!({ "type": "http", "scheme": "bearer", "bearerFormat": "JWT" }));
            operation.insert("security".into(), json!([{ "jwtBearer": [] }]));
        }
        AuthConfig::Digest { .. } => {
            schemes.insert("digestAuth".into(), json!({ "type": "http", "scheme": "digest" }));
            operation.insert("security".into(), json!([{ "digestAuth": [] }]));
        }
        AuthConfig::Hawk { .. } => {
            schemes.insert("hawkAuth".into(), json!({ "type": "apiKey", "name": "Authorization", "in": "header" }));
            operation.insert("security".into(), json!([{ "hawkAuth": [] }]));
        }
        AuthConfig::Ntlm { .. } => {
            schemes.insert("ntlmAuth".into(), json!({ "type": "http", "scheme": "negotiate" }));
            operation.insert("security".into(), json!([{ "ntlmAuth": [] }]));
        }
        AuthConfig::OAuth1 { .. } => {
            schemes.insert("oauth1Auth".into(), json!({ "type": "apiKey", "name": "Authorization", "in": "header" }));
            operation.insert("security".into(), json!([{ "oauth1Auth": [] }]));
        }
        AuthConfig::AkamaiEdgeGrid { .. } => {
            schemes.insert("edgegridAuth".into(), json!({ "type": "apiKey", "name": "Authorization", "in": "header" }));
            operation.insert("security".into(), json!([{ "edgegridAuth": [] }]));
        }
    }
}

fn build_request_body(body: &BodyConfig, mask_secrets: bool) -> Option<Value> {
    match body {
        BodyConfig::None => None,
        BodyConfig::Json { content } => {
            let media = match serde_json::from_str::<Value>(content) {
                Ok(parsed) => json!({
                    "schema": infer_json_schema(&parsed),
                    "example": parsed
                }),
                Err(_) => json!({ "schema": { "type": "object" } }),
            };
            Some(json!({ "required": true, "content": { "application/json": media } }))
        }
        BodyConfig::Raw { content, content_type } => {
            let ct = if content_type.trim().is_empty() {
                "text/plain"
            } else {
                content_type.trim()
            };
            Some(json!({
                "required": true,
                "content": { ct: { "schema": { "type": "string" }, "example": content } }
            }))
        }
        BodyConfig::Form { fields } => {
            let mut props = Map::new();
            for f in fields.iter().filter(|f| f.enabled && !f.key.trim().is_empty()) {
                let ex = mask_param_if_needed(&f.key, &f.value, mask_secrets);
                props.insert(f.key.clone(), json!({ "type": "string", "example": ex }));
            }
            Some(json!({
                "required": true,
                "content": {
                    "application/x-www-form-urlencoded": {
                        "schema": { "type": "object", "properties": Value::Object(props) }
                    }
                }
            }))
        }
        BodyConfig::Multipart { fields } => {
            let mut props = Map::new();
            for f in fields.iter().filter(|f| f.enabled && !f.key.trim().is_empty()) {
                if f.field_type.eq_ignore_ascii_case("file") {
                    props.insert(
                        f.key.clone(),
                        json!({ "type": "string", "format": "binary" }),
                    );
                } else {
                    let ex = mask_param_if_needed(&f.key, &f.value, mask_secrets);
                    props.insert(
                        f.key.clone(),
                        json!({ "type": "string", "example": ex }),
                    );
                }
            }
            Some(json!({
                "required": true,
                "content": {
                    "multipart/form-data": {
                        "schema": { "type": "object", "properties": Value::Object(props) }
                    }
                }
            }))
        }
        BodyConfig::Graphql { query, .. } => Some(json!({
            "required": true,
            "content": {
                "application/json": {
                    "schema": {
                        "type": "object",
                        "properties": {
                            "query": { "type": "string", "example": query },
                            "variables": { "type": "object" }
                        }
                    }
                }
            }
        })),
    }
}

fn infer_json_schema(val: &Value) -> Value {
    match val {
        Value::Null => json!({ "type": "string", "nullable": true }),
        Value::Bool(_) => json!({ "type": "boolean" }),
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                json!({ "type": "integer" })
            } else {
                json!({ "type": "number" })
            }
        }
        Value::String(_) => json!({ "type": "string" }),
        Value::Array(arr) => {
            let item_schema = arr
                .first()
                .map(infer_json_schema)
                .unwrap_or_else(|| json!({ "type": "string" }));
            json!({ "type": "array", "items": item_schema })
        }
        Value::Object(map) => {
            let mut props = Map::new();
            for (k, v) in map {
                props.insert(k.clone(), infer_json_schema(v));
            }
            json!({ "type": "object", "properties": Value::Object(props) })
        }
    }
}
