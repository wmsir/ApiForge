use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::MockRule;
use crate::net::monitor_daemon::{
    build_monitor_daemon_preview, install_monitor_daemon, MonitorDaemonRequest,
};
use crate::net::proxy_mobile_companion::build_ssl_pinning_guide;
use crate::net::proxy_quic::{probe_http3_endpoint, Http3ProbeRequest};
use crate::net::team_hub::{
    team_hub_fetch_comments, team_hub_post_comment, team_hub_pull, team_hub_push, EndpointComment,
    TeamHubStartOptions, TeamHubSyncRequest,
};
use crate::net::tun_proxy::TransparentProxyConfig;
use crate::state::AppState;

use super::dispatch::{parse_args, to_val};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Http3Args {
    request: Http3ProbeRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransparentArgs {
    config: TransparentProxyConfig,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostArgs {
    host: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DaemonPreviewArgs {
    request: MonitorDaemonRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DaemonInstallArgs {
    request: MonitorDaemonRequest,
    #[serde(default)]
    uninstall: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TeamHubStartArgs {
    port: u16,
    title: String,
    docs_html: String,
    #[serde(default)]
    mock_rules: Vec<MockRule>,
    #[serde(default)]
    tls_enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IssueTokenArgs {
    label: String,
    role: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevokeTokenArgs {
    token_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubSyncArgs {
    request: TeamHubSyncRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubCommentsArgs {
    hub_url: String,
    token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubPostCommentArgs {
    hub_url: String,
    token: String,
    comment: EndpointComment,
}

pub(crate) async fn dispatch_v040_command(
    state: Arc<AppState>,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "http3_probe_endpoint" => Some(
            async {
                let a: Http3Args = parse_args(args.clone())?;
                to_val(probe_http3_endpoint(a.request).await?)
            }
            .await,
        ),
        "transparent_proxy_start" => Some(
            async {
                let a: TransparentArgs = parse_args(args.clone())?;
                to_val(state.start_transparent_proxy(a.config).await?)
            }
            .await,
        ),
        "transparent_proxy_stop" => Some(to_val(state.transparent_proxy.stop())),
        "transparent_proxy_status" => Some(to_val(state.transparent_proxy.status())),
        "proxy_ssl_pinning_guide" => Some((|| {
            let a: HostArgs = parse_args(args.clone())?;
            to_val(build_ssl_pinning_guide(&a.host))
        })()),
        "monitor_daemon_preview" => Some((|| {
            let a: DaemonPreviewArgs = parse_args(args.clone())?;
            to_val(build_monitor_daemon_preview(&state.workspace_root(), &a.request)?)
        })()),
        "monitor_daemon_install" => Some((|| {
            let a: DaemonInstallArgs = parse_args(args.clone())?;
            to_val(install_monitor_daemon(&state.workspace_root(), &a.request, a.uninstall)?)
        })()),
        "team_hub_start" => Some(
            async {
                let a: TeamHubStartArgs = parse_args(args.clone())?;
                let ca = a.tls_enabled.then(|| state.proxy.ca_manager());
                to_val(
                    state
                        .team_hub
                        .start_with_options(TeamHubStartOptions {
                            port: a.port, title: a.title, workspace_root: state.workspace_root(),
                            docs_html: a.docs_html, mock_rules: a.mock_rules,
                            tls_enabled: a.tls_enabled, ca,
                        })
                        .await?,
                )
            }
            .await,
        ),
        "team_hub_stop" => Some(to_val(state.team_hub.stop())),
        "team_hub_status" => Some(to_val(state.team_hub.status())),
        "team_hub_issue_token" => Some((|| {
            let a: IssueTokenArgs = parse_args(args.clone())?;
            to_val(state.team_hub.issue_token(a.label, a.role)?)
        })()),
        "team_hub_revoke_token" => Some((|| {
            let a: RevokeTokenArgs = parse_args(args.clone())?;
            to_val(state.team_hub.revoke_token(&a.token_id))
        })()),
        "team_hub_pull" => Some(
            async {
                let a: HubSyncArgs = parse_args(args.clone())?;
                to_val(team_hub_pull(a.request).await?)
            }
            .await,
        ),
        "team_hub_push" => Some(
            async {
                let a: HubSyncArgs = parse_args(args.clone())?;
                to_val(team_hub_push(a.request).await?)
            }
            .await,
        ),
        "team_hub_fetch_comments" => Some(
            async {
                let a: HubCommentsArgs = parse_args(args.clone())?;
                to_val(team_hub_fetch_comments(&a.hub_url, &a.token).await?)
            }
            .await,
        ),
        "team_hub_post_comment" => Some(
            async {
                let a: HubPostCommentArgs = parse_args(args.clone())?;
                to_val(team_hub_post_comment(&a.hub_url, &a.token, a.comment).await?)
            }
            .await,
        ),
        _ => None,
    }
}
