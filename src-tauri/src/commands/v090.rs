use std::sync::Arc;
use tauri::State;

use crate::error::ApiForgeError;
use crate::models::ProxyTrafficEntry;
use crate::net::proxy_cookie_extract::{extract_cookies_from_traffic, ProxyCookieSyncResult};
use crate::net::proxy_dns_hosts::{DnsHostRule, DnsResolvePreview};
use crate::net::proxy_grpc_decode::{
    decode_captured_grpc_body as core_decode_grpc_body, GrpcCaptureDecodeRequest,
    GrpcCaptureDecodeResult,
};
use crate::net::tun_route_guard::{TunRouteApplyRequest, TunRouteStatus};
use crate::state::AppState;

#[tauri::command]
pub fn list_dns_host_rules(state: State<'_, AppState>) -> Vec<DnsHostRule> {
    state.dns_hosts.list()
}

#[tauri::command]
pub fn save_dns_host_rules(state: State<'_, AppState>, rules: Vec<DnsHostRule>) -> Vec<DnsHostRule> {
    state.dns_hosts.replace_all(rules)
}

#[tauri::command]
pub fn resolve_dns_host_preview(
    state: State<'_, AppState>,
    host: String,
    port: Option<u16>,
) -> DnsResolvePreview {
    state.dns_hosts.resolve_override(&host, port.unwrap_or(443))
}

#[tauri::command]
pub fn decode_captured_grpc_body(
    request: GrpcCaptureDecodeRequest,
) -> Result<GrpcCaptureDecodeResult, ApiForgeError> {
    core_decode_grpc_body(request)
}

#[tauri::command]
pub fn sync_cookies_from_proxy_traffic(
    state: State<'_, AppState>,
    entries: Vec<ProxyTrafficEntry>,
) -> ProxyCookieSyncResult {
    let res = extract_cookies_from_traffic(&entries);
    for cookie in &res.cookies {
        let _ = state.cookie_jar.upsert(cookie.clone());
    }
    res
}

#[tauri::command]
pub async fn apply_tun_routes(
    state: State<'_, AppState>,
    request: TunRouteApplyRequest,
) -> Result<TunRouteStatus, ApiForgeError> {
    let guard = Arc::clone(&state.tun_route_guard);
    tauri::async_runtime::spawn_blocking(move || guard.apply(request))
        .await
        .map_err(|e| ApiForgeError::Server(format!("tun route task failed: {e}")))?
}

#[tauri::command]
pub async fn rollback_tun_routes(
    state: State<'_, AppState>,
) -> Result<TunRouteStatus, ApiForgeError> {
    let guard = Arc::clone(&state.tun_route_guard);
    tauri::async_runtime::spawn_blocking(move || guard.rollback())
        .await
        .map_err(|e| ApiForgeError::Server(format!("tun rollback task failed: {e}")))
}

#[tauri::command]
pub fn get_tun_route_status(state: State<'_, AppState>) -> TunRouteStatus {
    state.tun_route_guard.status()
}
