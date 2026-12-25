use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec};
use crate::workspace::export::{
    mask_header_if_needed, mask_param_if_needed, mask_url_if_needed, mask_value_if_needed,
};

pub(crate) fn export_postman_v21(
    col: &CollectionFile,
    mask_secrets: bool,
) -> Result<String, ApiForgeError> {
    let items: Vec<Value> = col
        .requests
        .iter()
        .map(|req| build_postman_item(req, mask_secrets))
        .collect();

    let mut doc = json!({
        "info": {
            "_postman_id": col.id,
            "name": col.name,
            "description": col.description,
            "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
        },
        "item": items
    });
    if let Some(auth_val) = build_postman_auth(&col.auth, mask_secrets) {
        doc["auth"] = auth_val;
    }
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
        .map(|p| {
            json!({
                "key": p.key,
                "value": mask_param_if_needed(&p.key, &p.value, mask_secrets),
                "disabled": !p.enabled
            })
        })
        .collect();

    let variables: Vec<Value> = req
        .path_params
        .iter()
        .filter(|p| !p.key.trim().is_empty())
        .map(|p| {
            json!({
                "key": p.key,
                "value": mask_param_if_needed(&p.key, &p.value, mask_secrets),
                "disabled": !p.enabled
            })
        })
        .collect();

    let mut raw_url = mask_url_if_needed(&req.url, mask_secrets);
    let enabled_q: Vec<String> = req
        .params
        .iter()
        .filter(|p| p.enabled && !p.key.trim().is_empty())
        .map(|p| format!("{}={}", p.key, mask_param_if_needed(&p.key, &p.value, mask_secrets)))
        .collect();
    if !enabled_q.is_empty() {
        let sep = if raw_url.contains('?') { '&' } else { '?' };
        raw_url = format!("{raw_url}{sep}{}", enabled_q.join("&"));
    }

    let mut url_obj = json!({ "raw": raw_url, "query": query });
    if !variables.is_empty() {
        url_obj["variable"] = Value::Array(variables);
    }

    let mut request_obj = json!({
        "method": req.method.to_uppercase(),
        "header": headers,
        "url": url_obj
    });

    if !req.description.trim().is_empty() {
        request_obj["description"] = Value::String(req.description.clone());
    }
    if let Some(auth_val) = build_postman_auth(&req.auth, mask_secrets) {
        request_obj["auth"] = auth_val;
    }
    if let Some(body_val) = build_postman_body(&req.body, mask_secrets) {
        request_obj["body"] = body_val;
    }

    let mut item = json!({
        "name": req.name,
        "request": request_obj
    });
    let mut events = Vec::new();
    if !req.pre_request_script.trim().is_empty() {
        events.push(json!({
            "listen": "prerequest",
            "script": { "type": "text/javascript", "exec": req.pre_request_script.lines().collect::<Vec<_>>() }
        }));
    }
    if !req.post_response_script.trim().is_empty() {
        events.push(json!({
            "listen": "test",
            "script": { "type": "text/javascript", "exec": req.post_response_script.lines().collect::<Vec<_>>() }
        }));
    }
    if !events.is_empty() {
        item["event"] = Value::Array(events);
    }
    if !req.examples.is_empty() {
        item["response"] = Value::Array(
            req.examples
                .iter()
                .map(|ex| {
                    json!({
                        "name": ex.name,
                        "status": ex.status_text,
                        "code": ex.status,
                        "header": ex.headers.iter().map(|h| json!({
                            "key": h.key,
                            "value": mask_header_if_needed(h, mask_secrets)
                        })).collect::<Vec<_>>(),
                        "body": ex.body
                    })
                })
                .collect(),
        );
    }
    item
}

fn build_postman_auth(auth: &AuthConfig, mask_secrets: bool) -> Option<Value> {
    match auth {
        AuthConfig::None | AuthConfig::Inherit => None,
        AuthConfig::Bearer { token } => Some(json!({
            "type": "bearer",
            "bearer": [{ "key": "token", "value": mask_value_if_needed(token, mask_secrets), "type": "string" }]
        })),
        AuthConfig::Basic { username, password } => Some(json!({
            "type": "basic",
            "basic": [
                {
                    "key": "username",
                    "value": if password.is_empty() { mask_value_if_needed(username, mask_secrets) } else { username.clone() },
                    "type": "string"
                },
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
        AuthConfig::AwsSigV4 { access_key, secret_key, region, service, session_token } => Some(json!({
            "type": "awsv4",
            "awsv4": [
                { "key": "accessKey", "value": access_key, "type": "string" },
                { "key": "secretKey", "value": mask_value_if_needed(secret_key, mask_secrets), "type": "string" },
                { "key": "region", "value": region, "type": "string" },
                { "key": "service", "value": service, "type": "string" },
                { "key": "sessionToken", "value": mask_value_if_needed(session_token, mask_secrets), "type": "string" }
            ]
        })),
        AuthConfig::JwtBearer { secret, algorithm, payload, header_prefix, in_location, query_param } => Some(json!({
            "type": "jwt",
            "jwt": [
                { "key": "secret", "value": mask_value_if_needed(secret, mask_secrets), "type": "string" },
                { "key": "algorithm", "value": algorithm, "type": "string" },
                { "key": "payload", "value": payload, "type": "string" },
                { "key": "headerPrefix", "value": header_prefix, "type": "string" },
                { "key": "addTokenTo", "value": in_location, "type": "string" },
                { "key": "queryParamKey", "value": query_param, "type": "string" }
            ]
        })),
        AuthConfig::Digest { username, password, realm, algorithm } => Some(json!({
            "type": "digest",
            "digest": [
                { "key": "username", "value": username, "type": "string" },
                { "key": "password", "value": mask_value_if_needed(password, mask_secrets), "type": "string" },
                { "key": "realm", "value": realm, "type": "string" },
                { "key": "algorithm", "value": algorithm, "type": "string" }
            ]
        })),
        AuthConfig::Hawk { id, key, algorithm, ext } => Some(json!({
            "type": "hawk",
            "hawk": [
                { "key": "authId", "value": id, "type": "string" },
                { "key": "authKey", "value": mask_value_if_needed(key, mask_secrets), "type": "string" },
                { "key": "algorithm", "value": algorithm, "type": "string" },
                { "key": "extraData", "value": ext, "type": "string" }
            ]
        })),
        AuthConfig::Ntlm { username, password, domain, workstation } => Some(json!({
            "type": "ntlm",
            "ntlm": [
                { "key": "username", "value": username, "type": "string" },
                { "key": "password", "value": mask_value_if_needed(password, mask_secrets), "type": "string" },
                { "key": "domain", "value": domain, "type": "string" },
                { "key": "workstation", "value": workstation, "type": "string" }
            ]
        })),
        AuthConfig::OAuth1 { consumer_key, consumer_secret, token, token_secret, signature_method, realm } => Some(json!({
            "type": "oauth1",
            "oauth1": [
                { "key": "consumerKey", "value": consumer_key, "type": "string" },
                { "key": "consumerSecret", "value": mask_value_if_needed(consumer_secret, mask_secrets), "type": "string" },
                { "key": "token", "value": token, "type": "string" },
                { "key": "tokenSecret", "value": mask_value_if_needed(token_secret, mask_secrets), "type": "string" },
                { "key": "signatureMethod", "value": signature_method, "type": "string" },
                { "key": "realm", "value": realm, "type": "string" }
            ]
        })),
        AuthConfig::AkamaiEdgeGrid { client_token, client_secret, access_token, headers_to_sign } => Some(json!({
            "type": "edgegrid",
            "edgegrid": [
                { "key": "clientToken", "value": client_token, "type": "string" },
                { "key": "clientSecret", "value": mask_value_if_needed(client_secret, mask_secrets), "type": "string" },
                { "key": "accessToken", "value": access_token, "type": "string" },
                { "key": "headersToSign", "value": headers_to_sign, "type": "string" }
            ]
        })),
    }
}

fn build_postman_body(body: &BodyConfig, mask_secrets: bool) -> Option<Value> {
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
                "key": f.key,
                "value": mask_param_if_needed(&f.key, &f.value, mask_secrets),
                "disabled": !f.enabled
            })).collect::<Vec<_>>()
        })),
        BodyConfig::Multipart { fields } => Some(json!({
            "mode": "formdata",
            "formdata": fields.iter().map(|f| {
                let mut entry = if f.field_type.eq_ignore_ascii_case("file") {
                    json!({ "key": f.key, "type": "file", "src": f.value, "disabled": !f.enabled })
                } else {
                    json!({
                        "key": f.key,
                        "type": "text",
                        "value": mask_param_if_needed(&f.key, &f.value, mask_secrets),
                        "disabled": !f.enabled
                    })
                };
                if !f.content_type.trim().is_empty() {
                    entry["contentType"] = Value::String(f.content_type.clone());
                }
                entry
            }).collect::<Vec<_>>()
        })),
        BodyConfig::Graphql { query, variables } => Some(json!({
            "mode": "graphql",
            "graphql": { "query": query, "variables": variables }
        })),
    }
}
