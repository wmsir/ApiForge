use tauri::State;

use crate::error::ApiForgeError;
use crate::net::proxy_map_rules::{preview_bundle, MapRulePreviewResult, ProxyMapBundle};
use crate::net::tls_inspect::{
    inspect_tls_certificate as core_inspect_tls, TlsInspectRequest, TlsInspectResult,
};
use crate::state::AppState;

#[tauri::command]
pub fn proxy_get_map_rules(state: State<'_, AppState>) -> ProxyMapBundle {
    state.map_rules.get()
}

#[tauri::command]
pub fn proxy_save_map_rules(
    state: State<'_, AppState>,
    bundle: ProxyMapBundle,
) -> ProxyMapBundle {
    state.map_rules.replace(bundle)
}

#[tauri::command]
pub fn proxy_test_map_rule(
    state: State<'_, AppState>,
    url: String,
    method: Option<String>,
    bundle: Option<ProxyMapBundle>,
) -> MapRulePreviewResult {
    let m = method.as_deref().unwrap_or("GET");
    match bundle.as_ref() {
        Some(b) => preview_bundle(b, &url, m),
        None => state.map_rules.preview_url(&url, m),
    }
}

#[tauri::command]
pub async fn inspect_tls_certificate(
    request: TlsInspectRequest,
) -> Result<TlsInspectResult, ApiForgeError> {
    core_inspect_tls(request).await
}
