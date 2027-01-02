use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::ProxyTrafficEntry;
use crate::net::proxy_cookie_extract::extract_cookies_from_traffic;
use crate::net::proxy_dns_hosts::DnsHostRule;
use crate::net::proxy_grpc_decode::{decode_captured_grpc_body, GrpcCaptureDecodeRequest};
use crate::net::tun_route_guard::TunRouteApplyRequest;
use crate::state::AppState;

use super::dispatch::{parse_args, to_val};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveDnsRulesArgs {
    #[serde(default)]
    rules: Vec<DnsHostRule>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveDnsArgs {
    host: String,
    #[serde(default)]
    port: Option<u16>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DecodeGrpcArgs {
    request: GrpcCaptureDecodeRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncCookiesArgs {
    #[serde(default)]
    entries: Vec<ProxyTrafficEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyTunArgs {
    request: TunRouteApplyRequest,
}

pub(crate) async fn dispatch_v090_command(
    state: Arc<AppState>,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "list_dns_host_rules" => Some(to_val(state.dns_hosts.list())),
        "save_dns_host_rules" => Some((|| {
            let a: SaveDnsRulesArgs = parse_args(args.clone())?;
            to_val(state.dns_hosts.replace_all(a.rules))
        })()),
        "resolve_dns_host_preview" => Some((|| {
            let a: ResolveDnsArgs = parse_args(args.clone())?;
            to_val(state.dns_hosts.resolve_override(&a.host, a.port.unwrap_or(443)))
        })()),
        "decode_captured_grpc_body" => Some((|| {
            let a: DecodeGrpcArgs = parse_args(args.clone())?;
            to_val(decode_captured_grpc_body(a.request)?)
        })()),
        "sync_cookies_from_proxy_traffic" => Some((|| {
            let a: SyncCookiesArgs = parse_args(args.clone())?;
            let res = extract_cookies_from_traffic(&a.entries);
            for c in &res.cookies {
                let _ = state.cookie_jar.upsert(c.clone());
            }
            to_val(res)
        })()),
        "apply_tun_routes" => Some(async {
            let a: ApplyTunArgs = parse_args(args.clone())?;
            let guard = Arc::clone(&state.tun_route_guard);
            let status = tokio::task::spawn_blocking(move || guard.apply(a.request))
                .await
                .map_err(|e| ApiForgeError::Server(format!("tun route task failed: {e}")))??;
            to_val(status)
        }.await),
        "rollback_tun_routes" => Some(async {
            let guard = Arc::clone(&state.tun_route_guard);
            let status = tokio::task::spawn_blocking(move || guard.rollback())
                .await
                .map_err(|e| ApiForgeError::Server(format!("tun rollback task failed: {e}")))?;
            to_val(status)
        }.await),
        "get_tun_route_status" => Some(to_val(state.tun_route_guard.status())),
        _ => None,
    }
}
