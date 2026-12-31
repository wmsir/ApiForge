use std::path::Path;
use tauri::State;

use crate::error::ApiForgeError;
use crate::net::ai_context_actions::{
    run_ai_context_action as core_ai_ctx, AiContextActionRequest, AiContextActionResponse,
};
use crate::net::db_client::DbQueryResponse;
use crate::net::db_sqlite_write::{
    execute_sqlite_mutation as core_sqlite_mut, export_db_result as core_db_export,
    DbExportRequest, DbExportResponse, SqliteMutationRequest,
};
use crate::net::http3_quic_wire::{probe_quic_handshake as core_probe_quic, QuicHandshakeReport};
use crate::net::interactive_docs_server::{InteractiveDocsConfig, InteractiveDocsStatus};
use crate::net::kafka_tail::{
    execute_kafka_tail as core_kafka_tail, execute_mongo_aggregate as core_mongo_agg,
    KafkaTailRequest, KafkaTailResponse, MongoAggregateRequest,
};
use crate::net::mock_from_schema::{
    generate_mocks_from_schema as core_gen_mocks, MockFromSchemaRequest, MockFromSchemaResponse,
};
use crate::net::proxy_replay::{
    execute_proxy_compose as core_proxy_compose,
    execute_proxy_repeat_advanced as core_proxy_repeat, ProxyComposeRequest,
    ProxyRepeatAdvancedRequest, ProxyRepeatSummary, ProxyReplayResult,
};
use crate::net::spec_sync::{sync_remote_spec as core_sync_spec, SpecSyncRequest, SpecSyncResult};
use crate::net::tun_driver::{
    detect_tun_capabilities as core_detect_tun, list_local_lan_ips as core_lan_ips,
    provision_simulator_cert as core_sim_cert, LanInterfaceInfo, SimulatorCertRequest,
    SimulatorCertResult, TunDriverCapabilities,
};
use crate::state::AppState;
use crate::workspace::git_text_workspace::{
    export_git_text_workspace as core_git_export, import_git_text_workspace as core_git_import,
    GitTextImportResult, GitTextSyncReport,
};

#[tauri::command]
pub async fn probe_quic_handshake(
    host: String,
    port: Option<u16>,
    timeout_ms: Option<u64>,
) -> QuicHandshakeReport {
    core_probe_quic(&host, port.unwrap_or(443), timeout_ms.unwrap_or(4_000)).await
}

#[tauri::command]
pub fn detect_tun_capabilities() -> TunDriverCapabilities {
    core_detect_tun()
}

#[tauri::command]
pub fn list_local_lan_ips() -> Vec<LanInterfaceInfo> {
    core_lan_ips()
}

#[tauri::command]
pub fn provision_simulator_cert(request: SimulatorCertRequest) -> Result<SimulatorCertResult, ApiForgeError> {
    core_sim_cert(request)
}

#[tauri::command]
pub async fn execute_proxy_compose(request: ProxyComposeRequest) -> Result<ProxyReplayResult, ApiForgeError> {
    core_proxy_compose(request).await
}

#[tauri::command]
pub async fn execute_proxy_repeat_advanced(
    request: ProxyRepeatAdvancedRequest,
) -> Result<ProxyRepeatSummary, ApiForgeError> {
    core_proxy_repeat(request).await
}

#[tauri::command]
pub async fn sync_remote_spec(request: SpecSyncRequest) -> Result<SpecSyncResult, ApiForgeError> {
    core_sync_spec(request).await
}

#[tauri::command]
pub async fn execute_sqlite_mutation(request: SqliteMutationRequest) -> Result<DbQueryResponse, ApiForgeError> {
    core_sqlite_mut(request).await
}

#[tauri::command]
pub fn export_db_result(request: DbExportRequest) -> Result<DbExportResponse, ApiForgeError> {
    core_db_export(request)
}

#[tauri::command]
pub async fn execute_kafka_tail(request: KafkaTailRequest) -> Result<KafkaTailResponse, ApiForgeError> {
    core_kafka_tail(request).await
}

#[tauri::command]
pub async fn execute_mongo_aggregate(request: MongoAggregateRequest) -> Result<DbQueryResponse, ApiForgeError> {
    core_mongo_agg(request).await
}

#[tauri::command]
pub async fn start_interactive_docs(
    state: State<'_, AppState>,
    config: InteractiveDocsConfig,
) -> Result<InteractiveDocsStatus, ApiForgeError> {
    state.interactive_docs.start(config).await
}

#[tauri::command]
pub fn stop_interactive_docs(state: State<'_, AppState>) -> InteractiveDocsStatus {
    state.interactive_docs.stop()
}

#[tauri::command]
pub fn get_interactive_docs_status(state: State<'_, AppState>) -> InteractiveDocsStatus {
    state.interactive_docs.status()
}

#[tauri::command]
pub fn export_git_text_workspace(
    workspace_dir: String,
    collection_json: String,
    envs_json: Option<String>,
) -> Result<GitTextSyncReport, ApiForgeError> {
    core_git_export(Path::new(&workspace_dir), &collection_json, envs_json.as_deref().unwrap_or("[]"))
}

#[tauri::command]
pub fn import_git_text_workspace(workspace_dir: String) -> Result<GitTextImportResult, ApiForgeError> {
    core_git_import(Path::new(&workspace_dir))
}

#[tauri::command]
pub async fn run_ai_context_action(
    request: AiContextActionRequest,
) -> Result<AiContextActionResponse, ApiForgeError> {
    core_ai_ctx(request).await
}

#[tauri::command]
pub fn generate_mocks_from_schema(request: MockFromSchemaRequest) -> Result<MockFromSchemaResponse, ApiForgeError> {
    core_gen_mocks(request)
}
