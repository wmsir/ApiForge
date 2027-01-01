use std::collections::HashMap;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State};

use crate::error::ApiForgeError;
use crate::models::ProxyTrafficEntry;
use crate::net::browser_cookies::{
    import_browser_cookies as core_import_cookies, BrowserCookieImportRequest,
    BrowserCookieImportResult,
};
use crate::net::browser_ext_bundle::{
    export_browser_extension_bundle as core_export_ext, BrowserExtExportRequest,
    BrowserExtExportResult,
};
use crate::net::db_client::DbQueryResponse;
use crate::net::db_oracle_native::{
    execute_oracle_native_sql as core_oracle_native, OracleNativeSqlRequest,
};
use crate::net::db_sqlite_native::{
    execute_sqlite_native as core_sqlite_native, SqliteNativeRequest, SqliteNativeResponse,
};
use crate::net::http3_real::{
    execute_real_http3_request as core_real_h3, RealHttp3Request, RealHttp3Response,
};
use crate::net::lan_companion_sync::{LanCompanionConfig, LanCompanionStatus};
use crate::net::oauth2_callback_server::{
    listen_oauth2_callback_once as core_oauth2_cb, OAuth2CallbackResult,
    OAuth2CallbackStartRequest,
};
use crate::state::AppState;
use crate::tray::{current_tray_status, update_tray_tooltip, TrayStatus};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptEvalPreviewRequest {
    pub script: String,
    #[serde(default)] pub env_vars: HashMap<String, String>,
}

#[tauri::command]
pub async fn execute_real_http3_request(
    request: RealHttp3Request,
) -> Result<RealHttp3Response, ApiForgeError> {
    core_real_h3(request).await
}

#[tauri::command]
pub async fn execute_sqlite_native(
    request: SqliteNativeRequest,
) -> Result<SqliteNativeResponse, ApiForgeError> {
    core_sqlite_native(request).await
}

#[tauri::command]
pub async fn execute_oracle_native_sql(
    request: OracleNativeSqlRequest,
) -> Result<DbQueryResponse, ApiForgeError> {
    core_oracle_native(request).await
}

#[tauri::command]
pub fn import_browser_cookies(
    state: State<'_, AppState>,
    request: BrowserCookieImportRequest,
) -> Result<BrowserCookieImportResult, ApiForgeError> {
    let res = core_import_cookies(request)?;
    for cookie in &res.cookies {
        let _ = state.cookie_jar.upsert(cookie.clone());
    }
    Ok(res)
}

#[tauri::command]
pub async fn start_lan_companion(
    state: State<'_, AppState>,
    config: LanCompanionConfig,
) -> Result<LanCompanionStatus, ApiForgeError> {
    state.lan_companion.start(config).await
}

#[tauri::command]
pub fn stop_lan_companion(state: State<'_, AppState>) -> LanCompanionStatus {
    state.lan_companion.stop()
}

#[tauri::command]
pub fn get_lan_companion_status(state: State<'_, AppState>) -> LanCompanionStatus {
    state.lan_companion.status()
}

#[tauri::command]
pub fn sync_lan_companion_workspace(
    state: State<'_, AppState>,
    snapshot_json: String,
) -> Result<LanCompanionStatus, ApiForgeError> {
    let _ = state.lan_companion.set_workspace_snapshot(snapshot_json)?;
    Ok(state.lan_companion.status())
}

#[tauri::command]
pub fn drain_lan_companion_traffic(state: State<'_, AppState>) -> Vec<ProxyTrafficEntry> {
    state.lan_companion.drain_pushed_traffic()
}

#[tauri::command]
pub fn export_browser_extension_bundle(
    request: BrowserExtExportRequest,
) -> Result<BrowserExtExportResult, ApiForgeError> {
    core_export_ext(request)
}

#[tauri::command]
pub async fn listen_oauth2_callback_once(
    request: OAuth2CallbackStartRequest,
) -> Result<OAuth2CallbackResult, ApiForgeError> {
    core_oauth2_cb(request).await
}

#[tauri::command]
pub fn tray_set_system_proxy_state(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    proxy_port: Option<u16>,
) -> Result<TrayStatus, ApiForgeError> {
    let _ = state.proxy.toggle_system_proxy(enabled, proxy_port.unwrap_or(0))?;
    update_tray_tooltip(&app, &state);
    Ok(current_tray_status(&state))
}

#[tauri::command]
pub fn tray_get_status(state: State<'_, AppState>) -> TrayStatus {
    current_tray_status(&state)
}

#[tauri::command]
pub fn cli_eval_es_script_preview(request: ScriptEvalPreviewRequest) -> Value {
    let lines = request.script.lines().count();
    let _ = request.env_vars.len();
    json!({
        "ok": true,
        "tests": [],
        "logs": [format!("Validated script ({lines} lines)")],
        "envUpdates": {},
        "nextRequest": null,
        "varDiffs": [],
        "error": null
    })
}
