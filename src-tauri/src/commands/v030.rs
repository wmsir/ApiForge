use tauri::ipc::Channel;
use tauri::State;

use crate::error::ApiForgeError;
use crate::net::dubbo_client::{
    execute_dubbo_invoke, DubboInvokeRequest, DubboInvokeResponse,
};
use crate::net::kafka_wire::{
    execute_kafka_action, KafkaActionRequest, KafkaActionResponse,
};
use crate::net::lan_share::LanShareStatus;
use crate::net::proxy_pac_launch::{
    run_proxied_command as core_run_proxied_command, ProxiedCommandRequest, ProxiedCommandResponse,
};
use crate::net::smtp_alert::{send_smtp_email, SmtpEmailRequest, SmtpEmailResponse};
use crate::net::socketio_client::{
    SocketIoConnectRequest, SocketIoEmitRequest, SocketIoFrame,
};
use crate::state::AppState;
use crate::workspace::git_branch_ops::{
    git_workspace_branches as core_git_branches, git_workspace_checkout as core_git_checkout,
    git_workspace_merge as core_git_merge, git_workspace_resolve as core_git_resolve,
    GitBranchInfo, GitMergeResult,
};

#[tauri::command]
pub async fn kafka_execute_action(
    request: KafkaActionRequest,
) -> Result<KafkaActionResponse, ApiForgeError> {
    execute_kafka_action(request).await
}

#[tauri::command]
pub async fn dubbo_invoke(
    request: DubboInvokeRequest,
) -> Result<DubboInvokeResponse, ApiForgeError> {
    execute_dubbo_invoke(request).await
}

#[tauri::command]
pub async fn socketio_connect(
    state: State<'_, AppState>,
    request: SocketIoConnectRequest,
    on_frame: Channel<SocketIoFrame>,
) -> Result<String, ApiForgeError> {
    state
        .socketio
        .connect(request, move |frame| {
            let _ = on_frame.send(frame);
        })
        .await
}

#[tauri::command]
pub fn socketio_emit(
    state: State<'_, AppState>,
    request: SocketIoEmitRequest,
) -> Result<(), ApiForgeError> {
    state.socketio.emit(request)
}

#[tauri::command]
pub fn socketio_disconnect(state: State<'_, AppState>, session_id: String) {
    state.socketio.disconnect(&session_id);
}

#[tauri::command]
pub async fn send_monitor_email_alert(
    request: SmtpEmailRequest,
) -> Result<SmtpEmailResponse, ApiForgeError> {
    send_smtp_email(request).await
}

#[tauri::command]
pub fn git_workspace_branches(state: State<'_, AppState>) -> Result<GitBranchInfo, ApiForgeError> {
    core_git_branches(&state.workspace_root())
}

#[tauri::command]
pub fn git_workspace_checkout(
    state: State<'_, AppState>,
    branch: String,
    create: bool,
) -> Result<String, ApiForgeError> {
    core_git_checkout(&state.workspace_root(), &branch, create)
}

#[tauri::command]
pub fn git_workspace_merge(
    state: State<'_, AppState>,
    branch: String,
) -> Result<GitMergeResult, ApiForgeError> {
    core_git_merge(&state.workspace_root(), &branch)
}

#[tauri::command]
pub fn git_workspace_resolve(
    state: State<'_, AppState>,
    action: String,
    file_path: Option<String>,
) -> Result<String, ApiForgeError> {
    core_git_resolve(&state.workspace_root(), &action, file_path.as_deref())
}

#[tauri::command]
pub async fn run_proxied_command(
    request: ProxiedCommandRequest,
) -> Result<ProxiedCommandResponse, ApiForgeError> {
    core_run_proxied_command(request).await
}

#[tauri::command]
pub async fn lan_share_start(
    state: State<'_, AppState>,
    port: u16,
    title: String,
    html: String,
    collection_json: String,
) -> Result<LanShareStatus, ApiForgeError> {
    state.lan_share.start(port, title, html, collection_json).await
}

#[tauri::command]
pub fn lan_share_stop(state: State<'_, AppState>) -> LanShareStatus {
    state.lan_share.stop()
}

#[tauri::command]
pub fn lan_share_status(state: State<'_, AppState>) -> LanShareStatus {
    state.lan_share.status()
}
