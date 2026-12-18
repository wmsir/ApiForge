use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::error::ApiForgeError;
use crate::models::{
    CollectionFile, EnvVariable, EnvironmentsFile, ExportFormat, ExportSpecResult, HistoryEntry,
    HttpRequestSpec,
};
use crate::state::AppState;
use crate::workspace::{curl, export, import, yaml_store};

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

#[tauri::command]
pub fn export_collection_spec(
    state: State<'_, AppState>,
    collection_id: String,
    format: ExportFormat,
    mask_secrets: bool,
) -> Result<ExportSpecResult, ApiForgeError> {
    let root = state.workspace_root();
    yaml_store::ensure_workspace_dir(&root)?;
    let cols = yaml_store::list_collections(&root)?;
    let col = cols
        .into_iter()
        .find(|c| c.id == collection_id || c.file_name == collection_id)
        .ok_or_else(|| {
            ApiForgeError::Workspace(format!("collection not found: {collection_id}"))
        })?;
    let env_vars = yaml_store::load_environments(&root)
        .map(|envs| {
            envs.profiles
                .into_iter()
                .flat_map(|p| p.variables)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    export::export_collection(&col, &env_vars, format, mask_secrets)
}

#[tauri::command]
pub fn save_exported_spec(file_path: String, content: String) -> Result<String, ApiForgeError> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("file path is empty".into()));
    }
    let path = PathBuf::from(trimmed);
    crate::license::write_atomic_path(&path, content.as_bytes())?;
    Ok(path.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_exported_spec_writes_atomically_without_tmp_leftovers() {
        let dir = tempfile::tempdir().expect("tmp");
        let target = dir.path().join("nested").join("collection.openapi.yaml");
        let out = save_exported_spec(
            target.to_string_lossy().to_string(),
            "openapi: 3.0.3\n".to_string(),
        )
        .expect("first write");
        assert_eq!(PathBuf::from(out), target);
        assert_eq!(
            std::fs::read_to_string(&target).expect("read"),
            "openapi: 3.0.3\n"
        );

        save_exported_spec(
            target.to_string_lossy().to_string(),
            "openapi: 3.0.3\ninfo:\n  title: Updated\n".to_string(),
        )
        .expect("overwrite");
        assert!(std::fs::read_to_string(&target)
            .expect("read2")
            .contains("Updated"));

        let entries: Vec<_> = std::fs::read_dir(target.parent().expect("parent"))
            .expect("readdir")
            .filter_map(|e| e.ok())
            .collect();
        assert_eq!(entries.len(), 1, "no leftover .tmp files expected");
    }
}
