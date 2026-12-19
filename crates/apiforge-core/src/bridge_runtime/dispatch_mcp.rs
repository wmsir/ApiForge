use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::mcp::tools::McpContext;
use crate::models_mcp::{McpClientConnectRequest, McpServerConfig};
use crate::state::AppState;

use super::dispatch::{parse_args, to_val};
use super::{
    push_control_to_clients, ClientMap, MCP_AUDIT_EVENT, MCP_CLIENT_LOG_EVENT,
    MCP_WORKSPACE_CHANGED_EVENT,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpServerStartArgs {
    #[serde(default)]
    config: Option<McpServerConfig>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpServerUpdateConfigArgs {
    config: McpServerConfig,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpClientConnectArgs {
    request: McpClientConnectRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpClientSessionArgs {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpClientCallToolArgs {
    session_id: String,
    name: String,
    #[serde(default)]
    args: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpClientReadResourceArgs {
    session_id: String,
    uri: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpClientGetPromptArgs {
    session_id: String,
    name: String,
    #[serde(default)]
    args: Option<Value>,
}

fn build_mcp_context(state: &Arc<AppState>) -> McpContext {
    let s_ws = Arc::clone(state);
    let s_hist = Arc::clone(state);
    let s_mock_get = Arc::clone(state);
    let s_mock_set = Arc::clone(state);
    let s_ports = Arc::clone(state);
    McpContext {
        workspace_root: Arc::new(move || s_ws.workspace_root()),
        list_history: Arc::new(move || s_hist.list_history()),
        get_mock_rules: Arc::new(move || s_mock_get.mock.status().rules),
        update_mock_rules: Arc::new(move |rules| {
            let _ = s_mock_set.mock.update_rules(rules);
        }),
        runner: Arc::clone(&state.runner),
        on_workspace_changed: Arc::new(|| {}),
        blocked_local_ports: Arc::new(move || {
            let mut ports = Vec::with_capacity(2);
            let mcp_st = s_ports.mcp_server.status();
            if mcp_st.running {
                ports.push(mcp_st.port);
            }
            let proxy_st = s_ports.proxy.status();
            if proxy_st.running {
                ports.push(proxy_st.port);
            }
            ports
        }),
    }
}

pub(crate) async fn dispatch_mcp_command(
    state: Arc<AppState>,
    clients: ClientMap,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "mcp_server_status" => Some(to_val(state.mcp_server.status())),
        "mcp_server_start" => Some(
            async {
                let a: McpServerStartArgs = parse_args(args.clone())?;
                let effective_cfg = a.config.unwrap_or_else(|| state.mcp_server.status().config);
                let ctx = build_mcp_context(&state);
                let c_audit = Arc::clone(&clients);
                let c_ws = Arc::clone(&clients);
                let status = state
                    .mcp_server
                    .start(
                        effective_cfg,
                        ctx,
                        move |entry| {
                            push_control_to_clients(&c_audit, None, MCP_AUDIT_EVENT, json!(entry));
                        },
                        move || {
                            push_control_to_clients(
                                &c_ws,
                                None,
                                MCP_WORKSPACE_CHANGED_EVENT,
                                json!({ "source": "mcp" }),
                            );
                        },
                    )
                    .await?;
                to_val(status)
            }
            .await,
        ),
        "mcp_server_stop" => {
            state.mcp_server.stop();
            Some(to_val(state.mcp_server.status()))
        }
        "mcp_server_rotate_token" => Some(to_val(state.mcp_server.rotate_token())),
        "mcp_server_update_config" => Some((|| {
            let a: McpServerUpdateConfigArgs = parse_args(args.clone())?;
            to_val(state.mcp_server.update_config(a.config))
        })()),
        "mcp_server_list_audit" => Some(to_val(state.mcp_server.list_audit())),
        "mcp_server_clear_audit" => {
            state.mcp_server.clear_audit();
            Some(to_val(state.mcp_server.status()))
        }
        "mcp_client_connect" => Some(
            async {
                let a: McpClientConnectArgs = parse_args(args.clone())?;
                let c_emit = Arc::clone(&clients);
                let info = state
                    .mcp_client
                    .connect(a.request, move |entry| {
                        push_control_to_clients(&c_emit, None, MCP_CLIENT_LOG_EVENT, json!(entry));
                    })
                    .await?;
                to_val(info)
            }
            .await,
        ),
        "mcp_client_disconnect" => Some((|| {
            let a: McpClientSessionArgs = parse_args(args.clone())?;
            to_val(state.mcp_client.disconnect(&a.session_id))
        })()),
        "mcp_client_call_tool" => Some(
            async {
                let a: McpClientCallToolArgs = parse_args(args.clone())?;
                let c_emit = Arc::clone(&clients);
                let res = state
                    .mcp_client
                    .call_tool(
                        &a.session_id,
                        &a.name,
                        a.args.unwrap_or_else(|| json!({})),
                        move |entry| {
                            push_control_to_clients(
                                &c_emit,
                                None,
                                MCP_CLIENT_LOG_EVENT,
                                json!(entry),
                            );
                        },
                    )
                    .await?;
                to_val(res)
            }
            .await,
        ),
        "mcp_client_read_resource" => Some(
            async {
                let a: McpClientReadResourceArgs = parse_args(args.clone())?;
                let c_emit = Arc::clone(&clients);
                let res = state
                    .mcp_client
                    .read_resource(&a.session_id, &a.uri, move |entry| {
                        push_control_to_clients(&c_emit, None, MCP_CLIENT_LOG_EVENT, json!(entry));
                    })
                    .await?;
                to_val(res)
            }
            .await,
        ),
        "mcp_client_get_prompt" => Some(
            async {
                let a: McpClientGetPromptArgs = parse_args(args.clone())?;
                let c_emit = Arc::clone(&clients);
                let res = state
                    .mcp_client
                    .get_prompt(
                        &a.session_id,
                        &a.name,
                        a.args.unwrap_or_else(|| json!({})),
                        move |entry| {
                            push_control_to_clients(
                                &c_emit,
                                None,
                                MCP_CLIENT_LOG_EVENT,
                                json!(entry),
                            );
                        },
                    )
                    .await?;
                to_val(res)
            }
            .await,
        ),
        _ => None,
    }
}
