use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::error::ApiForgeError;
use crate::mcp::tools::McpContext;
use crate::models_mcp::{
    McpAuditEntry, McpClientCallResult, McpClientConnectRequest, McpClientSessionInfo,
    McpServerConfig, McpServerStatus,
};
use crate::state::AppState;

pub const MCP_AUDIT_EVENT: &str = "apiforge://mcp-audit";
pub const MCP_WORKSPACE_CHANGED_EVENT: &str = "apiforge://mcp-workspace-changed";
pub const MCP_CLIENT_LOG_EVENT: &str = "apiforge://mcp-client-log";

fn build_mcp_context(app: &AppHandle, state: &AppState) -> McpContext {
    let app_ws = app.clone();
    let app_hist = app.clone();
    let app_mock_get = app.clone();
    let app_mock_set = app.clone();
    let app_ports = app.clone();
    McpContext {
        workspace_root: Arc::new(move || app_ws.state::<AppState>().workspace_root()),
        list_history: Arc::new(move || app_hist.state::<AppState>().list_history()),
        get_mock_rules: Arc::new(move || app_mock_get.state::<AppState>().mock.status().rules),
        update_mock_rules: Arc::new(move |rules| {
            let _ = app_mock_set.state::<AppState>().mock.update_rules(rules);
        }),
        runner: Arc::clone(&state.runner),
        on_workspace_changed: Arc::new(|| {}),
        blocked_local_ports: Arc::new(move || {
            let st = app_ports.state::<AppState>();
            let mut ports = Vec::with_capacity(2);
            let mcp_st = st.mcp_server.status();
            if mcp_st.running {
                ports.push(mcp_st.port);
            }
            let proxy_st = st.proxy.status();
            if proxy_st.running {
                ports.push(proxy_st.port);
            }
            ports
        }),
    }
}

#[tauri::command]
pub fn mcp_server_status(state: State<'_, AppState>) -> McpServerStatus {
    state.mcp_server.status()
}

#[tauri::command]
pub async fn mcp_server_start(
    app: AppHandle,
    state: State<'_, AppState>,
    config: Option<McpServerConfig>,
) -> Result<McpServerStatus, ApiForgeError> {
    let effective_cfg = config.unwrap_or_else(|| state.mcp_server.status().config);
    let ctx = build_mcp_context(&app, &state);
    let audit_handle = app.clone();
    let ws_handle = app.clone();
    state
        .mcp_server
        .start(
            effective_cfg,
            ctx,
            move |entry| {
                let _ = audit_handle.emit(MCP_AUDIT_EVENT, entry);
            },
            move || {
                let _ = ws_handle.emit(MCP_WORKSPACE_CHANGED_EVENT, json!({ "source": "mcp" }));
            },
        )
        .await
}

#[tauri::command]
pub fn mcp_server_stop(state: State<'_, AppState>) -> McpServerStatus {
    state.mcp_server.stop();
    state.mcp_server.status()
}

#[tauri::command]
pub fn mcp_server_rotate_token(state: State<'_, AppState>) -> McpServerStatus {
    state.mcp_server.rotate_token()
}

#[tauri::command]
pub fn mcp_server_update_config(
    state: State<'_, AppState>,
    config: McpServerConfig,
) -> McpServerStatus {
    state.mcp_server.update_config(config)
}

#[tauri::command]
pub fn mcp_server_list_audit(state: State<'_, AppState>) -> Vec<McpAuditEntry> {
    state.mcp_server.list_audit()
}

#[tauri::command]
pub fn mcp_server_clear_audit(state: State<'_, AppState>) -> McpServerStatus {
    state.mcp_server.clear_audit();
    state.mcp_server.status()
}

#[tauri::command]
pub async fn mcp_client_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    request: McpClientConnectRequest,
) -> Result<McpClientSessionInfo, ApiForgeError> {
    let handle = app.clone();
    state
        .mcp_client
        .connect(request, move |entry| {
            let _ = handle.emit(MCP_CLIENT_LOG_EVENT, entry);
        })
        .await
}

#[tauri::command]
pub fn mcp_client_disconnect(state: State<'_, AppState>, session_id: String) -> bool {
    state.mcp_client.disconnect(&session_id)
}

#[tauri::command]
pub async fn mcp_client_call_tool(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    args: Option<Value>,
) -> Result<McpClientCallResult, ApiForgeError> {
    let handle = app.clone();
    state
        .mcp_client
        .call_tool(&session_id, &name, args.unwrap_or_else(|| json!({})), move |entry| {
            let _ = handle.emit(MCP_CLIENT_LOG_EVENT, entry);
        })
        .await
}

#[tauri::command]
pub async fn mcp_client_read_resource(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    uri: String,
) -> Result<McpClientCallResult, ApiForgeError> {
    let handle = app.clone();
    state
        .mcp_client
        .read_resource(&session_id, &uri, move |entry| {
            let _ = handle.emit(MCP_CLIENT_LOG_EVENT, entry);
        })
        .await
}

#[tauri::command]
pub async fn mcp_client_get_prompt(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    name: String,
    args: Option<Value>,
) -> Result<McpClientCallResult, ApiForgeError> {
    let handle = app.clone();
    state
        .mcp_client
        .get_prompt(&session_id, &name, args.unwrap_or_else(|| json!({})), move |entry| {
            let _ = handle.emit(MCP_CLIENT_LOG_EVENT, entry);
        })
        .await
}
