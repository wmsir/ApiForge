use tauri::ipc::Channel;
use tauri::State;

use crate::error::ApiForgeError;
use crate::models::{OAuth2RefreshRequest, OAuth2TokenResponse};
use crate::net::db_client::{execute_db_query, DbQueryRequest, DbQueryResponse};
use crate::net::extra_protocols::{
    execute_mqtt_action as core_mqtt_action, MqttActionRequest, MqttActionResponse,
};
use crate::net::grpc_advanced::{
    grpc_reflect_services as reflect_grpc_services, invoke_grpc_stream, GrpcReflectRequest,
    GrpcStreamFrame, GrpcStreamRequest,
};
use crate::net::grpc_bidi::{GrpcBidiOpenRequest, GrpcBidiSendRequest};
use crate::net::grpc_client::{
    invoke_grpc_unary, parse_proto, GrpcInvokeRequest, GrpcInvokeResponse,
};
use crate::net::oauth2::refresh_oauth2_token as core_refresh_oauth2_token;
use crate::net::oauth2_pkce::{
    OAuth2PkceCompleteRequest, OAuth2PkceStart, OAuth2PkceStartRequest,
};
use crate::net::proto_codec::ProtoSchema;
use crate::net::socket_client::{SocketConnectRequest, SocketFrame, SocketSendRequest};
use crate::net::tls_certs::ClientCertConfig;
use crate::state::AppState;
use crate::workspace::assets_store::{delete_asset, list_assets, save_asset};
use crate::workspace::git_ops::{
    git_workspace_commit as core_git_commit, git_workspace_diff as core_git_diff,
    git_workspace_status as core_git_status, git_workspace_sync as core_git_sync,
    GitStatusSummary,
};

#[tauri::command]
pub fn grpc_parse_proto(proto_source: String) -> ProtoSchema {
    parse_proto(&proto_source)
}

#[tauri::command]
pub async fn grpc_invoke_unary(
    request: GrpcInvokeRequest,
) -> Result<GrpcInvokeResponse, ApiForgeError> {
    invoke_grpc_unary(request).await
}

#[tauri::command]
pub async fn socket_connect(
    state: State<'_, AppState>,
    request: SocketConnectRequest,
    on_frame: Channel<SocketFrame>,
) -> Result<String, ApiForgeError> {
    state
        .sockets
        .connect(request, move |frame| {
            let _ = on_frame.send(frame);
        })
        .await
}

#[tauri::command]
pub fn socket_send(
    state: State<'_, AppState>,
    request: SocketSendRequest,
) -> Result<(), ApiForgeError> {
    state.sockets.send(request)
}

#[tauri::command]
pub fn socket_disconnect(state: State<'_, AppState>, session_id: String) {
    state.sockets.disconnect(&session_id);
}

#[tauri::command]
pub async fn oauth2_pkce_start(
    state: State<'_, AppState>,
    request: OAuth2PkceStartRequest,
) -> Result<OAuth2PkceStart, ApiForgeError> {
    state.pkce.start(request).await
}

#[tauri::command]
pub async fn oauth2_pkce_complete(
    state: State<'_, AppState>,
    request: OAuth2PkceCompleteRequest,
) -> Result<OAuth2TokenResponse, ApiForgeError> {
    state.pkce.complete(request).await
}

#[tauri::command]
pub async fn db_execute_query(
    request: DbQueryRequest,
) -> Result<DbQueryResponse, ApiForgeError> {
    execute_db_query(request).await
}

#[tauri::command]
pub async fn grpc_reflect_services(
    request: GrpcReflectRequest,
) -> Result<ProtoSchema, ApiForgeError> {
    reflect_grpc_services(request).await
}

#[tauri::command]
pub async fn grpc_invoke_stream(
    request: GrpcStreamRequest,
    on_frame: Channel<GrpcStreamFrame>,
) -> Result<GrpcInvokeResponse, ApiForgeError> {
    invoke_grpc_stream(request, move |frame| {
        let _ = on_frame.send(frame);
    })
    .await
}

#[tauri::command]
pub fn list_workspace_assets(
    state: State<'_, AppState>,
    kind: String,
) -> Result<Vec<serde_json::Value>, ApiForgeError> {
    list_assets(&state.workspace_root(), &kind)
}

#[tauri::command]
pub fn save_workspace_asset(
    state: State<'_, AppState>,
    kind: String,
    id: String,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ApiForgeError> {
    save_asset(&state.workspace_root(), &kind, &id, &payload)
}

#[tauri::command]
pub fn delete_workspace_asset(
    state: State<'_, AppState>,
    kind: String,
    id: String,
) -> Result<bool, ApiForgeError> {
    delete_asset(&state.workspace_root(), &kind, &id)
}

#[tauri::command]
pub fn list_client_certs(state: State<'_, AppState>) -> Vec<ClientCertConfig> {
    state.settings.get().client_certs
}

#[tauri::command]
pub fn save_client_certs(
    state: State<'_, AppState>,
    certs: Vec<ClientCertConfig>,
) -> Result<Vec<ClientCertConfig>, ApiForgeError> {
    let mut next = state.settings.get();
    next.client_certs = certs;
    let saved = state.settings.save(next)?;
    state.proxy.set_client_certs(saved.client_certs.clone());
    Ok(saved.client_certs)
}

#[tauri::command]
pub async fn grpc_stream_open(
    state: State<'_, AppState>,
    request: GrpcBidiOpenRequest,
    on_frame: Channel<GrpcStreamFrame>,
) -> Result<String, ApiForgeError> {
    state.grpc_bidi.open(request, move |frame| { let _ = on_frame.send(frame); }).await
}

#[tauri::command]
pub fn grpc_stream_send(state: State<'_, AppState>, request: GrpcBidiSendRequest) -> Result<(), ApiForgeError> {
    state.grpc_bidi.send(request)
}

#[tauri::command]
pub fn grpc_stream_half_close(state: State<'_, AppState>, session_id: String) -> Result<(), ApiForgeError> {
    state.grpc_bidi.half_close(&session_id)
}

#[tauri::command]
pub fn grpc_stream_close(state: State<'_, AppState>, session_id: String) {
    state.grpc_bidi.close(&session_id);
}

#[tauri::command]
pub async fn mqtt_execute_action(request: MqttActionRequest) -> Result<MqttActionResponse, ApiForgeError> {
    core_mqtt_action(request).await
}

#[tauri::command]
pub async fn refresh_oauth2_token(request: OAuth2RefreshRequest) -> Result<OAuth2TokenResponse, ApiForgeError> {
    core_refresh_oauth2_token(&request).await
}

#[tauri::command]
pub fn git_workspace_status(state: State<'_, AppState>) -> Result<GitStatusSummary, ApiForgeError> {
    core_git_status(&state.workspace_root())
}

#[tauri::command]
pub fn git_workspace_diff(state: State<'_, AppState>, file_path: Option<String>) -> Result<String, ApiForgeError> {
    core_git_diff(&state.workspace_root(), file_path.as_deref())
}

#[tauri::command]
pub fn git_workspace_commit(state: State<'_, AppState>, message: String) -> Result<String, ApiForgeError> {
    core_git_commit(&state.workspace_root(), &message)
}

#[tauri::command]
pub fn git_workspace_sync(state: State<'_, AppState>, action: String) -> Result<String, ApiForgeError> {
    core_git_sync(&state.workspace_root(), &action)
}
