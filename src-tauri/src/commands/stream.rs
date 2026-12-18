use tauri::ipc::Channel;
use tauri::State;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, StreamFrame};
use crate::state::AppState;

#[tauri::command]
pub async fn ws_connect(
    state: State<'_, AppState>,
    url: String,
    headers: Vec<KeyValueItem>,
    on_frame: Channel<StreamFrame>,
) -> Result<String, ApiForgeError> {
    state
        .ws
        .connect(&url, &headers, move |frame| {
            let _ = on_frame.send(frame);
        })
        .await
}

#[tauri::command]
pub fn ws_send(
    state: State<'_, AppState>,
    session_id: String,
    payload: String,
) -> Result<(), ApiForgeError> {
    state.ws.send(&session_id, payload)
}

#[tauri::command]
pub fn ws_disconnect(state: State<'_, AppState>, session_id: String) {
    state.ws.disconnect(&session_id);
}

#[tauri::command]
pub async fn sse_connect(
    state: State<'_, AppState>,
    url: String,
    method: String,
    headers: Vec<KeyValueItem>,
    body: Option<String>,
    on_frame: Channel<StreamFrame>,
) -> Result<String, ApiForgeError> {
    let follow_redirects = state.settings.get().follow_redirects;
    state
        .sse
        .connect_with_redirects(&url, &method, &headers, body, follow_redirects, move |frame| {
            let _ = on_frame.send(frame);
        })
        .await
}

#[tauri::command]
pub fn sse_disconnect(state: State<'_, AppState>, session_id: String) {
    state.sse.disconnect(&session_id);
}
