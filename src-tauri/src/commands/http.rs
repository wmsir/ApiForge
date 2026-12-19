use tauri::{AppHandle, Emitter, State};

use crate::error::ApiForgeError;
use crate::models::{
    CollectionRunReport, CollectionRunRequest, EnvVariable, HttpRequestSpec, HttpResponseData,
};
use crate::state::AppState;

pub use apiforge_core::net::http_exec::{
    apply_runtime_http_settings, execute_and_record_history,
};

pub const RUNNER_PROGRESS_EVENT: &str = "apiforge://runner-progress";

#[tauri::command]
pub async fn send_http_request(
    state: State<'_, AppState>,
    request: HttpRequestSpec,
    env_variables: Vec<EnvVariable>,
) -> Result<HttpResponseData, ApiForgeError> {
    execute_and_record_history(&state, request, env_variables).await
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
