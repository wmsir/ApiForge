use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, CollectionRunRequest, EnvVariable, HttpRequestSpec, KeyValueItem,
    OAuth2TokenRequest, StoredCookie,
};
use crate::net::http_exec::{
    apply_collection_defaults, execute_and_record_history_cancellable, run_collection_with_progress,
};
use crate::net::oauth2::fetch_oauth2_token;
use crate::settings::AppSettings;
use crate::state::AppState;

use super::dispatch_mcp::dispatch_mcp_command;
use super::dispatch_pro::dispatch_pro_command;
use super::dispatch_protocols::dispatch_protocol_command;
use super::dispatch_v029::dispatch_v029_command;
use super::dispatch_v030::dispatch_v030_command;
use super::dispatch_v040::dispatch_v040_command;
use super::dispatch_v050::dispatch_v050_command;
use super::dispatch_v060::dispatch_v060_command;
use super::dispatch_v070::dispatch_v070_command;
use super::dispatch_v080::dispatch_v080_command;
use super::dispatch_v090::dispatch_v090_command;
use super::dispatch_v100::dispatch_v100_command;
use super::dispatch_workspace::dispatch_workspace_command;
use super::{push_control_to_clients, ClientMap, RUNNER_PROGRESS_EVENT, STREAM_FRAME_EVENT};

pub(crate) fn parse_args<T: DeserializeOwned>(args: Value) -> Result<T, ApiForgeError> {
    let normalized = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(normalized)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid command payload: {e}")))
}

pub(crate) fn to_val<T: Serialize>(value: T) -> Result<Value, ApiForgeError> {
    serde_json::to_value(value).map_err(ApiForgeError::Json)
}

fn is_telemetry_env_opted_out() -> bool {
    for key in ["APIFORGE_TELEMETRY_OPT_OUT", "FWPT_TELEMETRY_OPT_OUT"] {
        if let Ok(val) = std::env::var(key) {
            let v = val.trim().to_ascii_lowercase();
            if matches!(v.as_str(), "1" | "true" | "yes" | "on") {
                return true;
            }
        }
    }
    false
}

fn resolve_initial_locale(locale_hint: &str) -> Option<String> {
    let hint = locale_hint.trim();
    if !hint.is_empty() && hint != "C" && hint != "POSIX" {
        return Some(hint.replace('_', "-"));
    }
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() && trimmed != "C" && trimmed != "POSIX" {
                return Some(trimmed.split('.').next().unwrap_or(trimmed).replace('_', "-"));
            }
        }
    }
    sys_locale::get_locale()
        .map(|s| s.trim().replace('_', "-"))
        .filter(|s| !s.is_empty() && s != "C" && s != "POSIX")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActivateLicenseArgs {
    key_text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveSettingsArgs {
    settings: AppSettings,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SendHttpArgs {
    request: HttpRequestSpec,
    #[serde(default)]
    env_variables: Vec<EnvVariable>,
    #[serde(default)]
    collection_auth: Option<AuthConfig>,
    #[serde(default)]
    collection_headers: Option<Vec<KeyValueItem>>,
    #[serde(default)]
    request_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelHttpArgs {
    request_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FetchOAuth2Args {
    request: OAuth2TokenRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunCollectionArgs {
    request: CollectionRunRequest,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelRunArgs {
    #[serde(default)]
    run_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertCookieArgs {
    cookie: StoredCookie,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteCookieArgs {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WsConnectArgs {
    url: String,
    #[serde(default)]
    headers: Vec<KeyValueItem>,
    #[serde(default)]
    channel_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WsSendArgs {
    session_id: String,
    payload: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionIdArgs {
    session_id: String,
}

fn default_get_method() -> String {
    "GET".to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SseConnectArgs {
    url: String,
    #[serde(default = "default_get_method")]
    method: String,
    #[serde(default)]
    headers: Vec<KeyValueItem>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    channel_id: String,
}

pub(crate) async fn dispatch_command(
    state: Arc<AppState>,
    locale_hint: String,
    clients: ClientMap,
    client_id: &str,
    cmd: &str,
    args: Value,
) -> Result<Value, ApiForgeError> {
    match cmd {
        // App / License / Settings
        "get_app_info" => Ok(json!({
            "name": "ApiForge",
            "version": env!("CARGO_PKG_VERSION"),
            "identifier": "cn.fwpt.apiforge",
            "workspacePath": state.workspace_root().to_string_lossy().to_string(),
        })),
        "get_runtime_info" => {
            let (os, channel) = if cfg!(target_env = "ohos") {
                ("harmonyos", "harmonyos")
            } else {
                (std::env::consts::OS, "bridge")
            };
            Ok(json!({
                "os": os,
                "arch": std::env::consts::ARCH,
                "version": env!("CARGO_PKG_VERSION"),
                "channel": channel,
                "telemetryOptOut": is_telemetry_env_opted_out(),
            }))
        }
        "get_initial_locale" => to_val(resolve_initial_locale(&locale_hint)),
        "get_license_status" => to_val(state.license.status()),
        "activate_license" => {
            let a: ActivateLicenseArgs = parse_args(args)?;
            to_val(state.license.activate(&a.key_text)?)
        }
        "deactivate_license" => to_val(state.license.deactivate()?),
        "get_settings" => to_val(state.settings.get()),
        "save_settings" => {
            let a: SaveSettingsArgs = parse_args(args)?;
            let saved = state.settings.save(a.settings)?;
            state.proxy.set_exclude_hosts(saved.proxy_exclude_hosts.clone());
            state.proxy.set_client_certs(saved.client_certs.clone());
            to_val(saved)
        }

        // HTTP / Runner / Cookies
        "send_http_request" => {
            let a: SendHttpArgs = parse_args(args)?;
            let effective = apply_collection_defaults(
                &a.request,
                a.collection_auth.as_ref(),
                a.collection_headers.as_deref(),
            );
            let resp = execute_and_record_history_cancellable(
                &state,
                effective,
                a.env_variables,
                a.request_id,
            )
            .await?;
            to_val(resp)
        }
        "cancel_http_request" => {
            let a: CancelHttpArgs = parse_args(args)?;
            to_val(state.cancel_http_request(&a.request_id))
        }
        "fetch_oauth2_token" => {
            let a: FetchOAuth2Args = parse_args(args)?;
            to_val(fetch_oauth2_token(&a.request).await?)
        }
        "run_collection" => {
            let a: RunCollectionArgs = parse_args(args)?;
            let c_emit = Arc::clone(&clients);
            let report = run_collection_with_progress(&state, a.request, move |progress| {
                push_control_to_clients(&c_emit, None, RUNNER_PROGRESS_EVENT, json!(progress));
            })
            .await?;
            to_val(report)
        }
        "cancel_collection_run" => {
            let a: CancelRunArgs = parse_args(args)?;
            to_val(state.runner.cancel(a.run_id.as_deref()))
        }
        "list_cookies" => to_val(state.cookie_jar.list()),
        "upsert_cookie" => {
            let a: UpsertCookieArgs = parse_args(args)?;
            state.cookie_jar.upsert(a.cookie)?;
            to_val(state.cookie_jar.list())
        }
        "delete_cookie" => {
            let a: DeleteCookieArgs = parse_args(args)?;
            let _ = state.cookie_jar.delete(&a.id);
            to_val(state.cookie_jar.list())
        }
        "clear_cookies" => {
            state.cookie_jar.clear();
            to_val(Vec::<StoredCookie>::new())
        }

        // Stream (WebSocket / SSE)
        "ws_connect" => {
            let a: WsConnectArgs = parse_args(args)?;
            let c_emit = Arc::clone(&clients);
            let cid = client_id.to_string();
            let ch_id = a.channel_id;
            let session_id = state
                .ws
                .connect(&a.url, &a.headers, move |frame| {
                    push_control_to_clients(
                        &c_emit,
                        Some(&cid),
                        STREAM_FRAME_EVENT,
                        json!({ "channelId": ch_id, "frame": frame }),
                    );
                })
                .await?;
            to_val(session_id)
        }
        "ws_send" => {
            let a: WsSendArgs = parse_args(args)?;
            state.ws.send(&a.session_id, a.payload)?;
            Ok(Value::Null)
        }
        "ws_disconnect" => {
            let a: SessionIdArgs = parse_args(args)?;
            state.ws.disconnect(&a.session_id);
            Ok(Value::Null)
        }
        "sse_connect" => {
            let a: SseConnectArgs = parse_args(args)?;
            let follow_redirects = state.settings.get().follow_redirects;
            let c_emit = Arc::clone(&clients);
            let cid = client_id.to_string();
            let ch_id = a.channel_id;
            let session_id = state.sse.connect_with_redirects(
                &a.url, &a.method, &a.headers, a.body, follow_redirects,
                move |frame| {
                    push_control_to_clients(&c_emit, Some(&cid), STREAM_FRAME_EVENT, json!({ "channelId": ch_id, "frame": frame }));
                },
            ).await?;
            to_val(session_id)
        }
        "sse_disconnect" => {
            let a: SessionIdArgs = parse_args(args)?;
            state.sse.disconnect(&a.session_id);
            Ok(Value::Null)
        }
        _ => {
            if let Some(res) = dispatch_workspace_command(&state, cmd, &args) { return res; }
            if let Some(res) = dispatch_pro_command(Arc::clone(&state), Arc::clone(&clients), client_id, cmd, &args).await { return res; }
            if let Some(res) = dispatch_protocol_command(Arc::clone(&state), Arc::clone(&clients), client_id, cmd, &args).await { return res; }
            if let Some(res) = dispatch_v029_command(Arc::clone(&state), Arc::clone(&clients), client_id, cmd, &args).await { return res; }
            if let Some(res) = dispatch_v030_command(Arc::clone(&state), Arc::clone(&clients), client_id, cmd, &args).await { return res; }
            if let Some(res) = dispatch_v040_command(Arc::clone(&state), cmd, &args).await { return res; }
            if let Some(res) = dispatch_v050_command(Arc::clone(&state), cmd, &args).await { return res; }
            if let Some(res) = dispatch_v060_command(Arc::clone(&state), cmd, &args).await { return res; }
            if let Some(res) = dispatch_v070_command(Arc::clone(&state), cmd, &args).await { return res; }
            if let Some(res) = dispatch_v080_command(Arc::clone(&state), cmd, &args).await { return res; }
            if let Some(res) = dispatch_v090_command(Arc::clone(&state), cmd, &args).await { return res; }
            if let Some(res) = dispatch_v100_command(Arc::clone(&state), cmd, &args).await { return res; }
            if let Some(res) = dispatch_mcp_command(state, clients, cmd, &args).await { return res; }
            Err(ApiForgeError::InvalidInput(format!("unknown command: {cmd}")))
        }
    }
}
