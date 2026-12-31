use std::path::Path;
use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::net::ai_context_actions::{run_ai_context_action, AiContextActionRequest};
use crate::net::db_sqlite_write::{
    execute_sqlite_mutation, export_db_result, DbExportRequest, SqliteMutationRequest,
};
use crate::net::http3_quic_wire::probe_quic_handshake;
use crate::net::interactive_docs_server::InteractiveDocsConfig;
use crate::net::kafka_tail::{
    execute_kafka_tail, execute_mongo_aggregate, KafkaTailRequest, MongoAggregateRequest,
};
use crate::net::mock_from_schema::{generate_mocks_from_schema, MockFromSchemaRequest};
use crate::net::proxy_replay::{
    execute_proxy_compose, execute_proxy_repeat_advanced, ProxyComposeRequest,
    ProxyRepeatAdvancedRequest,
};
use crate::net::spec_sync::{sync_remote_spec, SpecSyncRequest};
use crate::net::tun_driver::{
    detect_tun_capabilities, list_local_lan_ips, provision_simulator_cert, SimulatorCertRequest,
};
use crate::state::AppState;
use crate::workspace::git_text_workspace::{export_git_text_workspace, import_git_text_workspace};

use super::dispatch::{parse_args, to_val};

fn default_quic_port() -> u16 { 443 }
fn default_quic_timeout() -> u64 { 4_000 }
fn default_empty_array() -> String { "[]".into() }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProbeQuicArgs {
    host: String,
    #[serde(default = "default_quic_port")] port: u16,
    #[serde(default = "default_quic_timeout")] timeout_ms: u64,
}
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct SimCertArgs { request: SimulatorCertRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct ProxyComposeArgs { request: ProxyComposeRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct ProxyRepeatArgs { request: ProxyRepeatAdvancedRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct SpecSyncArgs { request: SpecSyncRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct SqliteMutArgs { request: SqliteMutationRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct DbExportArgs { request: DbExportRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct KafkaTailArgs { request: KafkaTailRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct MongoAggArgs { request: MongoAggregateRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct DocsStartArgs { config: InteractiveDocsConfig }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitTextExportArgs {
    workspace_dir: String,
    collection_json: String,
    #[serde(default = "default_empty_array")] envs_json: String,
}
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct GitTextImportArgs { workspace_dir: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct AiCtxArgs { request: AiContextActionRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct MockSchemaArgs { request: MockFromSchemaRequest }

pub(crate) async fn dispatch_v070_command(
    state: Arc<AppState>,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "probe_quic_handshake" => Some(async {
            let a: ProbeQuicArgs = parse_args(args.clone())?;
            to_val(probe_quic_handshake(&a.host, a.port, a.timeout_ms).await)
        }.await),
        "detect_tun_capabilities" => Some(to_val(detect_tun_capabilities())),
        "list_local_lan_ips" => Some(to_val(list_local_lan_ips())),
        "provision_simulator_cert" => Some((|| {
            let a: SimCertArgs = parse_args(args.clone())?;
            to_val(provision_simulator_cert(a.request)?)
        })()),
        "execute_proxy_compose" => Some(async {
            let a: ProxyComposeArgs = parse_args(args.clone())?;
            to_val(execute_proxy_compose(a.request).await?)
        }.await),
        "execute_proxy_repeat_advanced" => Some(async {
            let a: ProxyRepeatArgs = parse_args(args.clone())?;
            to_val(execute_proxy_repeat_advanced(a.request).await?)
        }.await),
        "sync_remote_spec" => Some(async {
            let a: SpecSyncArgs = parse_args(args.clone())?;
            to_val(sync_remote_spec(a.request).await?)
        }.await),
        "execute_sqlite_mutation" => Some(async {
            let a: SqliteMutArgs = parse_args(args.clone())?;
            to_val(execute_sqlite_mutation(a.request).await?)
        }.await),
        "export_db_result" => Some((|| {
            let a: DbExportArgs = parse_args(args.clone())?;
            to_val(export_db_result(a.request)?)
        })()),
        "execute_kafka_tail" => Some(async {
            let a: KafkaTailArgs = parse_args(args.clone())?;
            to_val(execute_kafka_tail(a.request).await?)
        }.await),
        "execute_mongo_aggregate" => Some(async {
            let a: MongoAggArgs = parse_args(args.clone())?;
            to_val(execute_mongo_aggregate(a.request).await?)
        }.await),
        "start_interactive_docs" => Some(async {
            let a: DocsStartArgs = parse_args(args.clone())?;
            to_val(state.interactive_docs.start(a.config).await?)
        }.await),
        "stop_interactive_docs" => Some(to_val(state.interactive_docs.stop())),
        "get_interactive_docs_status" => Some(to_val(state.interactive_docs.status())),
        "export_git_text_workspace" => Some((|| {
            let a: GitTextExportArgs = parse_args(args.clone())?;
            to_val(export_git_text_workspace(Path::new(&a.workspace_dir), &a.collection_json, &a.envs_json)?)
        })()),
        "import_git_text_workspace" => Some((|| {
            let a: GitTextImportArgs = parse_args(args.clone())?;
            to_val(import_git_text_workspace(Path::new(&a.workspace_dir))?)
        })()),
        "run_ai_context_action" => Some(async {
            let a: AiCtxArgs = parse_args(args.clone())?;
            to_val(run_ai_context_action(a.request).await?)
        }.await),
        "generate_mocks_from_schema" => Some((|| {
            let a: MockSchemaArgs = parse_args(args.clone())?;
            to_val(generate_mocks_from_schema(a.request)?)
        })()),
        _ => None,
    }
}
