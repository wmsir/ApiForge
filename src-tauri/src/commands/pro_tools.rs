use std::sync::Arc;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, State};

use crate::error::ApiForgeError;
use crate::models::{
    BenchmarkConfig, BenchmarkProgress, BenchmarkReport, BreakpointDecision, BreakpointPauseEvent,
    CaCertInfo, MockRule, MockServerStatus, ProxyRulesBundle, ProxyStartOptions, ProxyStatus,
    ProxyTrafficEntry, ReverseProxyRule, ReverseProxyRuntimeStatus,
};
use crate::net::proxy_script::ProxyScriptEvalResult;
use crate::state::AppState;

pub const PROXY_ENTRY_EVENT: &str = "apiforge://proxy-entry";
pub const PROXY_BREAKPOINT_EVENT: &str = "apiforge://proxy-breakpoint";
pub const PROXY_SCRIPT_EVAL_EVENT: &str = "apiforge://proxy-script-eval";
pub const MOCK_HIT_EVENT: &str = "apiforge://mock-hit";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MockHitPayload {
    rule_id: String,
    hit_count: u64,
}

#[tauri::command]
pub async fn proxy_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: u16,
) -> Result<ProxyStatus, ApiForgeError> {
    proxy_start_ex(
        app,
        state,
        ProxyStartOptions {
            port,
            mitm_enabled: true,
            lan_enabled: false,
            system_proxy: false,
        },
    )
    .await
}

#[tauri::command]
pub async fn proxy_start_ex(
    app: AppHandle,
    state: State<'_, AppState>,
    options: ProxyStartOptions,
) -> Result<ProxyStatus, ApiForgeError> {
    state.license.require_pro(&["proxy_start"])?;
    state.proxy.set_exclude_hosts(state.settings.get().proxy_exclude_hosts);
    let bp_handle = app.clone();
    state.proxy.set_breakpoint_callback(move |evt| {
        let _ = bp_handle.emit(PROXY_BREAKPOINT_EVENT, evt);
    });
    let sc_handle = app.clone();
    state.proxy.set_script_callback(move |evt| {
        let _ = sc_handle.emit(PROXY_SCRIPT_EVAL_EVENT, evt);
    });
    let handle = app.clone();
    state
        .proxy
        .start_with_options(options, move |entry| {
            let _ = handle.emit(PROXY_ENTRY_EVENT, entry);
        })
        .await
}

#[tauri::command]
pub fn proxy_stop(state: State<'_, AppState>) -> ProxyStatus {
    state.proxy.stop();
    state.proxy.status()
}

#[tauri::command]
pub fn proxy_status(state: State<'_, AppState>) -> ProxyStatus {
    state.proxy.status()
}

#[tauri::command]
pub fn proxy_list_entries(state: State<'_, AppState>) -> Vec<ProxyTrafficEntry> {
    state.proxy.list_entries()
}

#[tauri::command]
pub fn proxy_clear_entries(state: State<'_, AppState>) -> ProxyStatus {
    state.proxy.clear_entries();
    state.proxy.status()
}

#[tauri::command]
pub fn proxy_get_rules(state: State<'_, AppState>) -> ProxyRulesBundle {
    state.proxy.get_rules()
}

#[tauri::command]
pub fn proxy_save_rules(
    state: State<'_, AppState>,
    bundle: ProxyRulesBundle,
) -> Result<ProxyRulesBundle, ApiForgeError> {
    state.license.require_pro(&["proxy_save_rules"])?;
    Ok(state.proxy.save_rules(bundle))
}

#[tauri::command]
pub fn proxy_get_ca_info(state: State<'_, AppState>) -> Result<CaCertInfo, ApiForgeError> {
    state.proxy.ca_info()
}

#[tauri::command]
pub fn proxy_regenerate_ca(state: State<'_, AppState>) -> Result<CaCertInfo, ApiForgeError> {
    state.license.require_pro(&["proxy_regenerate_ca"])?;
    state.proxy.regenerate_ca()
}

#[tauri::command]
pub fn proxy_install_ca(state: State<'_, AppState>) -> Result<String, ApiForgeError> {
    state.license.require_pro(&["proxy_install_ca"])?;
    state.proxy.install_ca()
}

#[tauri::command]
pub fn proxy_resolve_script(state: State<'_, AppState>, result: ProxyScriptEvalResult) -> bool {
    state.proxy.resolve_script(result)
}

#[tauri::command]
pub fn proxy_toggle_system_proxy(
    state: State<'_, AppState>,
    enabled: bool,
    port: u16,
) -> Result<ProxyStatus, ApiForgeError> {
    state.license.require_pro(&["proxy_toggle_system_proxy"])?;
    state.proxy.toggle_system_proxy(enabled, port)
}

#[tauri::command]
pub fn proxy_list_breakpoints(state: State<'_, AppState>) -> Vec<BreakpointPauseEvent> {
    state.proxy.list_breakpoints()
}

#[tauri::command]
pub fn proxy_resolve_breakpoint(
    state: State<'_, AppState>,
    decision: BreakpointDecision,
) -> bool {
    state.proxy.resolve_breakpoint(decision)
}

#[tauri::command]
pub fn proxy_reverse_statuses(state: State<'_, AppState>) -> Vec<ReverseProxyRuntimeStatus> {
    state.proxy.reverse_statuses()
}

#[tauri::command]
pub async fn proxy_sync_reverse_proxies(
    app: AppHandle,
    state: State<'_, AppState>,
    rules: Vec<ReverseProxyRule>,
) -> Result<Vec<ReverseProxyRuntimeStatus>, ApiForgeError> {
    state.license.require_pro(&["proxy_sync_reverse_proxies"])?;
    let bp_handle = app.clone();
    state.proxy.set_breakpoint_callback(move |evt| {
        let _ = bp_handle.emit(PROXY_BREAKPOINT_EVENT, evt);
    });
    let sc_handle = app.clone();
    state.proxy.set_script_callback(move |evt| {
        let _ = sc_handle.emit(PROXY_SCRIPT_EVAL_EVENT, evt);
    });
    let handle = app.clone();
    state
        .proxy
        .sync_reverse_proxies(
            rules,
            Some(Arc::new(move |entry| {
                let _ = handle.emit(PROXY_ENTRY_EVENT, entry);
            })),
        )
        .await
}

#[tauri::command]
pub async fn mock_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: u16,
) -> Result<MockServerStatus, ApiForgeError> {
    state.license.require_pro(&["mock_start"])?;
    let handle = app.clone();
    state
        .mock
        .start(port, move |rule_id, hit_count| {
            let _ = handle.emit(MOCK_HIT_EVENT, MockHitPayload { rule_id, hit_count });
        })
        .await
}

#[tauri::command]
pub fn mock_stop(state: State<'_, AppState>) -> MockServerStatus {
    state.mock.stop();
    state.mock.status()
}

#[tauri::command]
pub fn mock_status(state: State<'_, AppState>) -> MockServerStatus {
    state.mock.status()
}

#[tauri::command]
pub fn mock_update_rules(state: State<'_, AppState>, rules: Vec<MockRule>) -> MockServerStatus {
    state.mock.update_rules(rules)
}

#[tauri::command]
pub async fn mock_generate_from_collection(
    state: State<'_, AppState>,
    collection_id: String,
) -> Result<MockServerStatus, ApiForgeError> {
    state.license.require_pro(&["mock_generate_from_collection"])?;
    let root = state.workspace_root();
    let generated = tauri::async_runtime::spawn_blocking(move || {
        crate::workspace::yaml_store::ensure_workspace_dir(&root)?;
        let cols = crate::workspace::yaml_store::list_collections(&root)?;
        let col = cols
            .into_iter()
            .find(|c| c.id == collection_id || c.file_name == collection_id)
            .ok_or_else(|| {
                ApiForgeError::Workspace(format!("collection not found: {collection_id}"))
            })?;
        Ok::<_, ApiForgeError>(crate::net::mock_server::generate_rules_from_collection(&col))
    })
    .await
    .map_err(|err| ApiForgeError::Workspace(format!("blocking task failed: {err}")))??;
    Ok(state.mock.merge_rules(generated))
}

#[tauri::command]
pub async fn run_benchmark(
    state: State<'_, AppState>,
    mut config: BenchmarkConfig,
    on_progress: Channel<BenchmarkProgress>,
) -> Result<BenchmarkReport, ApiForgeError> {
    state.license.require_pro(&["run_benchmark"])?;
    let settings = state.settings.get();
    crate::commands::http::apply_runtime_http_settings(&mut config.request, &settings);
    state
        .benchmark
        .run(config, move |progress| {
            let _ = on_progress.send(progress);
        })
        .await
}

#[tauri::command]
pub fn cancel_benchmark(state: State<'_, AppState>, run_id: String) -> bool {
    state.benchmark.cancel(&run_id)
}
