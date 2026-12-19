use tauri::{AppHandle, Emitter, State};

use crate::error::ApiForgeError;
use crate::models::{
    CollectionRunReport, CollectionRunRequest, EnvVariable, HistoryEntry, HttpRequestSpec,
    HttpResponseData,
};
use crate::net::http_client::{execute_http_request_with_cookies, MAX_RESPONSE_BODY_BYTES};
use crate::net::redact::{now_ms, redact_request_for_history, redact_url_query};
use crate::settings::AppSettings;
use crate::state::AppState;
use crate::workspace::env::redact_secrets_in_text;
use crate::workspace::yaml_store;

pub const RUNNER_PROGRESS_EVENT: &str = "apiforge://runner-progress";

pub fn apply_runtime_http_settings(spec: &mut HttpRequestSpec, settings: &AppSettings) {
    if spec.timeout_ms == 0 {
        spec.timeout_ms = settings.default_timeout_ms;
    }
}

pub async fn execute_and_record_history(
    state: &AppState,
    request: HttpRequestSpec,
    env_variables: Vec<EnvVariable>,
) -> Result<HttpResponseData, ApiForgeError> {
    let settings = state.settings.get();
    let mut effective_request = request.clone();
    apply_runtime_http_settings(&mut effective_request, &settings);

    let response = execute_http_request_with_cookies(
        &effective_request,
        &env_variables,
        Some(&state.cookie_jar),
        MAX_RESPONSE_BODY_BYTES,
    )
    .await?;
    let safe_url = redact_url_query(&redact_secrets_in_text(&response.final_url, &env_variables));
    let safe_request = redact_request_for_history(&effective_request, &env_variables);

    state.push_history(HistoryEntry {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        method: effective_request.method,
        url: safe_url,
        status: response.status,
        duration_ms: response.duration_ms,
        size_bytes: response.size_bytes,
        request: safe_request,
    });
    Ok(response)
}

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

    let settings = state.settings.get();
    for spec in &mut request.requests {
        apply_runtime_http_settings(spec, &settings);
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

#[cfg(test)]
#[path = "http_tests.rs"]
mod tests;
