use tauri::State;

use crate::error::ApiForgeError;
use crate::models::MockRule;
use crate::net::monitor_daemon::{
    build_monitor_daemon_preview, install_monitor_daemon, MonitorDaemonPreview,
    MonitorDaemonRequest,
};
use crate::net::proxy_mobile_companion::{build_ssl_pinning_guide, SslPinningGuide};
use crate::net::proxy_quic::{probe_http3_endpoint, Http3ProbeRequest, Http3ProbeResponse};
use crate::net::team_hub::{
    team_hub_fetch_comments as core_fetch_comments, team_hub_post_comment as core_post_comment,
    team_hub_pull as core_pull, team_hub_push as core_push, EndpointComment, TeamHubStartOptions,
    TeamHubStatus, TeamHubSyncRequest, TeamHubSyncResult, TeamRoleToken,
};
use crate::net::tun_proxy::{TransparentProxyConfig, TransparentProxyStatus};
use crate::state::AppState;

#[tauri::command]
pub async fn http3_probe_endpoint(
    request: Http3ProbeRequest,
) -> Result<Http3ProbeResponse, ApiForgeError> {
    probe_http3_endpoint(request).await
}

#[tauri::command]
pub async fn transparent_proxy_start(
    state: State<'_, AppState>,
    config: TransparentProxyConfig,
) -> Result<TransparentProxyStatus, ApiForgeError> {
    state.start_transparent_proxy(config).await
}

#[tauri::command]
pub fn transparent_proxy_stop(state: State<'_, AppState>) -> TransparentProxyStatus {
    state.transparent_proxy.stop()
}

#[tauri::command]
pub fn transparent_proxy_status(state: State<'_, AppState>) -> TransparentProxyStatus {
    state.transparent_proxy.status()
}

#[tauri::command]
pub fn proxy_ssl_pinning_guide(host: String) -> SslPinningGuide {
    build_ssl_pinning_guide(&host)
}

#[tauri::command]
pub fn monitor_daemon_preview(
    state: State<'_, AppState>,
    request: MonitorDaemonRequest,
) -> Result<MonitorDaemonPreview, ApiForgeError> {
    build_monitor_daemon_preview(&state.workspace_root(), &request)
}

#[tauri::command]
pub fn monitor_daemon_install(
    state: State<'_, AppState>,
    request: MonitorDaemonRequest,
    uninstall: bool,
) -> Result<String, ApiForgeError> {
    install_monitor_daemon(&state.workspace_root(), &request, uninstall)
}

#[tauri::command]
pub async fn team_hub_start(
    state: State<'_, AppState>,
    port: u16,
    title: String,
    docs_html: String,
    mock_rules: Vec<MockRule>,
    tls_enabled: Option<bool>,
) -> Result<TeamHubStatus, ApiForgeError> {
    let use_tls = tls_enabled.unwrap_or(false);
    let ca = use_tls.then(|| state.proxy.ca_manager());
    state
        .team_hub
        .start_with_options(TeamHubStartOptions {
            port, title, workspace_root: state.workspace_root(),
            docs_html, mock_rules, tls_enabled: use_tls, ca,
        })
        .await
}

#[tauri::command]
pub fn team_hub_stop(state: State<'_, AppState>) -> TeamHubStatus {
    state.team_hub.stop()
}

#[tauri::command]
pub fn team_hub_status(state: State<'_, AppState>) -> TeamHubStatus {
    state.team_hub.status()
}

#[tauri::command]
pub fn team_hub_issue_token(
    state: State<'_, AppState>,
    label: String,
    role: String,
) -> Result<TeamRoleToken, ApiForgeError> {
    state.team_hub.issue_token(label, role)
}

#[tauri::command]
pub fn team_hub_revoke_token(state: State<'_, AppState>, token_id: String) -> bool {
    state.team_hub.revoke_token(&token_id)
}

#[tauri::command]
pub async fn team_hub_pull(
    request: TeamHubSyncRequest,
) -> Result<TeamHubSyncResult, ApiForgeError> {
    core_pull(request).await
}

#[tauri::command]
pub async fn team_hub_push(
    request: TeamHubSyncRequest,
) -> Result<TeamHubSyncResult, ApiForgeError> {
    core_push(request).await
}

#[tauri::command]
pub async fn team_hub_fetch_comments(
    hub_url: String,
    token: String,
) -> Result<Vec<EndpointComment>, ApiForgeError> {
    core_fetch_comments(&hub_url, &token).await
}

#[tauri::command]
pub async fn team_hub_post_comment(
    hub_url: String,
    token: String,
    comment: EndpointComment,
) -> Result<EndpointComment, ApiForgeError> {
    core_post_comment(&hub_url, &token, comment).await
}
