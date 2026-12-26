use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::net::ai_assistant::{run_ai_assist, AiAssistRequest};
use crate::net::amqp_stomp::{
    execute_amqp_action, execute_stomp_action, AmqpActionRequest, StompActionRequest,
};
use crate::net::browser_launcher::{launch_isolated_proxy_browser, BrowserLaunchRequest};
use crate::net::capture_import::{import_capture_session, CaptureImportRequest};
use crate::net::graphql_sub::GraphqlSubOpenRequest;
use crate::net::http3_client::{execute_http3_request, Http3RequestSpec};
use crate::net::mock_expectations::MockExpectationRule;
use crate::net::proxy_socks::SocksAuthConfig;
use crate::net::ssh_tunnel::SshTunnelConfig;
use crate::net::team_hub::{
    team_hub_fetch_history, team_hub_merge_collection, TeamHubSyncRequest,
};
use crate::state::AppState;

use super::dispatch::{parse_args, to_val};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrowserArgs { request: BrowserLaunchRequest }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubAuthArgs { hub_url: String, token: String }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubSyncArgs { request: TeamHubSyncRequest }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AmqpArgs { request: AmqpActionRequest }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StompArgs { request: StompActionRequest }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshStartArgs { config: SshTunnelConfig }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SshStopArgs { tunnel_id: String }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GqlSubOpenArgs { request: GraphqlSubOpenRequest }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIdArgs { session_id: String }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureImportArgs { request: CaptureImportRequest }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Http3ReqArgs { request: Http3RequestSpec }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiAssistArgs { request: AiAssistRequest }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MockExpArgs { expectations: Vec<MockExpectationRule> }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SocksAuthArgs { #[serde(default)] username: String, #[serde(default)] password: String }

pub(crate) async fn dispatch_v050_command(
    state: Arc<AppState>,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "launch_isolated_proxy_browser" => Some((|| {
            let a: BrowserArgs = parse_args(args.clone())?;
            to_val(launch_isolated_proxy_browser(a.request)?)
        })()),
        "team_hub_fetch_history" => Some(async {
            let a: HubAuthArgs = parse_args(args.clone())?;
            to_val(team_hub_fetch_history(&a.hub_url, &a.token).await?)
        }.await),
        "team_hub_merge_collection" => Some(async {
            let a: HubSyncArgs = parse_args(args.clone())?;
            to_val(team_hub_merge_collection(a.request).await?)
        }.await),
        "amqp_execute" => Some(async {
            let a: AmqpArgs = parse_args(args.clone())?;
            to_val(execute_amqp_action(a.request).await?)
        }.await),
        "stomp_execute" => Some(async {
            let a: StompArgs = parse_args(args.clone())?;
            to_val(execute_stomp_action(a.request).await?)
        }.await),
        "ssh_tunnel_start" => Some(async {
            let a: SshStartArgs = parse_args(args.clone())?;
            to_val(state.ssh_tunnel.start(a.config).await?)
        }.await),
        "ssh_tunnel_stop" => Some((|| {
            let a: SshStopArgs = parse_args(args.clone())?;
            to_val(state.ssh_tunnel.stop(&a.tunnel_id))
        })()),
        "ssh_tunnel_list" => Some(to_val(state.ssh_tunnel.list())),
        "graphql_sub_open" => Some(async {
            let a: GqlSubOpenArgs = parse_args(args.clone())?;
            to_val(state.graphql_sub.open(a.request).await?)
        }.await),
        "graphql_sub_poll" => Some((|| {
            let a: SessionIdArgs = parse_args(args.clone())?;
            to_val(state.graphql_sub.poll(&a.session_id))
        })()),
        "graphql_sub_close" => Some((|| {
            let a: SessionIdArgs = parse_args(args.clone())?;
            to_val(state.graphql_sub.close(&a.session_id))
        })()),
        "capture_import_session" => Some((|| {
            let a: CaptureImportArgs = parse_args(args.clone())?;
            to_val(import_capture_session(a.request)?)
        })()),
        "http3_send_request" => Some(async {
            let a: Http3ReqArgs = parse_args(args.clone())?;
            to_val(execute_http3_request(a.request).await?)
        }.await),
        "ai_assist_run" => Some(async {
            let a: AiAssistArgs = parse_args(args.clone())?;
            to_val(run_ai_assist(a.request).await?)
        }.await),
        "mock_save_expectations" => Some((|| {
            let a: MockExpArgs = parse_args(args.clone())?;
            to_val(state.mock.set_expectations(a.expectations))
        })()),
        "proxy_set_socks_auth" => Some((|| {
            let a: SocksAuthArgs = parse_args(args.clone())?;
            let enabled = !a.username.trim().is_empty();
            let cfg = SocksAuthConfig { enabled, username: a.username.trim().into(), password: a.password };
            to_val(state.proxy.set_socks_auth(cfg)?)
        })()),
        _ => None,
    }
}
