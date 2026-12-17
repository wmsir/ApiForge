use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::error::ApiForgeError;
use crate::models::{CollectionFile, EnvVariable, EnvironmentsFile, HistoryEntry, HttpRequestSpec};
use crate::state::AppState;
use crate::workspace::{curl, import, yaml_store};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub workspace_path: String,
    pub collections: Vec<CollectionFile>,
    pub environments: EnvironmentsFile,
}

#[tauri::command]
pub fn init_workspace(
    state: State<'_, AppState>,
    custom_path: Option<String>,
) -> Result<WorkspaceSnapshot, ApiForgeError> {
    let root = if let Some(p) = custom_path.filter(|s| !s.trim().is_empty()) {
        let mut settings = state.settings.get();
        settings.workspace_path = p.clone();
        state.settings.save(settings)?;
        PathBuf::from(p)
    } else {
        state.workspace_root()
    };
    yaml_store::ensure_workspace_dir(&root)?;
    let collections = yaml_store::list_collections(&root)?;
    let environments = yaml_store::load_environments(&root)?;
    Ok(WorkspaceSnapshot {
        workspace_path: root.to_string_lossy().to_string(),
        collections,
        environments,
    })
}

#[tauri::command]
pub fn list_collections(state: State<'_, AppState>) -> Result<Vec<CollectionFile>, ApiForgeError> {
    let root = state.workspace_root();
    yaml_store::ensure_workspace_dir(&root)?;
    yaml_store::list_collections(&root)
}

#[tauri::command]
pub fn save_collection(
    state: State<'_, AppState>,
    collection: CollectionFile,
) -> Result<CollectionFile, ApiForgeError> {
    let root = state.workspace_root();
    yaml_store::ensure_workspace_dir(&root)?;
    yaml_store::save_collection(&root, &collection)
}

#[tauri::command]
pub fn trash_collection(
    state: State<'_, AppState>,
    file_name: String,
) -> Result<(), ApiForgeError> {
    let root = state.workspace_root();
    yaml_store::trash_collection(&root, &file_name)
}

#[tauri::command]
pub fn load_environments(state: State<'_, AppState>) -> Result<EnvironmentsFile, ApiForgeError> {
    let root = state.workspace_root();
    yaml_store::ensure_workspace_dir(&root)?;
    yaml_store::load_environments(&root)
}

#[tauri::command]
pub fn save_environments(
    state: State<'_, AppState>,
    environments: EnvironmentsFile,
) -> Result<EnvironmentsFile, ApiForgeError> {
    let root = state.workspace_root();
    yaml_store::ensure_workspace_dir(&root)?;
    yaml_store::save_environments(&root, &environments)
}

#[tauri::command]
pub fn parse_curl_command(command: String) -> Result<HttpRequestSpec, ApiForgeError> {
    curl::parse_curl(&command)
}

#[tauri::command]
pub fn export_curl_command(
    request: HttpRequestSpec,
    env_variables: Vec<EnvVariable>,
    mask_secrets: bool,
) -> String {
    curl::export_curl(&request, &env_variables, mask_secrets)
}

#[tauri::command]
pub fn import_spec_collection(
    state: State<'_, AppState>,
    raw_spec: String,
) -> Result<CollectionFile, ApiForgeError> {
    let col = import::import_api_spec(&raw_spec)?;
    let root = state.workspace_root();
    yaml_store::ensure_workspace_dir(&root)?;
    yaml_store::save_collection(&root, &col)
}

#[tauri::command]
pub fn list_history(state: State<'_, AppState>) -> Vec<HistoryEntry> {
    state.list_history()
}

#[tauri::command]
pub fn clear_history(state: State<'_, AppState>) {
    state.clear_history();
}
