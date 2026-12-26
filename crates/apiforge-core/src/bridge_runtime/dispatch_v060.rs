use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::net::capture_import_bin::import_capture_binary;
use crate::net::db_client::{rewrite_db_req_for_tunnel, DbQueryRequest};
use crate::net::db_introspect::introspect_database_schema;
use crate::net::device_qa_bridge::{run_device_qa_action, DeviceQaRequest};
use crate::net::ext_program::{run_external_program, ExternalProgramRequest};
use crate::net::kafka_wire::fetch_kafka_schema_registry;
use crate::net::plugin_registry_remote::fetch_remote_plugin_catalog;
use crate::net::process_icon::resolve_process_icons;
use crate::net::team_hub::team_hub_enterprise::{
    team_hub_approve_proposal, team_hub_list_audit, team_hub_list_proposals, team_hub_login_user,
    team_hub_submit_proposal, team_hub_sync_encrypted_env, TeamHubAccessConfig, TeamProposal,
};
use crate::net::thrift_openwire::{
    execute_openwire_action, execute_thrift_call, OpenWireActionRequest, ThriftCallRequest,
};
use crate::net::wsdl_parser::parse_wsdl_to_collection;
use crate::state::AppState;

use super::dispatch::{parse_args, to_val};

#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct WsdlArgs { wsdl_xml: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct ThriftArgs { request: ThriftCallRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct OpenWireArgs { request: OpenWireActionRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct DeviceQaArgs { request: DeviceQaRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct ProcessIconsArgs { processes: Vec<String> }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct DbIntrospectArgs { request: DbQueryRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct KafkaRegArgs { base_url: String, subject: String, #[serde(default)] version: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct HubAuthArgs { hub_url: String, token: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct SubmitPropArgs { hub_url: String, token: String, title: String, collection_json: String, #[serde(default)] summary: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct ApprovePropArgs { hub_url: String, token: String, proposal_id: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct AccessPolicyArgs { config: TeamHubAccessConfig }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct RegisterUserArgs { username: String, password: String, role: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct LoginUserArgs { hub_url: String, username: String, password: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct SyncEnvArgs { hub_url: String, token: String, passphrase: String, mode: String, #[serde(default)] env_json: Option<String> }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct ExtProgArgs { request: ExternalProgramRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct PluginCatArgs { catalog_url: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct CaptureBinArgs { #[serde(default)] format: String, #[serde(default)] filename: String, content_base64: String }

pub(crate) async fn dispatch_v060_command(
    state: Arc<AppState>,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "wsdl_parse_collection" => Some((|| {
            let a: WsdlArgs = parse_args(args.clone())?;
            to_val(parse_wsdl_to_collection(&a.wsdl_xml)?)
        })()),
        "thrift_invoke" => Some(async {
            let a: ThriftArgs = parse_args(args.clone())?;
            to_val(execute_thrift_call(a.request).await?)
        }.await),
        "openwire_execute" => Some(async {
            let a: OpenWireArgs = parse_args(args.clone())?;
            to_val(execute_openwire_action(a.request).await?)
        }.await),
        "device_qa_action" => Some((|| {
            let a: DeviceQaArgs = parse_args(args.clone())?;
            to_val(run_device_qa_action(a.request)?)
        })()),
        "proxy_process_icons" => Some((|| {
            let a: ProcessIconsArgs = parse_args(args.clone())?;
            to_val(resolve_process_icons(&a.processes))
        })()),
        "db_introspect_schema" => Some(async {
            let a: DbIntrospectArgs = parse_args(args.clone())?;
            let routed = if !a.request.ssh_tunnel_id.trim().is_empty() {
                state.ssh_tunnel.list().into_iter()
                    .find(|t| t.running && t.id == a.request.ssh_tunnel_id.trim())
                    .map(|t| rewrite_db_req_for_tunnel(&a.request, t.local_port))
                    .unwrap_or(a.request)
            } else { a.request };
            to_val(introspect_database_schema(&routed).await?)
        }.await),
        "kafka_schema_registry_fetch" => Some(async {
            let a: KafkaRegArgs = parse_args(args.clone())?;
            to_val(fetch_kafka_schema_registry(&a.base_url, &a.subject, &a.version).await?)
        }.await),
        "team_hub_list_audit" => Some(async {
            let a: HubAuthArgs = parse_args(args.clone())?;
            to_val(team_hub_list_audit(&a.hub_url, &a.token).await?)
        }.await),
        "team_hub_list_proposals" => Some(async {
            let a: HubAuthArgs = parse_args(args.clone())?;
            to_val(team_hub_list_proposals(&a.hub_url, &a.token).await?)
        }.await),
        "team_hub_submit_proposal" => Some(async {
            let a: SubmitPropArgs = parse_args(args.clone())?;
            let prop = TeamProposal {
                id: String::new(), title: a.title, collection_id: String::new(),
                collection_name: String::new(), author: String::new(), status: "open".into(),
                created_at_ms: 0, collection_json: a.collection_json, summary: a.summary,
            };
            to_val(team_hub_submit_proposal(&a.hub_url, &a.token, prop).await?)
        }.await),
        "team_hub_approve_proposal" => Some(async {
            let a: ApprovePropArgs = parse_args(args.clone())?;
            to_val(team_hub_approve_proposal(&a.hub_url, &a.token, &a.proposal_id).await?)
        }.await),
        "team_hub_set_access_policy" => Some((|| {
            let a: AccessPolicyArgs = parse_args(args.clone())?;
            let _ = state.team_hub.set_access_policy(a.config);
            to_val(true)
        })()),
        "team_hub_register_user" => Some((|| {
            let a: RegisterUserArgs = parse_args(args.clone())?;
            to_val(state.team_hub.register_user(a.username, a.password, a.role)?)
        })()),
        "team_hub_login_user" => Some(async {
            let a: LoginUserArgs = parse_args(args.clone())?;
            to_val(team_hub_login_user(&a.hub_url, &a.username, &a.password).await?)
        }.await),
        "team_hub_sync_encrypted_env" => Some(async {
            let a: SyncEnvArgs = parse_args(args.clone())?;
            to_val(team_hub_sync_encrypted_env(&a.hub_url, &a.token, &a.passphrase, &a.mode, a.env_json.as_deref().unwrap_or("{}")).await?)
        }.await),
        "ext_program_run" => Some((|| {
            let a: ExtProgArgs = parse_args(args.clone())?;
            to_val(run_external_program(&state.workspace_root(), a.request)?)
        })()),
        "plugin_fetch_catalog" => Some(async {
            let a: PluginCatArgs = parse_args(args.clone())?;
            to_val(fetch_remote_plugin_catalog(&a.catalog_url).await?)
        }.await),
        "capture_import_binary" => Some((|| {
            let a: CaptureBinArgs = parse_args(args.clone())?;
            to_val(import_capture_binary(&a.format, &a.filename, &a.content_base64)?)
        })()),
        _ => None,
    }
}
