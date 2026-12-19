use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};

use crate::mcp::security::{scrub_all_env_secrets, truncate_utf8_bytes};
use crate::mcp::tools_exec::{handle_run_collection_tests, handle_send_saved_request};
use crate::mcp::tools_read::{
    tool_export_openapi, tool_generate_snippet, tool_list_environments, tool_list_recent_history,
};
use crate::mcp::tools_write::{handle_upsert_endpoint, handle_upsert_mock_rule};
use crate::models::{CollectionFile, EnvVariable, HistoryEntry, MockRule};
use crate::models_mcp::McpServerConfig;
use crate::net::redact::{redact_request_for_history, redact_url_query};
use crate::net::runner::CollectionRunner;
use crate::workspace::yaml_store;

pub use crate::mcp::tools_read::{handle_resources_list, handle_resources_read};

pub const MAX_MCP_TOOL_OUTPUT_BYTES: usize = 64 * 1024;
pub const RPC_ERR_PERMISSION_DENIED: i32 = -32003;
pub const RPC_ERR_INVALID_PARAMS: i32 = -32602;

#[derive(Clone)]
pub struct McpContext {
    pub workspace_root: Arc<dyn Fn() -> PathBuf + Send + Sync>,
    pub list_history: Arc<dyn Fn() -> Vec<HistoryEntry> + Send + Sync>,
    pub get_mock_rules: Arc<dyn Fn() -> Vec<MockRule> + Send + Sync>,
    pub update_mock_rules: Arc<dyn Fn(Vec<MockRule>) + Send + Sync>,
    pub runner: Arc<CollectionRunner>,
    pub on_workspace_changed: Arc<dyn Fn() + Send + Sync>,
    pub blocked_local_ports: Arc<dyn Fn() -> Vec<u16> + Send + Sync>,
}

pub struct ToolDispatchResult {
    pub tool_name: String,
    pub rpc_result: Result<Value, (i32, String)>,
    pub audit_status: &'static str,
    pub audit_summary: String,
}

pub(crate) fn load_workspace_collections(root: &Path) -> Result<Vec<CollectionFile>, String> {
    yaml_store::ensure_workspace_dir(root).map_err(|e| e.to_string())?;
    yaml_store::list_collections(root).map_err(|e| e.to_string())
}

pub(crate) fn load_workspace_env_all(root: &Path) -> Vec<EnvVariable> {
    yaml_store::load_environments(root)
        .map(|envs| envs.profiles.into_iter().flat_map(|p| p.variables).collect())
        .unwrap_or_default()
}

pub(crate) fn env_vars_all_enabled_for_redaction(vars: &[EnvVariable]) -> Vec<EnvVariable> {
    vars.iter()
        .filter(|v| v.secret && !v.value.is_empty())
        .map(|v| EnvVariable {
            key: v.key.clone(),
            value: v.value.clone(),
            secret: true,
            enabled: true,
        })
        .collect()
}

pub(crate) fn find_collection<'a>(cols: &'a [CollectionFile], id: &str) -> Option<&'a CollectionFile> {
    cols.iter().find(|c| c.id == id || c.file_name == id)
}

pub(crate) fn tool_ok_text(
    tool_name: &str,
    raw_text: String,
    env_vars: &[EnvVariable],
    summary: String,
) -> ToolDispatchResult {
    let scrubbed = scrub_all_env_secrets(&raw_text, env_vars);
    let safe_summary = scrub_all_env_secrets(&summary, env_vars);
    let (final_text, truncated) = truncate_utf8_bytes(&scrubbed, MAX_MCP_TOOL_OUTPUT_BYTES);
    let text = if truncated {
        let suffix = "\n...[truncated at 64 KiB]";
        let (head, _) = truncate_utf8_bytes(
            &final_text,
            MAX_MCP_TOOL_OUTPUT_BYTES.saturating_sub(suffix.len()),
        );
        format!("{head}{suffix}")
    } else {
        final_text
    };
    ToolDispatchResult {
        tool_name: tool_name.to_string(),
        rpc_result: Ok(json!({
            "content": [{ "type": "text", "text": text }],
            "isError": false
        })),
        audit_status: "ok",
        audit_summary: safe_summary,
    }
}

pub(crate) fn tool_ok_json(
    tool_name: &str,
    payload: Value,
    env_vars: &[EnvVariable],
    summary: String,
) -> ToolDispatchResult {
    let serialized = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".to_string());
    tool_ok_text(tool_name, serialized, env_vars, summary)
}

pub(crate) fn tool_denied(
    tool_name: &str,
    reason: String,
    env_vars: &[EnvVariable],
) -> ToolDispatchResult {
    let safe = scrub_all_env_secrets(&reason, env_vars);
    ToolDispatchResult {
        tool_name: tool_name.to_string(),
        rpc_result: Err((RPC_ERR_PERMISSION_DENIED, safe.clone())),
        audit_status: "denied",
        audit_summary: safe,
    }
}

pub(crate) fn tool_err(
    tool_name: &str,
    reason: String,
    env_vars: &[EnvVariable],
) -> ToolDispatchResult {
    let safe = scrub_all_env_secrets(&reason, env_vars);
    ToolDispatchResult {
        tool_name: tool_name.to_string(),
        rpc_result: Ok(json!({
            "content": [{ "type": "text", "text": safe }],
            "isError": true
        })),
        audit_status: "error",
        audit_summary: safe,
    }
}

pub(crate) fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("missing required parameter: {key}"))
}

pub async fn handle_tool_call(
    params: &Value,
    config: &McpServerConfig,
    ctx: &McpContext,
) -> ToolDispatchResult {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return ToolDispatchResult {
            tool_name: String::new(),
            rpc_result: Err((RPC_ERR_INVALID_PARAMS, "missing tool name".into())),
            audit_status: "error",
            audit_summary: "missing tool name".into(),
        };
    };
    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

    match name {
        "list_collections" => tool_list_collections(ctx),
        "search_endpoints" => tool_search_endpoints(&args, ctx),
        "get_endpoint_detail" => tool_get_endpoint_detail(&args, ctx),
        "list_environments" => tool_list_environments(ctx),
        "export_collection_openapi" => tool_export_openapi(&args, ctx),
        "generate_code_snippet" => tool_generate_snippet(&args, ctx),
        "list_recent_history" => tool_list_recent_history(&args, ctx),
        "upsert_endpoint" => handle_upsert_endpoint(&args, config, ctx),
        "upsert_mock_rule" => handle_upsert_mock_rule(&args, config, ctx),
        "send_saved_request" => handle_send_saved_request(&args, config, ctx).await,
        "run_collection_tests" => handle_run_collection_tests(&args, config, ctx).await,
        other => ToolDispatchResult {
            tool_name: other.to_string(),
            rpc_result: Err((RPC_ERR_INVALID_PARAMS, format!("unknown tool: {other}"))),
            audit_status: "error",
            audit_summary: format!("unknown tool: {other}"),
        },
    }
}

fn tool_list_collections(ctx: &McpContext) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    let cols = match load_workspace_collections(&root) {
        Ok(c) => c,
        Err(e) => return tool_err("list_collections", e, &env_vars),
    };
    let items: Vec<Value> = cols
        .iter()
        .map(|c| {
            json!({
                "id": c.id,
                "name": c.name,
                "fileName": c.file_name,
                "description": c.description,
                "requestCount": c.requests.len()
            })
        })
        .collect();
    let count = items.len();
    tool_ok_json(
        "list_collections",
        json!({ "collections": items }),
        &env_vars,
        format!("listed {count} collection(s)"),
    )
}

fn tool_search_endpoints(args: &Value, ctx: &McpContext) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    let cols = match load_workspace_collections(&root) {
        Ok(c) => c,
        Err(e) => return tool_err("search_endpoints", e, &env_vars),
    };
    let query = args.get("query").and_then(Value::as_str).unwrap_or("").trim().to_ascii_lowercase();
    let method_filter = args
        .get("method")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase);
    let col_filter = args.get("collection_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(25).clamp(1, 100) as usize;

    let mut matched = Vec::new();
    let mut total = 0usize;
    for col in &cols {
        if let Some(cid) = col_filter {
            if col.id != cid && col.file_name != cid {
                continue;
            }
        }
        for req in &col.requests {
            if let Some(ref m) = method_filter {
                if !req.method.eq_ignore_ascii_case(m) {
                    continue;
                }
            }
            let safe_url = redact_url_query(&scrub_all_env_secrets(&req.url, &env_vars));
            let safe_desc = scrub_all_env_secrets(&req.description, &env_vars);
            let safe_name = scrub_all_env_secrets(&req.name, &env_vars);
            if !query.is_empty() {
                let hay = format!("{safe_name} {safe_url} {safe_desc} {}", req.id).to_ascii_lowercase();
                if !hay.contains(&query) {
                    continue;
                }
            }
            total += 1;
            if matched.len() < limit {
                matched.push(json!({
                    "collectionId": col.id,
                    "collectionName": col.name,
                    "requestId": req.id,
                    "name": safe_name,
                    "method": req.method.to_ascii_uppercase(),
                    "url": safe_url,
                    "description": safe_desc
                }));
            }
        }
    }
    let returned = matched.len();
    tool_ok_json(
        "search_endpoints",
        json!({ "total": total, "returned": returned, "endpoints": matched }),
        &env_vars,
        format!("matched {total} endpoint(s), returned {returned}"),
    )
}

fn tool_get_endpoint_detail(args: &Value, ctx: &McpContext) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    let col_id = match req_str(args, "collection_id") {
        Ok(v) => v,
        Err(e) => return tool_err("get_endpoint_detail", e, &env_vars),
    };
    let req_id = match req_str(args, "request_id") {
        Ok(v) => v,
        Err(e) => return tool_err("get_endpoint_detail", e, &env_vars),
    };
    let cols = match load_workspace_collections(&root) {
        Ok(c) => c,
        Err(e) => return tool_err("get_endpoint_detail", e, &env_vars),
    };
    let Some(col) = find_collection(&cols, col_id) else {
        return tool_err("get_endpoint_detail", format!("collection not found: {col_id}"), &env_vars);
    };
    let Some(req) = col.requests.iter().find(|r| r.id == req_id) else {
        return tool_err("get_endpoint_detail", format!("request not found: {req_id}"), &env_vars);
    };
    let forced_env = env_vars_all_enabled_for_redaction(&env_vars);
    let safe_req = redact_request_for_history(req, &forced_env);
    tool_ok_json(
        "get_endpoint_detail",
        json!({ "collectionId": col.id, "collectionName": col.name, "endpoint": safe_req }),
        &env_vars,
        format!("returned endpoint {req_id} from {col_id}"),
    )
}
