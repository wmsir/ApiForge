use tauri::State;

use crate::error::ApiForgeError;
use crate::models::StoredCookie;
use crate::state::AppState;

#[tauri::command]
pub fn list_cookies(state: State<'_, AppState>) -> Vec<StoredCookie> {
    state.cookie_jar.list()
}

#[tauri::command]
pub fn upsert_cookie(
    state: State<'_, AppState>,
    cookie: StoredCookie,
) -> Result<Vec<StoredCookie>, ApiForgeError> {
    state.cookie_jar.upsert(cookie)?;
    Ok(state.cookie_jar.list())
}

#[tauri::command]
pub fn delete_cookie(state: State<'_, AppState>, id: String) -> Vec<StoredCookie> {
    let _ = state.cookie_jar.delete(&id);
    state.cookie_jar.list()
}

#[tauri::command]
pub fn clear_cookies(state: State<'_, AppState>) -> Vec<StoredCookie> {
    state.cookie_jar.clear();
    Vec::new()
}
