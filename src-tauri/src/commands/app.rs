use serde::Serialize;
use tauri::State;

use crate::error::ApiForgeError;
use crate::license::LicenseStatus;
use crate::settings::AppSettings;
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub identifier: String,
    pub workspace_path: String,
}

#[tauri::command]
pub fn get_app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        name: "ApiForge".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        identifier: "cn.fwpt.apiforge".to_string(),
        workspace_path: state.workspace_root().to_string_lossy().to_string(),
    }
}

#[tauri::command]
pub fn get_license_status(state: State<'_, AppState>) -> LicenseStatus {
    state.license.status()
}

#[tauri::command]
pub fn activate_license(
    state: State<'_, AppState>,
    key_text: String,
) -> Result<LicenseStatus, ApiForgeError> {
    state.license.activate(&key_text)
}

#[tauri::command]
pub fn deactivate_license(state: State<'_, AppState>) -> Result<LicenseStatus, ApiForgeError> {
    state.license.deactivate()
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.get()
}

#[tauri::command]
pub fn save_settings(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, ApiForgeError> {
    let saved = state.settings.save(settings)?;
    state.proxy.set_exclude_hosts(saved.proxy_exclude_hosts.clone());
    Ok(saved)
}
