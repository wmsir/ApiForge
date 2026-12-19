use serde_json::{json, Value};

use crate::models::ExportFormat;
use crate::models_mcp::McpServerConfig;
use crate::mcp::security::{scrub_all_env_secrets, truncate_utf8_bytes};
use crate::mcp::tools::{
    env_vars_all_enabled_for_redaction, find_collection, load_workspace_collections,
    load_workspace_env_all, McpContext, MAX_MCP_TOOL_OUTPUT_BYTES,
};
use crate::net::redact::redact_request_for_history;
use crate::workspace::export::export_collection;

pub const MCP_PROTOCOL_VERSION: &str = "2025-03-26";

fn tool_def(
    name: &str,
    description: &str,
    input_schema: Value,
    read_only: bool,
    open_world: bool,
) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": input_schema,
        "annotations": {
            "readOnlyHint": read_only,
            "destructiveHint": false,
            "openWorldHint": open_world
        }
    })
}

pub fn build_tools_list(config: &McpServerConfig) -> Vec<Value> {
    let write_note = if config.allow_write { "" } else { " [requires write scope]" };
    let exec_note = if config.allow_execute { "" } else { " [requires execute scope]" };

    vec![
        tool_def(
            "list_collections",
            "List all API collections in the local workspace with IDs, names, descriptions, and request counts.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            true,
            false,
        ),
        tool_def(
            "search_endpoints",
            "Search endpoints across collections by keyword, HTTP method, or collection_id. Returns a compact summary list.",
            json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Case-insensitive substring matching name, URL, or description" },
                    "method": { "type": "string", "description": "HTTP method filter (e.g. GET, POST)" },
                    "collection_id": { "type": "string", "description": "Optional collection ID or file name" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 25 }
                }
            }),
            true,
            false,
        ),
        tool_def(
            "get_endpoint_detail",
            "Get the complete specification of a saved endpoint. All auth credentials, sensitive headers, and secret env values are redacted.",
            json!({
                "type": "object",
                "required": ["collection_id", "request_id"],
                "properties": {
                    "collection_id": { "type": "string" },
                    "request_id": { "type": "string" }
                }
            }),
            true,
            false,
        ),
        tool_def(
            "list_environments",
            "List environment profiles, active profile ID, and variable keys. Secret variable values are always redacted.",
            json!({ "type": "object", "properties": {}, "additionalProperties": false }),
            true,
            false,
        ),
        tool_def(
            "export_collection_openapi",
            "Export a collection as an OpenAPI 3.0.3 YAML document with all secrets redacted.",
            json!({
                "type": "object",
                "required": ["collection_id"],
                "properties": { "collection_id": { "type": "string" } }
            }),
            true,
            false,
        ),
        tool_def(
            "generate_code_snippet",
            "Generate a secret-redacted cURL snippet for a saved endpoint.",
            json!({
                "type": "object",
                "required": ["collection_id", "request_id"],
                "properties": {
                    "collection_id": { "type": "string" },
                    "request_id": { "type": "string" }
                }
            }),
            true,
            false,
        ),
        tool_def(
            "list_recent_history",
            "List recent sanitized HTTP request history entries (max 50).",
            json!({
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 }
                }
            }),
            true,
            false,
        ),
        tool_def(
            "upsert_endpoint",
            &format!("Create or update an API endpoint in a collection YAML file.{write_note}"),
            json!({
                "type": "object",
                "required": ["collection_id", "request"],
                "properties": {
                    "collection_id": { "type": "string" },
                    "request": {
                        "type": "object",
                        "required": ["name", "method", "url"],
                        "properties": {
                            "id": { "type": "string" },
                            "name": { "type": "string" },
                            "method": { "type": "string" },
                            "url": { "type": "string" },
                            "description": { "type": "string" },
                            "pathParams": { "type": "array" },
                            "params": { "type": "array" },
                            "headers": { "type": "array" },
                            "body": {}
                        }
                    }
                }
            }),
            false,
            false,
        ),
        tool_def(
            "upsert_mock_rule",
            &format!("Create or update a local Mock Server route rule.{write_note}"),
            json!({
                "type": "object",
                "required": ["rule"],
                "properties": {
                    "rule": {
                        "type": "object",
                        "required": ["name", "method", "path"],
                        "properties": {
                            "id": { "type": "string" },
                            "name": { "type": "string" },
                            "method": { "type": "string" },
                            "path": { "type": "string" },
                            "status": { "type": "integer", "default": 200 },
                            "delayMs": { "type": "integer", "default": 0 },
                            "body": { "type": "string" },
                            "matchPrefix": { "type": "boolean", "default": false },
                            "enabled": { "type": "boolean", "default": true }
                        }
                    }
                }
            }),
            false,
            false,
        ),
        tool_def(
            "send_saved_request",
            &format!("Execute a saved endpoint with SSRF protection, cookie jar disabled, and secret redaction.{exec_note}"),
            json!({
                "type": "object",
                "required": ["collection_id", "request_id"],
                "properties": {
                    "collection_id": { "type": "string" },
                    "request_id": { "type": "string" },
                    "env_id": { "type": "string" },
                    "path_params_override": {},
                    "params_override": {},
                    "body_override": {}
                }
            }),
            false,
            true,
        ),
        tool_def(
            "run_collection_tests",
            &format!("Execute all requests and assertions in a collection with pre-run SSRF validation.{exec_note}"),
            json!({
                "type": "object",
                "required": ["collection_id"],
                "properties": {
                    "collection_id": { "type": "string" },
                    "env_id": { "type": "string" },
                    "stop_on_failure": { "type": "boolean", "default": false }
                }
            }),
            false,
            true,
        ),
    ]
}

pub fn build_prompts_list() -> Vec<Value> {
    vec![
        json!({
            "name": "generate-api-client",
            "description": "Generate a strongly-typed API client SDK from a collection's OpenAPI specification.",
            "arguments": [
                { "name": "collection_id", "description": "Collection ID or filename", "required": true },
                { "name": "language", "description": "Target programming language (e.g. TypeScript, Python, Go)", "required": true }
            ]
        }),
        json!({
            "name": "debug-endpoint",
            "description": "Inspect a saved endpoint specification and diagnose request, auth, or payload issues.",
            "arguments": [
                { "name": "collection_id", "description": "Collection ID or filename", "required": true },
                { "name": "request_id", "description": "Saved request ID", "required": true }
            ]
        }),
        json!({
            "name": "write-api-tests",
            "description": "Design comprehensive positive, negative, and boundary test cases for a collection.",
            "arguments": [
                { "name": "collection_id", "description": "Collection ID or filename", "required": true }
            ]
        }),
    ]
}

pub fn build_prompt_messages(
    name: &str,
    args: &Value,
    ctx: &McpContext,
) -> Result<Value, (i32, String)> {
    let root = (ctx.workspace_root)();
    let env_vars = load_workspace_env_all(&root);
    let cols = load_workspace_collections(&root).map_err(|e| (-32603, e))?;

    match name {
        "generate-api-client" => {
            let col_id = req_arg_str(args, "collection_id")?;
            let language = args
                .get("language")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("TypeScript");
            let col = find_collection(&cols, col_id)
                .ok_or_else(|| (-32602, format!("collection not found: {col_id}")))?;
            let exported = export_collection(col, &env_vars, ExportFormat::OpenApi30, true)
                .map_err(|e| (-32603, e.to_string()))?;
            let scrubbed = scrub_all_env_secrets(&exported.content, &env_vars);
            let (spec, _) = truncate_utf8_bytes(&scrubbed, MAX_MCP_TOOL_OUTPUT_BYTES / 2);
            let text = format!(
                "Generate a clean, idiomatic {language} API client with request/response types, error handling, and Bearer/API-Key auth support for the '{}' collection based on this OpenAPI 3.0.3 spec:\n\n```yaml\n{spec}\n```",
                col.name
            );
            Ok(prompt_result(
                format!("Generate {language} API client for {}", col.name),
                text,
            ))
        }
        "debug-endpoint" => {
            let col_id = req_arg_str(args, "collection_id")?;
            let req_id = req_arg_str(args, "request_id")?;
            let col = find_collection(&cols, col_id)
                .ok_or_else(|| (-32602, format!("collection not found: {col_id}")))?;
            let spec = col
                .requests
                .iter()
                .find(|r| r.id == req_id)
                .ok_or_else(|| (-32602, format!("request not found: {req_id}")))?;
            let forced_env = env_vars_all_enabled_for_redaction(&env_vars);
            let safe = redact_request_for_history(spec, &forced_env);
            let raw_json = serde_json::to_string_pretty(&safe).unwrap_or_default();
            let scrubbed = scrub_all_env_secrets(&raw_json, &env_vars);
            let text = format!(
                "Review and debug the following API endpoint '{}' in collection '{}'. Check URL templates, headers, body schema, and assertions, and recommend fixes:\n\n```json\n{scrubbed}\n```",
                safe.name, col.name
            );
            Ok(prompt_result(format!("Debug endpoint {}", safe.name), text))
        }
        "write-api-tests" => {
            let col_id = req_arg_str(args, "collection_id")?;
            let col = find_collection(&cols, col_id)
                .ok_or_else(|| (-32602, format!("collection not found: {col_id}")))?;
            let exported = export_collection(col, &env_vars, ExportFormat::OpenApi30, true)
                .map_err(|e| (-32603, e.to_string()))?;
            let scrubbed = scrub_all_env_secrets(&exported.content, &env_vars);
            let (spec, _) = truncate_utf8_bytes(&scrubbed, MAX_MCP_TOOL_OUTPUT_BYTES / 2);
            let text = format!(
                "Design structured API test cases (status checks, JSON schema/field assertions, auth edge cases, and negative inputs) for the '{}' collection:\n\n```yaml\n{spec}\n```",
                col.name
            );
            Ok(prompt_result(format!("Write API tests for {}", col.name), text))
        }
        other => Err((-32602, format!("unknown prompt: {other}"))),
    }
}

fn req_arg_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, (i32, String)> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (-32602, format!("missing required prompt argument: {key}")))
}

fn prompt_result(description: String, text: String) -> Value {
    json!({
        "description": description,
        "messages": [
            {
                "role": "user",
                "content": { "type": "text", "text": text }
            }
        ]
    })
}
