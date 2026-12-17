use tauri::State;

use crate::error::ApiForgeError;
use crate::models::{EnvVariable, HistoryEntry, HttpRequestSpec, HttpResponseData};
use crate::net::http_client::execute_http_request;
use crate::net::redact::now_ms;
use crate::state::AppState;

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
