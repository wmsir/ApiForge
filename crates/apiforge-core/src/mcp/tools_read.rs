use std::path::Path;

use serde_json::{json, Value};

use crate::mcp::security::{scrub_all_env_secrets, truncate_utf8_bytes};
use crate::mcp::tools::{
    env_vars_all_enabled_for_redaction, find_collection, load_workspace_collections,
    load_workspace_env_all, req_str, tool_err, tool_ok_json, tool_ok_text, McpContext,
    ToolDispatchResult, MAX_MCP_TOOL_OUTPUT_BYTES, RPC_ERR_INVALID_PARAMS,
};
use crate::models::{EnvVariable, ExportFormat};
use crate::net::http_exec::apply_collection_defaults;
use crate::net::redact::{redact_request_for_history, redact_url_query, REDACTED_VALUE};
use crate::workspace::curl::export_curl;
use crate::workspace::env::redact_env_for_export;
use crate::workspace::export::export_collection;
use crate::workspace::yaml_store;

fn redacted_environments_json(root: &Path) -> Result<(Value, Vec<EnvVariable>), String> {
    yaml_store::ensure_workspace_dir(root).map_err(|e| e.to_string())?;
    let envs = yaml_store::load_environments(root).map_err(|e| e.to_string())?;
    let all_vars: Vec<EnvVariable> = envs
        .profiles
        .iter()
        .flat_map(|p| p.variables.clone())
        .collect();
    let profiles: Vec<Value> = envs
        .profiles
        .iter()
        .map(|p| {
            let vars: Vec<Value> = p
                .variables
                .iter()
                .map(|v| {
                    let safe_val = if v.secret {
                        if v.value.is_empty() { String::new() } else { REDACTED_VALUE.to_string() }
                    } else {
                        v.value.clone()
                    };
                    json!({ "key": v.key, "value": safe_val, "secret": v.secret, "enabled": v.enabled })
                })
                .collect();
            json!({ "id": p.id, "name": p.name, "variables": vars })
        })
        .collect();
    Ok((json!({ "activeId": envs.active_id, "profiles": profiles }), all_vars))
}

pub fn tool_list_environments(ctx: &McpContext) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    match redacted_environments_json(&root) {
        Ok((val, all_vars)) => {
            let count = val.get("profiles").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
            tool_ok_json(
                "list_environments",
                val,
                &all_vars,
                format!("listed {count} environment profile(s)"),
            )
        }
        Err(e) => tool_err("list_environments", e, &[]),
    }
}

pub fn tool_export_openapi(args: &Value, ctx: &McpContext) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    let col_id = match req_str(args, "collection_id") {
        Ok(v) => v,
        Err(e) => return tool_err("export_collection_openapi", e, &env_vars),
    };
    let cols = match load_workspace_collections(&root) {
        Ok(c) => c,
        Err(e) => return tool_err("export_collection_openapi", e, &env_vars),
    };
    let Some(col) = find_collection(&cols, col_id) else {
        return tool_err("export_collection_openapi", format!("collection not found: {col_id}"), &env_vars);
    };
    match export_collection(col, &env_vars, ExportFormat::OpenApi30, true) {
        Ok(res) => tool_ok_text(
            "export_collection_openapi",
            res.content,
            &env_vars,
            format!("exported OpenAPI 3.0.3 for {}", col.id),
        ),
        Err(e) => tool_err("export_collection_openapi", e.to_string(), &env_vars),
    }
}

pub fn tool_generate_snippet(args: &Value, ctx: &McpContext) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    let col_id = match req_str(args, "collection_id") {
        Ok(v) => v,
        Err(e) => return tool_err("generate_code_snippet", e, &env_vars),
    };
    let req_id = match req_str(args, "request_id") {
        Ok(v) => v,
        Err(e) => return tool_err("generate_code_snippet", e, &env_vars),
    };
    let cols = match load_workspace_collections(&root) {
        Ok(c) => c,
        Err(e) => return tool_err("generate_code_snippet", e, &env_vars),
    };
    let Some(col) = find_collection(&cols, col_id) else {
        return tool_err("generate_code_snippet", format!("collection not found: {col_id}"), &env_vars);
    };
    let Some(req) = col.requests.iter().find(|r| r.id == req_id) else {
        return tool_err("generate_code_snippet", format!("request not found: {req_id}"), &env_vars);
    };
    let active_vars = yaml_store::load_environments(&root)
        .ok()
        .and_then(|envs| {
            envs.profiles
                .iter()
                .find(|p| p.id == envs.active_id)
                .or_else(|| envs.profiles.first())
                .map(|p| redact_env_for_export(&p.variables))
        })
        .unwrap_or_default();
    let forced_env = env_vars_all_enabled_for_redaction(&env_vars);
    let merged = apply_collection_defaults(req, Some(&col.auth), Some(&col.headers));
    let safe_req = redact_request_for_history(&merged, &forced_env);
    let curl = export_curl(&safe_req, &active_vars, true);
    tool_ok_text(
        "generate_code_snippet",
        curl,
        &env_vars,
        format!("generated cURL snippet for {req_id}"),
    )
}

pub fn tool_list_recent_history(args: &Value, ctx: &McpContext) -> ToolDispatchResult {
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(20).clamp(1, 50) as usize;
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    let forced_env = env_vars_all_enabled_for_redaction(&env_vars);
    let items: Vec<Value> = (ctx.list_history)()
        .into_iter()
        .take(limit)
        .map(|entry| {
            let safe_req = redact_request_for_history(&entry.request, &forced_env);
            json!({
                "id": entry.id,
                "timestampMs": entry.timestamp_ms,
                "method": entry.method,
                "url": redact_url_query(&scrub_all_env_secrets(&entry.url, &env_vars)),
                "status": entry.status,
                "durationMs": entry.duration_ms,
                "sizeBytes": entry.size_bytes,
                "requestName": safe_req.name
            })
        })
        .collect();
    let count = items.len();
    tool_ok_json(
        "list_recent_history",
        json!({ "entries": items }),
        &env_vars,
        format!("returned {count} history entry(ies)"),
    )
}

pub fn handle_resources_list(ctx: &McpContext) -> Result<Value, (i32, String)> {
    let root = (ctx.workspace_root)();
    let cols = load_workspace_collections(&root).map_err(|e| (-32603, e))?;
    let mut resources: Vec<Value> = cols
        .iter()
        .map(|c| {
            json!({
                "uri": format!("apiforge://collections/{}", c.id),
                "name": c.name,
                "description": c.description,
                "mimeType": "application/yaml"
            })
        })
        .collect();
    resources.push(json!({
        "uri": "apiforge://environments",
        "name": "Environments",
        "description": "Workspace environment profiles with secret values redacted",
        "mimeType": "application/json"
    }));
    Ok(json!({ "resources": resources }))
}

pub fn handle_resources_read(params: &Value, ctx: &McpContext) -> Result<Value, (i32, String)> {
    let uri = params
        .get("uri")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (RPC_ERR_INVALID_PARAMS, "missing required parameter: uri".into()))?;
    let root = (ctx.workspace_root)();

    if uri == "apiforge://environments" {
        let (val, all_vars) = redacted_environments_json(&root).map_err(|e| (-32603, e))?;
        let raw = serde_json::to_string_pretty(&val).unwrap_or_else(|_| "{}".into());
        let scrubbed = scrub_all_env_secrets(&raw, &all_vars);
        let (text, _) = truncate_utf8_bytes(&scrubbed, MAX_MCP_TOOL_OUTPUT_BYTES);
        return Ok(json!({
            "contents": [{ "uri": uri, "mimeType": "application/json", "text": text }]
        }));
    }

    if let Some(col_id) = uri.strip_prefix("apiforge://collections/") {
        let env_vars = load_workspace_env_all(&root);
        let cols = load_workspace_collections(&root).map_err(|e| (-32603, e))?;
        let col = find_collection(&cols, col_id)
            .ok_or_else(|| (RPC_ERR_INVALID_PARAMS, format!("collection not found: {col_id}")))?;
        let exported = export_collection(col, &env_vars, ExportFormat::OpenApi30, true)
            .map_err(|e| (-32603, scrub_all_env_secrets(&e.to_string(), &env_vars)))?;
        let scrubbed = scrub_all_env_secrets(&exported.content, &env_vars);
        let (text, _) = truncate_utf8_bytes(&scrubbed, MAX_MCP_TOOL_OUTPUT_BYTES);
        return Ok(json!({
            "contents": [{ "uri": uri, "mimeType": "application/yaml", "text": text }]
        }));
    }

    Err((RPC_ERR_INVALID_PARAMS, format!("resource not found: {uri}")))
}
