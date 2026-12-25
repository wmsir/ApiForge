use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::net::db_client::{execute_db_query, DbQueryRequest};
use crate::net::grpc_client::{invoke_grpc_unary, parse_proto, GrpcInvokeRequest};
use crate::net::oauth2_pkce::{OAuth2PkceCompleteRequest, OAuth2PkceStartRequest};
use crate::net::socket_client::{SocketConnectRequest, SocketSendRequest};
use crate::state::AppState;

use super::dispatch::{parse_args, to_val};
use super::{push_control_to_clients, ClientMap, SOCKET_FRAME_EVENT};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseProtoArgs {
    proto_source: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GrpcInvokeArgs {
    request: GrpcInvokeRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SocketConnectArgs {
    request: SocketConnectRequest,
    #[serde(default)]
    channel_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SocketSendArgs {
    request: SocketSendRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SocketDisconnectArgs {
    session_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PkceStartArgs {
    request: OAuth2PkceStartRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PkceCompleteArgs {
    request: OAuth2PkceCompleteRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DbQueryArgs {
    request: DbQueryRequest,
}

pub(crate) async fn dispatch_protocol_command(
    state: Arc<AppState>,
    clients: ClientMap,
    client_id: &str,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "grpc_parse_proto" => Some((|| {
            let a: ParseProtoArgs = parse_args(args.clone())?;
            to_val(parse_proto(&a.proto_source))
        })()),
        "grpc_invoke_unary" => Some(
            async {
                let a: GrpcInvokeArgs = parse_args(args.clone())?;
                to_val(invoke_grpc_unary(a.request).await?)
            }
            .await,
        ),
        "socket_connect" => Some(
            async {
                let a: SocketConnectArgs = parse_args(args.clone())?;
                let c_emit = Arc::clone(&clients);
                let cid = client_id.to_string();
                let ch_id = a.channel_id;
                let sid = state
                    .sockets
                    .connect(a.request, move |frame| {
                        push_control_to_clients(
                            &c_emit,
                            Some(&cid),
                            SOCKET_FRAME_EVENT,
                            json!({ "channelId": ch_id, "frame": frame }),
                        );
                    })
                    .await?;
                to_val(sid)
            }
            .await,
        ),
        "socket_send" => Some((|| {
            let a: SocketSendArgs = parse_args(args.clone())?;
            state.sockets.send(a.request)?;
            Ok(Value::Null)
        })()),
        "socket_disconnect" => Some((|| {
            let a: SocketDisconnectArgs = parse_args(args.clone())?;
            state.sockets.disconnect(&a.session_id);
            Ok(Value::Null)
        })()),
        "oauth2_pkce_start" => Some(
            async {
                let a: PkceStartArgs = parse_args(args.clone())?;
                to_val(state.pkce.start(a.request).await?)
            }
            .await,
        ),
        "oauth2_pkce_complete" => Some(
            async {
                let a: PkceCompleteArgs = parse_args(args.clone())?;
                to_val(state.pkce.complete(a.request).await?)
            }
            .await,
        ),
        "db_execute_query" => Some(
            async {
                let a: DbQueryArgs = parse_args(args.clone())?;
                to_val(execute_db_query(a.request).await?)
            }
            .await,
        ),
        _ => None,
    }
}
