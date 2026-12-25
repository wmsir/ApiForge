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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub os: &'static str,
    pub arch: &'static str,
    pub version: &'static str,
    pub channel: &'static str,
    pub telemetry_opt_out: bool,
}

fn is_telemetry_env_opted_out() -> bool {
    for key in ["APIFORGE_TELEMETRY_OPT_OUT", "FWPT_TELEMETRY_OPT_OUT"] {
        if let Ok(val) = std::env::var(key) {
            let v = val.trim().to_ascii_lowercase();
            if matches!(v.as_str(), "1" | "true" | "yes" | "on") {
                return true;
            }
        }
    }
    false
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
pub fn get_runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        version: env!("CARGO_PKG_VERSION"),
        channel: "direct",
        telemetry_opt_out: is_telemetry_env_opted_out(),
    }
}

/// Returns the installer-chosen BCP-47 locale (Windows HKCU\Software\FWPT\ApiForge\InstallLocale),
/// POSIX locale environment variables, or OS locale via `sys-locale` (essential for macOS Finder launches).
#[tauri::command]
pub fn get_initial_locale() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\FWPT\ApiForge") {
            if let Ok(val) = key.get_value::<String, _>("InstallLocale") {
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() && trimmed != "C" && trimmed != "POSIX" {
                return Some(trimmed.split('.').next().unwrap_or(trimmed).replace('_', "-"));
            }
        }
    }
    sys_locale::get_locale()
        .map(|s| s.trim().replace('_', "-"))
        .filter(|s| !s.is_empty() && s != "C" && s != "POSIX")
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
    state.proxy.set_client_certs(saved.client_certs.clone());
    Ok(saved)
}
