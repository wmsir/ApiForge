use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::models::OAuth2RefreshRequest;
use crate::net::extra_protocols::{execute_mqtt_action, MqttActionRequest};
use crate::net::grpc_bidi::{GrpcBidiOpenRequest, GrpcBidiSendRequest};
use crate::net::oauth2::refresh_oauth2_token;
use crate::state::AppState;
use crate::workspace::git_ops::{
    git_workspace_commit, git_workspace_diff, git_workspace_status, git_workspace_sync,
};

use super::dispatch::{parse_args, to_val};
use super::{push_control_to_clients, ClientMap, GRPC_BIDI_FRAME_EVENT};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrpcBidiOpenArgs {
    request: GrpcBidiOpenRequest,
    #[serde(default)]
    channel_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrpcBidiSendArgs {
    request: GrpcBidiSendRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIdArgs {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MqttArgs {
    request: MqttActionRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RefreshOAuth2Args {
    request: OAuth2RefreshRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitDiffArgs {
    #[serde(default)]
    file_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitCommitArgs {
    message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GitSyncArgs {
    action: String,
}

pub(crate) async fn dispatch_v029_command(
    state: Arc<AppState>,
    clients: ClientMap,
    client_id: &str,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "grpc_stream_open" => Some(
            async {
                let a: GrpcBidiOpenArgs = parse_args(args.clone())?;
                let c_emit = Arc::clone(&clients);
                let cid = client_id.to_string();
                let ch_id = a.channel_id;
                let sid = state
                    .grpc_bidi
                    .open(a.request, move |frame| {
                        push_control_to_clients(
                            &c_emit,
                            Some(&cid),
                            GRPC_BIDI_FRAME_EVENT,
                            json!({ "channelId": ch_id, "frame": frame }),
                        );
                    })
                    .await?;
                to_val(sid)
            }
            .await,
        ),
        "grpc_stream_send" => Some((|| {
            let a: GrpcBidiSendArgs = parse_args(args.clone())?;
            state.grpc_bidi.send(a.request)?;
            Ok(Value::Null)
        })()),
        "grpc_stream_half_close" => Some((|| {
            let a: SessionIdArgs = parse_args(args.clone())?;
            state.grpc_bidi.half_close(&a.session_id)?;
            Ok(Value::Null)
        })()),
        "grpc_stream_close" => Some((|| {
            let a: SessionIdArgs = parse_args(args.clone())?;
            state.grpc_bidi.close(&a.session_id);
            Ok(Value::Null)
        })()),
        "mqtt_execute_action" => Some(
            async {
                let a: MqttArgs = parse_args(args.clone())?;
                to_val(execute_mqtt_action(a.request).await?)
            }
            .await,
        ),
        "refresh_oauth2_token" => Some(
            async {
                let a: RefreshOAuth2Args = parse_args(args.clone())?;
                to_val(refresh_oauth2_token(&a.request).await?)
            }
            .await,
        ),
        "git_workspace_status" => Some((|| to_val(git_workspace_status(&state.workspace_root())?))()),
        "git_workspace_diff" => Some((|| {
            let a: GitDiffArgs = parse_args(args.clone())?;
            to_val(git_workspace_diff(&state.workspace_root(), a.file_path.as_deref())?)
        })()),
        "git_workspace_commit" => Some((|| {
            let a: GitCommitArgs = parse_args(args.clone())?;
            to_val(git_workspace_commit(&state.workspace_root(), &a.message)?)
        })()),
        "git_workspace_sync" => Some((|| {
            let a: GitSyncArgs = parse_args(args.clone())?;
            to_val(git_workspace_sync(&state.workspace_root(), &a.action)?)
        })()),
        _ => None,
    }
}
