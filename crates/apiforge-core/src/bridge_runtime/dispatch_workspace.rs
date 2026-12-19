use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::models::{CollectionFile, EnvVariable, EnvironmentsFile, ExportFormat, HttpRequestSpec};
use crate::state::AppState;
use crate::workspace::{curl, export, import, yaml_store};

use super::dispatch::{parse_args, to_val};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InitWorkspaceArgs {
    #[serde(default)]
    custom_path: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveCollectionArgs {
    collection: CollectionFile,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashCollectionArgs {
    file_name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveEnvironmentsArgs {
    environments: EnvironmentsFile,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseCurlArgs {
    command: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportCurlArgs {
    request: HttpRequestSpec,
    #[serde(default)]
    env_variables: Vec<EnvVariable>,
    #[serde(default)]
    mask_secrets: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportSpecArgs {
    raw_spec: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportCollectionSpecArgs {
    collection_id: String,
    format: ExportFormat,
    #[serde(default)]
    mask_secrets: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveExportedSpecArgs {
    file_path: String,
    content: String,
}

pub(crate) fn dispatch_workspace_command(
    state: &AppState,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "init_workspace" => Some((|| {
            let a: InitWorkspaceArgs = parse_args(args.clone())?;
            let root = if let Some(p) = a.custom_path.filter(|s| !s.trim().is_empty()) {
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
            Ok(json!({
                "workspacePath": root.to_string_lossy().to_string(),
                "collections": collections,
                "environments": environments,
            }))
        })()),
        "list_collections" => Some((|| {
            let root = state.workspace_root();
            yaml_store::ensure_workspace_dir(&root)?;
            to_val(yaml_store::list_collections(&root)?)
        })()),
        "save_collection" => Some((|| {
            let a: SaveCollectionArgs = parse_args(args.clone())?;
            let root = state.workspace_root();
            yaml_store::ensure_workspace_dir(&root)?;
            to_val(yaml_store::save_collection(&root, &a.collection)?)
        })()),
        "trash_collection" => Some((|| {
            let a: TrashCollectionArgs = parse_args(args.clone())?;
            let root = state.workspace_root();
            yaml_store::trash_collection(&root, &a.file_name)?;
            Ok(Value::Null)
        })()),
        "load_environments" => Some((|| {
            let root = state.workspace_root();
            yaml_store::ensure_workspace_dir(&root)?;
            to_val(yaml_store::load_environments(&root)?)
        })()),
        "save_environments" => Some((|| {
            let a: SaveEnvironmentsArgs = parse_args(args.clone())?;
            let root = state.workspace_root();
            yaml_store::ensure_workspace_dir(&root)?;
            to_val(yaml_store::save_environments(&root, &a.environments)?)
        })()),
        "parse_curl_command" => Some((|| {
            let a: ParseCurlArgs = parse_args(args.clone())?;
            to_val(curl::parse_curl(&a.command)?)
        })()),
        "export_curl_command" => Some((|| {
            let a: ExportCurlArgs = parse_args(args.clone())?;
            to_val(curl::export_curl(&a.request, &a.env_variables, a.mask_secrets))
        })()),
        "import_spec_collection" => Some((|| {
            let a: ImportSpecArgs = parse_args(args.clone())?;
            let col = import::import_api_spec(&a.raw_spec)?;
            let root = state.workspace_root();
            yaml_store::ensure_workspace_dir(&root)?;
            to_val(yaml_store::save_collection(&root, &col)?)
        })()),
        "export_collection_spec" => Some((|| {
            let a: ExportCollectionSpecArgs = parse_args(args.clone())?;
            let root = state.workspace_root();
            yaml_store::ensure_workspace_dir(&root)?;
            let cols = yaml_store::list_collections(&root)?;
            let col = cols
                .into_iter()
                .find(|c| c.id == a.collection_id || c.file_name == a.collection_id)
                .ok_or_else(|| {
                    ApiForgeError::Workspace(format!("collection not found: {}", a.collection_id))
                })?;
            let env_vars = yaml_store::load_environments(&root)
                .map(|envs| {
                    envs.profiles
                        .into_iter()
                        .flat_map(|p| p.variables)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            to_val(export::export_collection(
                &col,
                &env_vars,
                a.format,
                a.mask_secrets,
            )?)
        })()),
        "save_exported_spec" => Some((|| {
            let a: SaveExportedSpecArgs = parse_args(args.clone())?;
            let trimmed = a.file_path.trim();
            if trimmed.is_empty() {
                return Err(ApiForgeError::InvalidInput("file path is empty".into()));
            }
            let path = PathBuf::from(trimmed);
            crate::license::write_atomic_path(&path, a.content.as_bytes())?;
            to_val(path.to_string_lossy().to_string())
        })()),
        "list_history" => Some(to_val(state.list_history())),
        "clear_history" => {
            state.clear_history();
            Some(Ok(Value::Null))
        }
        _ => None,
    }
}
