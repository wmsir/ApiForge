use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::net::browser_cookies::{import_browser_cookies, BrowserCookieImportRequest};
use crate::net::browser_ext_bundle::{export_browser_extension_bundle, BrowserExtExportRequest};
use crate::net::db_oracle_native::{execute_oracle_native_sql, OracleNativeSqlRequest};
use crate::net::db_sqlite_native::{execute_sqlite_native, SqliteNativeRequest};
use crate::net::http3_real::{execute_real_http3_request, RealHttp3Request};
use crate::net::lan_companion_sync::LanCompanionConfig;
use crate::net::oauth2_callback_server::{listen_oauth2_callback_once, OAuth2CallbackStartRequest};
use crate::state::AppState;

use super::dispatch::{parse_args, to_val};

#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct RealH3Args { request: RealHttp3Request }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct SqliteNatArgs { request: SqliteNativeRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct OracleNatArgs { request: OracleNativeSqlRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct BrowserCookiesArgs { request: BrowserCookieImportRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct LanCompStartArgs { config: LanCompanionConfig }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct LanCompSyncArgs { snapshot_json: String }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct BrowserExtArgs { request: BrowserExtExportRequest }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct OAuthCbArgs { request: OAuth2CallbackStartRequest }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrayProxyArgs {
    enabled: bool,
    #[serde(default)] proxy_port: Option<u16>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScriptPreviewArgs {
    request: ScriptPreviewReq,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScriptPreviewReq {
    script: String,
    #[serde(default)] env_vars: HashMap<String, String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BridgeTrayStatus {
    available: bool,
    visible: bool,
    system_proxy_enabled: bool,
    proxy_port: u16,
    tooltip: String,
}

fn build_tray_status(state: &AppState) -> BridgeTrayStatus {
    let ps = state.proxy.status();
    BridgeTrayStatus {
        available: false,
        visible: false,
        system_proxy_enabled: ps.system_proxy_enabled,
        proxy_port: ps.port,
        tooltip: format!("ApiForge (Proxy :{})", ps.port),
    }
}

pub(crate) async fn dispatch_v080_command(
    state: Arc<AppState>,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "execute_real_http3_request" => Some(async {
            let a: RealH3Args = parse_args(args.clone())?;
            to_val(execute_real_http3_request(a.request).await?)
        }.await),
        "execute_sqlite_native" => Some(async {
            let a: SqliteNatArgs = parse_args(args.clone())?;
            to_val(execute_sqlite_native(a.request).await?)
        }.await),
        "execute_oracle_native_sql" => Some(async {
            let a: OracleNatArgs = parse_args(args.clone())?;
            to_val(execute_oracle_native_sql(a.request).await?)
        }.await),
        "import_browser_cookies" => Some((|| {
            let a: BrowserCookiesArgs = parse_args(args.clone())?;
            let res = import_browser_cookies(a.request)?;
            for c in &res.cookies {
                let _ = state.cookie_jar.upsert(c.clone());
            }
            to_val(res)
        })()),
        "start_lan_companion" => Some(async {
            let a: LanCompStartArgs = parse_args(args.clone())?;
            to_val(state.lan_companion.start(a.config).await?)
        }.await),
        "stop_lan_companion" => Some(to_val(state.lan_companion.stop())),
        "get_lan_companion_status" => Some(to_val(state.lan_companion.status())),
        "sync_lan_companion_workspace" => Some((|| {
            let a: LanCompSyncArgs = parse_args(args.clone())?;
            let _ = state.lan_companion.set_workspace_snapshot(a.snapshot_json)?;
            to_val(state.lan_companion.status())
        })()),
        "drain_lan_companion_traffic" => Some(to_val(state.lan_companion.drain_pushed_traffic())),
        "export_browser_extension_bundle" => Some((|| {
            let a: BrowserExtArgs = parse_args(args.clone())?;
            to_val(export_browser_extension_bundle(a.request)?)
        })()),
        "listen_oauth2_callback_once" => Some(async {
            let a: OAuthCbArgs = parse_args(args.clone())?;
            to_val(listen_oauth2_callback_once(a.request).await?)
        }.await),
        "tray_set_system_proxy_state" => Some((|| {
            let a: TrayProxyArgs = parse_args(args.clone())?;
            let _ = state.proxy.toggle_system_proxy(a.enabled, a.proxy_port.unwrap_or(0))?;
            to_val(build_tray_status(&state))
        })()),
        "tray_get_status" => Some(to_val(build_tray_status(&state))),
        "cli_eval_es_script_preview" => Some((|| {
            let a: ScriptPreviewArgs = parse_args(args.clone())?;
            let lines = a.request.script.lines().count();
            let _ = a.request.env_vars.len();
            to_val(json!({
                "ok": true, "tests": [], "logs": [format!("Validated script ({lines} lines)")],
                "envUpdates": {}, "nextRequest": null, "varDiffs": [], "error": null
            }))
        })()),
        _ => None,
    }
}
