use std::str::FromStr;

use reqwest::Method;
use serde_json::{json, Value};

use crate::mcp::tools::{
    env_vars_all_enabled_for_redaction, find_collection, load_workspace_collections,
    load_workspace_env_all, req_str, tool_denied, tool_err, tool_ok_json, McpContext,
    ToolDispatchResult,
};
use crate::models::{AuthConfig, BodyConfig, HttpRequestSpec, KeyValueItem, MockRule};
use crate::models_mcp::McpServerConfig;
use crate::net::redact::redact_request_for_history;
use crate::workspace::yaml_store;

const MAX_MOCK_RULES: usize = 200;

pub fn handle_upsert_endpoint(
    args: &Value,
    config: &McpServerConfig,
    ctx: &McpContext,
) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    if !config.allow_write {
        return tool_denied("upsert_endpoint", "write scope is disabled in MCP server settings".into(), &env_vars);
    }
    let col_id = match req_str(args, "collection_id") {
        Ok(v) => v,
        Err(e) => return tool_err("upsert_endpoint", e, &env_vars),
    };
    let Some(req_obj) = args.get("request").and_then(Value::as_object) else {
        return tool_err("upsert_endpoint", "missing request object".into(), &env_vars);
    };
    let method = req_obj.get("method").and_then(Value::as_str).unwrap_or("").trim().to_ascii_uppercase();
    if Method::from_str(&method).is_err() {
        return tool_err("upsert_endpoint", format!("invalid HTTP method: {method}"), &env_vars);
    }
    let url = req_obj.get("url").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if url.is_empty() || url.chars().any(|c| matches!(c, '\r' | '\n' | '\0')) {
        return tool_err("upsert_endpoint", "invalid or empty request url".into(), &env_vars);
    }
    if !url.starts_with("{{") && !url.starts_with("http://") && !url.starts_with("https://") {
        return tool_err("upsert_endpoint", "request url must start with http://, https://, or {{variable}}".into(), &env_vars);
    }
    let name = req_obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{method} {url}"));
    let req_id = req_obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("req-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]));

    let cols = match load_workspace_collections(&root) {
        Ok(c) => c,
        Err(e) => return tool_err("upsert_endpoint", e, &env_vars),
    };
    let Some(mut col) = find_collection(&cols, col_id).cloned() else {
        return tool_err("upsert_endpoint", format!("collection not found: {col_id}"), &env_vars);
    };

    let existing = col.requests.iter().position(|r| r.id == req_id);
    let created = existing.is_none();
    let prev = existing.map(|i| col.requests[i].clone());
    let description = req_obj
        .get("description")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| prev.as_ref().map(|p| p.description.clone()))
        .unwrap_or_default();
    let path_params = parse_kv_opt(req_obj.get("pathParams").or_else(|| req_obj.get("path_params")))
        .or_else(|| prev.as_ref().map(|p| p.path_params.clone()))
        .unwrap_or_default();
    let params = parse_kv_opt(req_obj.get("params"))
        .or_else(|| prev.as_ref().map(|p| p.params.clone()))
        .unwrap_or_default();
    let headers = parse_kv_opt(req_obj.get("headers"))
        .or_else(|| prev.as_ref().map(|p| p.headers.clone()))
        .unwrap_or_default();
    let body = match req_obj.get("body") {
        Some(v) => match parse_body_config(v) {
            Ok(b) => b,
            Err(reason) => return tool_denied("upsert_endpoint", reason, &env_vars),
        },
        None => prev.as_ref().map(|p| p.body.clone()).unwrap_or_default(),
    };

    let spec = HttpRequestSpec {
        id: req_id.clone(),
        name,
        method,
        url,
        path_params,
        params,
        headers,
        auth: prev.as_ref().map(|p| p.auth.clone()).unwrap_or(AuthConfig::None),
        body,
        assertions: prev.as_ref().map(|p| p.assertions.clone()).unwrap_or_default(),
        extractors: prev.as_ref().map(|p| p.extractors.clone()).unwrap_or_default(),
        examples: prev.as_ref().map(|p| p.examples.clone()).unwrap_or_default(),
        timeout_ms: prev.as_ref().map(|p| p.timeout_ms).unwrap_or(15_000),
        follow_redirects: prev.as_ref().map(|p| p.follow_redirects).unwrap_or(true),
        verify_tls: prev.as_ref().map(|p| p.verify_tls).unwrap_or(true),
        use_cookie_jar: prev.as_ref().map(|p| p.use_cookie_jar).unwrap_or(false),
        description,
        pre_request_script: prev.as_ref().map(|p| p.pre_request_script.clone()).unwrap_or_default(),
        post_response_script: prev.as_ref().map(|p| p.post_response_script.clone()).unwrap_or_default(),
        status_tag: prev.as_ref().map(|p| p.status_tag.clone()).unwrap_or_default(),
    };

    if let Some(idx) = existing {
        col.requests[idx] = spec.clone();
    } else {
        col.requests.push(spec.clone());
    }
    if let Err(e) = yaml_store::save_collection(&root, &col) {
        return tool_err("upsert_endpoint", e.to_string(), &env_vars);
    }
    (ctx.on_workspace_changed)();

    let forced_env = env_vars_all_enabled_for_redaction(&env_vars);
    let safe_spec = redact_request_for_history(&spec, &forced_env);
    let action = if created { "created" } else { "updated" };
    tool_ok_json(
        "upsert_endpoint",
        json!({ "collectionId": col.id, "requestId": req_id, "created": created, "endpoint": safe_spec }),
        &env_vars,
        format!("{action} endpoint {req_id} in {}", col.id),
    )
}

pub fn handle_upsert_mock_rule(
    args: &Value,
    config: &McpServerConfig,
    ctx: &McpContext,
) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    if !config.allow_write {
        return tool_denied("upsert_mock_rule", "write scope is disabled in MCP server settings".into(), &env_vars);
    }
    let Some(obj) = args.get("rule").and_then(Value::as_object) else {
        return tool_err("upsert_mock_rule", "missing rule object".into(), &env_vars);
    };
    let method = obj.get("method").and_then(Value::as_str).unwrap_or("GET").trim().to_ascii_uppercase();
    if method != "ANY" && Method::from_str(&method).is_err() {
        return tool_err("upsert_mock_rule", format!("invalid mock method: {method}"), &env_vars);
    }
    let raw_path = obj.get("path").and_then(Value::as_str).unwrap_or("").trim();
    if raw_path.is_empty() {
        return tool_err("upsert_mock_rule", "mock rule path is required".into(), &env_vars);
    }
    let path = if raw_path.starts_with('/') { raw_path.to_string() } else { format!("/{raw_path}") };
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("mock-{}", &uuid::Uuid::new_v4().simple().to_string()[..10]));
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{method} {path}"));
    let status = obj.get("status").and_then(Value::as_u64).unwrap_or(200).clamp(100, 599) as u16;
    let delay_ms = obj.get("delayMs").or_else(|| obj.get("delay_ms")).and_then(Value::as_u64).unwrap_or(0).min(30_000);
    let match_prefix = obj.get("matchPrefix").or_else(|| obj.get("match_prefix")).and_then(Value::as_bool).unwrap_or(false);
    let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    let body = obj.get("body").and_then(Value::as_str).unwrap_or("{}").to_string();
    let headers = parse_kv_opt(obj.get("headers")).unwrap_or_else(|| {
        vec![KeyValueItem { key: "Content-Type".into(), value: "application/json".into(), enabled: true }]
    });

    let mut rules = (ctx.get_mock_rules)();
    let existing = rules.iter().position(|r| r.id == id);
    let created = existing.is_none();
    let hit_count = existing.map(|i| rules[i].hit_count).unwrap_or(0);
    let rule = MockRule {
        id: id.clone(), name, method, path, match_prefix, status, delay_ms, headers, body, enabled, hit_count,
    };
    if let Some(idx) = existing {
        rules[idx] = rule.clone();
    } else {
        if rules.len() >= MAX_MOCK_RULES {
            return tool_err("upsert_mock_rule", "mock rule limit (200) reached".into(), &env_vars);
        }
        rules.push(rule.clone());
    }
    (ctx.update_mock_rules)(rules);
    (ctx.on_workspace_changed)();

    let action = if created { "created" } else { "updated" };
    tool_ok_json(
        "upsert_mock_rule",
        json!({ "created": created, "rule": rule }),
        &env_vars,
        format!("{action} mock rule {id}"),
    )
}

pub(crate) fn parse_kv_opt(val: Option<&Value>) -> Option<Vec<KeyValueItem>> {
    let v = val?;
    if let Some(arr) = v.as_array() {
        let items = arr
            .iter()
            .filter_map(|item| {
                let key = item.get("key")?.as_str()?.trim().to_string();
                if key.is_empty() { return None; }
                let value = item.get("value").and_then(Value::as_str).unwrap_or("").to_string();
                let enabled = item.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                Some(KeyValueItem { key, value, enabled })
            })
            .collect();
        return Some(items);
    }
    if let Some(map) = v.as_object() {
        let items = map
            .iter()
            .filter(|(k, _)| !k.trim().is_empty())
            .map(|(k, val)| KeyValueItem {
                key: k.trim().to_string(),
                value: match val {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                },
                enabled: true,
            })
            .collect();
        return Some(items);
    }
    None
}

/// Parses a `BodyConfig` from MCP JSON, strictly rejecting multipart non-text (file) fields.
pub(crate) fn parse_body_config(val: &Value) -> Result<BodyConfig, String> {
    if val.is_null() {
        return Ok(BodyConfig::None);
    }
    if let Some(s) = val.as_str() {
        return Ok(BodyConfig::Json { content: s.to_string() });
    }
    if val.get("mode").is_some() {
        let parsed = serde_json::from_value::<BodyConfig>(val.clone())
            .map_err(|e| format!("invalid request body config: {e}"))?;
        if let BodyConfig::Multipart { ref fields } = parsed {
            if fields.iter().any(|f| !f.field_type.trim().eq_ignore_ascii_case("text")) {
                return Err("multipart file fields are forbidden via MCP".to_string());
            }
        }
        return Ok(parsed);
    }
    Ok(BodyConfig::Json {
        content: serde_json::to_string_pretty(val).unwrap_or_else(|_| val.to_string()),
    })
}
