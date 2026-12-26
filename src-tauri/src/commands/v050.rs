use tauri::State;

use crate::error::ApiForgeError;
use crate::net::ai_assistant::{run_ai_assist, AiAssistRequest, AiAssistResponse};
use crate::net::amqp_stomp::{
    execute_amqp_action, execute_stomp_action, AmqpActionRequest, AmqpActionResponse,
    StompActionRequest, StompActionResponse,
};
use crate::net::browser_launcher::{
    launch_isolated_proxy_browser as core_launch_browser, BrowserLaunchRequest, BrowserLaunchResult,
};
use crate::net::capture_import::{
    import_capture_session, CaptureImportRequest, CaptureImportResult,
};
use crate::net::graphql_sub::{GraphqlSubEvent, GraphqlSubOpenRequest, GraphqlSubStatus};
use crate::net::http3_client::{execute_http3_request, Http3RequestSpec, Http3ResponseData};
use crate::net::mock_expectations::MockExpectationRule;
use crate::net::proxy_socks::SocksAuthConfig;
use crate::net::ssh_tunnel::{SshTunnelConfig, SshTunnelStatus};
use crate::net::team_hub::{
    team_hub_fetch_history as core_fetch_history, team_hub_merge_collection as core_merge,
    TeamHubRevision, TeamHubSyncRequest, TeamHubSyncResult,
};
use crate::state::AppState;

#[tauri::command]
pub fn launch_isolated_proxy_browser(
    request: BrowserLaunchRequest,
) -> Result<BrowserLaunchResult, ApiForgeError> {
    core_launch_browser(request)
}

#[tauri::command]
pub async fn team_hub_fetch_history(
    hub_url: String,
    token: String,
) -> Result<Vec<TeamHubRevision>, ApiForgeError> {
    core_fetch_history(&hub_url, &token).await
}

#[tauri::command]
pub async fn team_hub_merge_collection(
    request: TeamHubSyncRequest,
) -> Result<TeamHubSyncResult, ApiForgeError> {
    core_merge(request).await
}

#[tauri::command]
pub async fn amqp_execute(request: AmqpActionRequest) -> Result<AmqpActionResponse, ApiForgeError> {
    execute_amqp_action(request).await
}

#[tauri::command]
pub async fn stomp_execute(
    request: StompActionRequest,
) -> Result<StompActionResponse, ApiForgeError> {
    execute_stomp_action(request).await
}

#[tauri::command]
pub async fn ssh_tunnel_start(
    state: State<'_, AppState>,
    config: SshTunnelConfig,
) -> Result<SshTunnelStatus, ApiForgeError> {
    state.ssh_tunnel.start(config).await
}

#[tauri::command]
pub fn ssh_tunnel_stop(state: State<'_, AppState>, tunnel_id: String) -> bool {
    state.ssh_tunnel.stop(&tunnel_id)
}

#[tauri::command]
pub fn ssh_tunnel_list(state: State<'_, AppState>) -> Vec<SshTunnelStatus> {
    state.ssh_tunnel.list()
}

#[tauri::command]
pub async fn graphql_sub_open(
    state: State<'_, AppState>,
    request: GraphqlSubOpenRequest,
) -> Result<GraphqlSubStatus, ApiForgeError> {
    state.graphql_sub.open(request).await
}

#[tauri::command]
pub fn graphql_sub_poll(state: State<'_, AppState>, session_id: String) -> Vec<GraphqlSubEvent> {
    state.graphql_sub.poll(&session_id)
}

#[tauri::command]
pub fn graphql_sub_close(state: State<'_, AppState>, session_id: String) -> bool {
    state.graphql_sub.close(&session_id)
}

#[tauri::command]
pub fn capture_import_session(
    request: CaptureImportRequest,
) -> Result<CaptureImportResult, ApiForgeError> {
    import_capture_session(request)
}

#[tauri::command]
pub async fn http3_send_request(
    request: Http3RequestSpec,
) -> Result<Http3ResponseData, ApiForgeError> {
    execute_http3_request(request).await
}

#[tauri::command]
pub async fn ai_assist_run(request: AiAssistRequest) -> Result<AiAssistResponse, ApiForgeError> {
    run_ai_assist(request).await
}

#[tauri::command]
pub fn mock_save_expectations(
    state: State<'_, AppState>,
    expectations: Vec<MockExpectationRule>,
) -> usize {
    state.mock.set_expectations(expectations)
}

#[tauri::command]
pub fn proxy_set_socks_auth(
    state: State<'_, AppState>,
    username: String,
    password: String,
) -> Result<bool, ApiForgeError> {
    let enabled = !username.trim().is_empty();
    let cfg = SocksAuthConfig { enabled, username: username.trim().into(), password };
    state.proxy.set_socks_auth(cfg)
}
