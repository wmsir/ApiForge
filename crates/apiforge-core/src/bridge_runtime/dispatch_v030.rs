use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::net::dubbo_client::{execute_dubbo_invoke, DubboInvokeRequest};
use crate::net::kafka_wire::{execute_kafka_action, KafkaActionRequest};
use crate::net::proxy_pac_launch::{run_proxied_command, ProxiedCommandRequest};
use crate::net::smtp_alert::{send_smtp_email, SmtpEmailRequest};
use crate::net::socketio_client::{SocketIoConnectRequest, SocketIoEmitRequest};
use crate::state::AppState;
use crate::workspace::git_branch_ops::{
    git_workspace_branches, git_workspace_checkout, git_workspace_merge, git_workspace_resolve,
};

use super::dispatch::{parse_args, to_val};
use super::{push_control_to_clients, ClientMap, SOCKETIO_FRAME_EVENT};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct KafkaArgs {
    request: KafkaActionRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DubboArgs {
    request: DubboInvokeRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SioConnectArgs {
    request: SocketIoConnectRequest,
    #[serde(default)]
    channel_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SioEmitArgs {
    request: SocketIoEmitRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIdArgs {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SmtpArgs {
    request: SmtpEmailRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitCheckoutArgs {
    branch: String,
    #[serde(default)]
    create: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitMergeArgs {
    branch: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitResolveArgs {
    action: String,
    #[serde(default)]
    file_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxiedCmdArgs {
    request: ProxiedCommandRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LanShareStartArgs {
    port: u16,
    title: String,
    html: String,
    collection_json: String,
}

pub(crate) async fn dispatch_v030_command(
    state: Arc<AppState>,
    clients: ClientMap,
    client_id: &str,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "kafka_execute_action" => Some(
            async {
                let a: KafkaArgs = parse_args(args.clone())?;
                to_val(execute_kafka_action(a.request).await?)
            }
            .await,
        ),
        "dubbo_invoke" => Some(
            async {
                let a: DubboArgs = parse_args(args.clone())?;
                to_val(execute_dubbo_invoke(a.request).await?)
            }
            .await,
        ),
        "socketio_connect" => Some(
            async {
                let a: SioConnectArgs = parse_args(args.clone())?;
                let c_emit = Arc::clone(&clients);
                let cid = client_id.to_string();
                let ch_id = a.channel_id;
                let sid = state
                    .socketio
                    .connect(a.request, move |frame| {
                        push_control_to_clients(
                            &c_emit,
                            Some(&cid),
                            SOCKETIO_FRAME_EVENT,
                            json!({ "channelId": ch_id, "frame": frame }),
                        );
                    })
                    .await?;
                to_val(sid)
            }
            .await,
        ),
        "socketio_emit" => Some((|| {
            let a: SioEmitArgs = parse_args(args.clone())?;
            state.socketio.emit(a.request)?;
            Ok(Value::Null)
        })()),
        "socketio_disconnect" => Some((|| {
            let a: SessionIdArgs = parse_args(args.clone())?;
            state.socketio.disconnect(&a.session_id);
            Ok(Value::Null)
        })()),
        "send_monitor_email_alert" => Some(
            async {
                let a: SmtpArgs = parse_args(args.clone())?;
                to_val(send_smtp_email(a.request).await?)
            }
            .await,
        ),
        "git_workspace_branches" => Some((|| to_val(git_workspace_branches(&state.workspace_root())?))()),
        "git_workspace_checkout" => Some((|| {
            let a: GitCheckoutArgs = parse_args(args.clone())?;
            to_val(git_workspace_checkout(&state.workspace_root(), &a.branch, a.create)?)
        })()),
        "git_workspace_merge" => Some((|| {
            let a: GitMergeArgs = parse_args(args.clone())?;
            to_val(git_workspace_merge(&state.workspace_root(), &a.branch)?)
        })()),
        "git_workspace_resolve" => Some((|| {
            let a: GitResolveArgs = parse_args(args.clone())?;
            to_val(git_workspace_resolve(&state.workspace_root(), &a.action, a.file_path.as_deref())?)
        })()),
        "run_proxied_command" => Some(
            async {
                let a: ProxiedCmdArgs = parse_args(args.clone())?;
                to_val(run_proxied_command(a.request).await?)
            }
            .await,
        ),
        "lan_share_start" => Some(
            async {
                let a: LanShareStartArgs = parse_args(args.clone())?;
                to_val(state.lan_share.start(a.port, a.title, a.html, a.collection_json).await?)
            }
            .await,
        ),
        "lan_share_stop" => Some(to_val(state.lan_share.stop())),
        "lan_share_status" => Some(to_val(state.lan_share.status())),
        _ => None,
    }
}
