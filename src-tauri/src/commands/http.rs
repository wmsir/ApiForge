use tauri::{AppHandle, Emitter, State};

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, CollectionRunReport, CollectionRunRequest, EnvVariable, HttpRequestSpec,
    HttpResponseData, KeyValueItem, OAuth2TokenRequest, OAuth2TokenResponse,
};
use crate::state::AppState;

pub use apiforge_core::net::http_exec::{
    apply_collection_defaults, apply_runtime_http_settings, execute_and_record_history,
    execute_and_record_history_cancellable,
};

pub const RUNNER_PROGRESS_EVENT: &str = "apiforge://runner-progress";

#[tauri::command]
pub async fn send_http_request(
    state: State<'_, AppState>,
    request: HttpRequestSpec,
    env_variables: Vec<EnvVariable>,
    collection_auth: Option<AuthConfig>,
    collection_headers: Option<Vec<KeyValueItem>>,
    request_id: Option<String>,
) -> Result<HttpResponseData, ApiForgeError> {
    let effective = apply_collection_defaults(
        &request,
        collection_auth.as_ref(),
        collection_headers.as_deref(),
    );
    execute_and_record_history_cancellable(&state, effective, env_variables, request_id).await
}

#[tauri::command]
pub fn cancel_http_request(state: State<'_, AppState>, request_id: String) -> bool {
    state.cancel_http_request(&request_id)
}

#[tauri::command]
pub async fn fetch_oauth2_token(
    request: OAuth2TokenRequest,
) -> Result<OAuth2TokenResponse, ApiForgeError> {
    apiforge_core::net::oauth2::fetch_oauth2_token(&request).await
}

#[tauri::command]
pub async fn run_collection(
    app: AppHandle,
    state: State<'_, AppState>,
    request: CollectionRunRequest,
) -> Result<CollectionRunReport, ApiForgeError> {
    let handle = app.clone();
    apiforge_core::net::http_exec::run_collection_with_progress(&state, request, move |progress| {
        let _ = handle.emit(RUNNER_PROGRESS_EVENT, progress);
    })
    .await
}

#[tauri::command]
pub fn cancel_collection_run(state: State<'_, AppState>, run_id: Option<String>) -> bool {
    state.runner.cancel(run_id.as_deref())
}

#[cfg(test)]
#[path = "http_tests.rs"]
mod tests;
