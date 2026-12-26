use serde_json::Value;
use tauri::State;

use crate::error::ApiForgeError;
use crate::net::capture_import::CaptureImportResult;
use crate::net::capture_import_bin::import_capture_binary;
use crate::net::db_client::{rewrite_db_req_for_tunnel, DbQueryRequest};
use crate::net::db_introspect::{introspect_database_schema, DbIntrospectResult};
use crate::net::device_qa_bridge::{run_device_qa_action, DeviceQaRequest, DeviceQaResponse};
use crate::net::ext_program::{run_external_program, ExternalProgramRequest, ExternalProgramResponse};
use crate::net::kafka_wire::fetch_kafka_schema_registry;
use crate::net::plugin_registry_remote::{fetch_remote_plugin_catalog, RemotePluginCatalogResult};
use crate::net::process_icon::{resolve_process_icons, ProcessIconInfo};
use crate::net::team_hub::team_hub_enterprise::{
    team_hub_approve_proposal as core_approve_prop, team_hub_list_audit as core_list_audit,
    team_hub_list_proposals as core_list_props, team_hub_login_user as core_login_user,
    team_hub_submit_proposal as core_submit_prop, team_hub_sync_encrypted_env as core_sync_env,
    EncryptedEnvSyncResult, TeamAuditEntry, TeamHubAccessConfig, TeamLoginResult, TeamProposal,
    TeamUserInfo,
};
use crate::net::thrift_openwire::{
    execute_openwire_action, execute_thrift_call, OpenWireActionRequest, OpenWireActionResponse,
    ThriftCallRequest, ThriftCallResponse,
};
use crate::net::wsdl_parser::{parse_wsdl_to_collection, WsdlParseResult};
use crate::state::AppState;

#[tauri::command]
pub fn wsdl_parse_collection(wsdl_xml: String) -> Result<WsdlParseResult, ApiForgeError> {
    parse_wsdl_to_collection(&wsdl_xml)
}

#[tauri::command]
pub async fn thrift_invoke(request: ThriftCallRequest) -> Result<ThriftCallResponse, ApiForgeError> {
    execute_thrift_call(request).await
}

#[tauri::command]
pub async fn openwire_execute(request: OpenWireActionRequest) -> Result<OpenWireActionResponse, ApiForgeError> {
    execute_openwire_action(request).await
}

#[tauri::command]
pub fn device_qa_action(request: DeviceQaRequest) -> Result<DeviceQaResponse, ApiForgeError> {
    run_device_qa_action(request)
}

#[tauri::command]
pub fn proxy_process_icons(processes: Vec<String>) -> Vec<ProcessIconInfo> {
    resolve_process_icons(&processes)
}

#[tauri::command]
pub async fn db_introspect_schema(
    state: State<'_, AppState>,
    request: DbQueryRequest,
) -> Result<DbIntrospectResult, ApiForgeError> {
    let routed = if !request.ssh_tunnel_id.trim().is_empty() {
        state.ssh_tunnel.list().into_iter()
            .find(|t| t.running && t.id == request.ssh_tunnel_id.trim())
            .map(|t| rewrite_db_req_for_tunnel(&request, t.local_port))
            .unwrap_or(request)
    } else { request };
    introspect_database_schema(&routed).await
}

#[tauri::command]
pub async fn kafka_schema_registry_fetch(
    base_url: String,
    subject: String,
    version: String,
) -> Result<Value, ApiForgeError> {
    fetch_kafka_schema_registry(&base_url, &subject, &version).await
}

#[tauri::command]
pub async fn team_hub_list_audit(hub_url: String, token: String) -> Result<Vec<TeamAuditEntry>, ApiForgeError> {
    core_list_audit(&hub_url, &token).await
}

#[tauri::command]
pub async fn team_hub_list_proposals(hub_url: String, token: String) -> Result<Vec<TeamProposal>, ApiForgeError> {
    core_list_props(&hub_url, &token).await
}

#[tauri::command]
pub async fn team_hub_submit_proposal(
    hub_url: String,
    token: String,
    title: String,
    collection_json: String,
    summary: Option<String>,
) -> Result<TeamProposal, ApiForgeError> {
    let prop = TeamProposal {
        id: String::new(), title, collection_id: String::new(), collection_name: String::new(),
        author: String::new(), status: "open".into(), created_at_ms: 0,
        collection_json, summary: summary.unwrap_or_default(),
    };
    core_submit_prop(&hub_url, &token, prop).await
}

#[tauri::command]
pub async fn team_hub_approve_proposal(
    hub_url: String,
    token: String,
    proposal_id: String,
) -> Result<TeamProposal, ApiForgeError> {
    core_approve_prop(&hub_url, &token, &proposal_id).await
}

#[tauri::command]
pub fn team_hub_set_access_policy(state: State<'_, AppState>, config: TeamHubAccessConfig) -> bool {
    let _ = state.team_hub.set_access_policy(config);
    true
}

#[tauri::command]
pub fn team_hub_register_user(
    state: State<'_, AppState>,
    username: String,
    password: String,
    role: String,
) -> Result<TeamUserInfo, ApiForgeError> {
    state.team_hub.register_user(username, password, role)
}

#[tauri::command]
pub async fn team_hub_login_user(
    hub_url: String,
    username: String,
    password: String,
) -> Result<TeamLoginResult, ApiForgeError> {
    core_login_user(&hub_url, &username, &password).await
}

#[tauri::command]
pub async fn team_hub_sync_encrypted_env(
    hub_url: String,
    token: String,
    passphrase: String,
    mode: String,
    env_json: Option<String>,
) -> Result<EncryptedEnvSyncResult, ApiForgeError> {
    core_sync_env(&hub_url, &token, &passphrase, &mode, env_json.as_deref().unwrap_or("{}")).await
}

#[tauri::command]
pub fn ext_program_run(
    state: State<'_, AppState>,
    request: ExternalProgramRequest,
) -> Result<ExternalProgramResponse, ApiForgeError> {
    run_external_program(&state.workspace_root(), request)
}

#[tauri::command]
pub async fn plugin_fetch_catalog(catalog_url: String) -> Result<RemotePluginCatalogResult, ApiForgeError> {
    fetch_remote_plugin_catalog(&catalog_url).await
}

#[tauri::command]
pub fn capture_import_binary(
    format: String,
    filename: String,
    content_base64: String,
) -> Result<CaptureImportResult, ApiForgeError> {
    import_capture_binary(&format, &filename, &content_base64)
}
