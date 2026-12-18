use tauri::{AppHandle, Emitter, State};

use crate::error::ApiForgeError;
use crate::models::{
    CollectionRunReport, CollectionRunRequest, EnvVariable, HistoryEntry, HttpRequestSpec,
    HttpResponseData,
};
use crate::net::http_client::execute_http_request;
use crate::net::redact::now_ms;
use crate::state::AppState;
use crate::workspace::yaml_store;

pub const RUNNER_PROGRESS_EVENT: &str = "apiforge://runner-progress";

#[tauri::command]
pub async fn send_http_request(
    state: State<'_, AppState>,
    request: HttpRequestSpec,
    env_variables: Vec<EnvVariable>,
) -> Result<HttpResponseData, ApiForgeError> {
    let response = execute_http_request(&request, &env_variables).await?;
    state.push_history(HistoryEntry {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        method: request.method.clone(),
        url: response.final_url.clone(),
        status: response.status,
        duration_ms: response.duration_ms,
        size_bytes: response.size_bytes,
        request,
    });
    Ok(response)
}

#[tauri::command]
pub async fn run_collection(
    app: AppHandle,
    state: State<'_, AppState>,
    mut request: CollectionRunRequest,
) -> Result<CollectionRunReport, ApiForgeError> {
    let root = state.workspace_root();
    if request.requests.is_empty() {
        yaml_store::ensure_workspace_dir(&root)?;
        let cols = yaml_store::list_collections(&root)?;
        let col = cols
            .into_iter()
            .find(|c| c.id == request.collection_id || c.file_name == request.collection_id)
            .ok_or_else(|| {
                ApiForgeError::Workspace(format!("collection not found: {}", request.collection_id))
            })?;
        if request.collection_name.trim().is_empty() {
            request.collection_name = col.name;
        }
        request.requests = col.requests;
    }

    if request.env_variables.is_empty() {
        if let Ok(envs) = yaml_store::load_environments(&root) {
            if let Some(profile) = envs
                .profiles
                .iter()
                .find(|p| p.id == envs.active_id)
                .or_else(|| envs.profiles.first())
            {
                request.env_variables = profile.variables.clone();
            }
        }
    }

    let persist = request.persist_extracted_vars;
    let handle = app.clone();
    let report = state
        .runner
        .run(request, move |progress| {
            let _ = handle.emit(RUNNER_PROGRESS_EVENT, progress);
        })
        .await?;

    if persist {
        if let Ok(mut envs) = yaml_store::load_environments(&root) {
            if let Some(profile) = envs
                .profiles
                .iter_mut()
                .find(|p| p.id == envs.active_id)
            {
                profile.variables = report.final_vars.clone();
                let _ = yaml_store::save_environments(&root, &envs);
            }
        }
    }

    Ok(report)
}

#[tauri::command]
pub fn cancel_collection_run(state: State<'_, AppState>, run_id: Option<String>) -> bool {
    state.runner.cancel(run_id.as_deref())
}
