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

async fn run_blocking<T, F>(f: F) -> Result<T, ApiForgeError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, ApiForgeError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|err| ApiForgeError::Workspace(format!("blocking task failed: {err}")))?
}

#[tauri::command]
pub async fn init_workspace(
    state: State<'_, AppState>,
    custom_path: Option<String>,
) -> Result<WorkspaceSnapshot, ApiForgeError> {
    let settings_store = state.settings.clone();
    let default_root = state.workspace_root();
    run_blocking(move || {
        let root = if let Some(p) = custom_path.filter(|s| !s.trim().is_empty()) {
            let mut settings = settings_store.get();
            settings.workspace_path = p.clone();
            settings_store.save(settings)?;
            PathBuf::from(p)
        } else {
            default_root
        };
        yaml_store::ensure_workspace_dir(&root)?;
        let collections = yaml_store::list_collections(&root)?;
        let environments = yaml_store::load_environments(&root)?;
        Ok(WorkspaceSnapshot {
            workspace_path: root.to_string_lossy().to_string(),
            collections,
            environments,
        })
    })
    .await
}

#[tauri::command]
pub async fn list_collections(
    state: State<'_, AppState>,
) -> Result<Vec<CollectionFile>, ApiForgeError> {
    let root = state.workspace_root();
    run_blocking(move || {
        yaml_store::ensure_workspace_dir(&root)?;
        yaml_store::list_collections(&root)
    })
    .await
}

#[tauri::command]
pub async fn save_collection(
    state: State<'_, AppState>,
    collection: CollectionFile,
) -> Result<CollectionFile, ApiForgeError> {
    let root = state.workspace_root();
    run_blocking(move || {
        yaml_store::ensure_workspace_dir(&root)?;
        yaml_store::save_collection(&root, &collection)
    })
    .await
}

#[tauri::command]
pub async fn trash_collection(
    state: State<'_, AppState>,
    file_name: String,
) -> Result<(), ApiForgeError> {
    let root = state.workspace_root();
    run_blocking(move || yaml_store::trash_collection(&root, &file_name)).await
}

#[tauri::command]
pub async fn load_environments(
    state: State<'_, AppState>,
) -> Result<EnvironmentsFile, ApiForgeError> {
    let root = state.workspace_root();
    run_blocking(move || {
        yaml_store::ensure_workspace_dir(&root)?;
        yaml_store::load_environments(&root)
    })
    .await
}

#[tauri::command]
pub async fn save_environments(
    state: State<'_, AppState>,
    environments: EnvironmentsFile,
) -> Result<EnvironmentsFile, ApiForgeError> {
    let root = state.workspace_root();
    run_blocking(move || {
        yaml_store::ensure_workspace_dir(&root)?;
        yaml_store::save_environments(&root, &environments)
    })
    .await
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
pub async fn import_spec_collection(
    state: State<'_, AppState>,
    raw_spec: String,
) -> Result<CollectionFile, ApiForgeError> {
    let root = state.workspace_root();
    run_blocking(move || {
        let col = import::import_api_spec(&raw_spec)?;
        yaml_store::ensure_workspace_dir(&root)?;
        yaml_store::save_collection(&root, &col)
    })
    .await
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
pub async fn export_collection_spec(
    state: State<'_, AppState>,
    collection_id: String,
    format: ExportFormat,
    mask_secrets: bool,
) -> Result<ExportSpecResult, ApiForgeError> {
    let root = state.workspace_root();
    run_blocking(move || {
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
    })
    .await
}

#[tauri::command]
pub async fn save_exported_spec(
    file_path: String,
    content: String,
) -> Result<String, ApiForgeError> {
    let trimmed = file_path.trim().to_string();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("file path is empty".into()));
    }
    run_blocking(move || {
        let path = PathBuf::from(trimmed);
        crate::license::write_atomic_path(&path, content.as_bytes())?;
        Ok(path.to_string_lossy().to_string())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn save_exported_spec_writes_atomically_without_tmp_leftovers() {
        let dir = tempfile::tempdir().expect("tmp");
        let target = dir.path().join("nested").join("collection.openapi.yaml");
        let out = save_exported_spec(
            target.to_string_lossy().to_string(),
            "openapi: 3.0.3\n".to_string(),
        )
        .await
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
        .await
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
