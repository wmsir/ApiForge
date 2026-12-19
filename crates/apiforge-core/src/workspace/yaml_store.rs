use std::path::{Path, PathBuf};

use crate::error::ApiForgeError;
use crate::license::write_atomic;
use crate::models::{CollectionFile, EnvironmentsFile};
pub use crate::workspace::defaults::{default_collection, default_environments};

const COLLECTIONS_DIR: &str = "collections";
const ENVIRONMENTS_FILE: &str = "environments.yaml";

fn has_any_collection_file(dir: &Path) -> Result<bool, ApiForgeError> {
    if !dir.exists() {
        return Ok(false);
    }
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if !path.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml") {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn ensure_workspace_dir(root: &Path) -> Result<(), ApiForgeError> {
    let collections_dir = root.join(COLLECTIONS_DIR);
    std::fs::create_dir_all(&collections_dir)?;
    let env_path = root.join(ENVIRONMENTS_FILE);
    if !env_path.exists() {
        save_environments(root, &default_environments())?;
    }
    if !has_any_collection_file(&collections_dir)? {
        save_collection(root, &default_collection())?;
    }
    Ok(())
}

pub fn sanitize_file_stem(input: &str) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else if c.is_whitespace() {
                '-'
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '-' || c == '_' || c == '.');
    if trimmed.is_empty() {
        format!("collection-{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn resolve_collection_path(root: &Path, file_name: &str) -> Result<PathBuf, ApiForgeError> {
    if file_name.is_empty()
        || file_name.contains("..")
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains(':')
        || file_name.contains('\0')
    {
        return Err(ApiForgeError::Workspace(format!(
            "invalid collection filename: {file_name}"
        )));
    }
    let normalized = if file_name.ends_with(".yaml") || file_name.ends_with(".yml") {
        file_name.to_string()
    } else {
        format!("{file_name}.yaml")
    };
    Ok(root.join(COLLECTIONS_DIR).join(normalized))
}

pub fn list_collections(root: &Path) -> Result<Vec<CollectionFile>, ApiForgeError> {
    let dir = root.join(COLLECTIONS_DIR);
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        if !ext.eq_ignore_ascii_case("yaml") && !ext.eq_ignore_ascii_case("yml") {
            continue;
        }
        let raw = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) => {
                log::warn!("skipping unreadable collection file {}: {err}", path.display());
                continue;
            }
        };
        let mut col: CollectionFile = match serde_yaml::from_str(&raw) {
            Ok(parsed) => parsed,
            Err(err) => {
                log::warn!("skipping invalid collection YAML {}: {err}", path.display());
                continue;
            }
        };
        col.file_name = entry.file_name().to_string_lossy().to_string();
        items.push(col);
    }
    items.sort_by_cached_key(|a| a.name.to_lowercase());
    Ok(items)
}

pub fn save_collection(
    root: &Path,
    collection: &CollectionFile,
) -> Result<CollectionFile, ApiForgeError> {
    let mut saved = collection.clone();
    if saved.id.trim().is_empty() {
        saved.id = uuid::Uuid::new_v4().to_string();
    }
    let file_name = if saved.file_name.trim().is_empty() {
        format!("{}.yaml", sanitize_file_stem(&saved.name))
    } else {
        saved.file_name.clone()
    };
    let target = resolve_collection_path(root, &file_name)?;
    let final_name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or(file_name);
    saved.file_name = final_name.clone();
    let yaml = serde_yaml::to_string(&saved)?;
    write_atomic(&root.join(COLLECTIONS_DIR), &final_name, yaml.as_bytes())?;
    Ok(saved)
}

pub fn soft_trash_collection_file_at(
    root: &Path,
    target: &Path,
    ts_ms: u64,
) -> Result<PathBuf, ApiForgeError> {
    let trash_dir = root.join(".trash");
    std::fs::create_dir_all(&trash_dir)?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("collection.yaml");
    let mut dest = trash_dir.join(format!("{ts_ms}-{name}"));
    for suffix in 1u32.. {
        if !dest.exists() {
            break;
        }
        dest = trash_dir.join(format!("{ts_ms}-{suffix}-{name}"));
    }
    std::fs::rename(target, &dest)?;
    Ok(dest)
}

pub fn soft_trash_collection_file(root: &Path, target: &Path) -> Result<PathBuf, ApiForgeError> {
    soft_trash_collection_file_at(root, target, crate::net::redact::now_ms())
}

/// Moves a user collection YAML file to the OS Recycle Bin / Trash on desktop,
/// or safely moves it into `<root>/.trash/` on mobile and HarmonyOS targets.
pub fn trash_collection(root: &Path, file_name: &str) -> Result<(), ApiForgeError> {
    let target = resolve_collection_path(root, file_name)?;
    if !target.exists() {
        return Err(ApiForgeError::Workspace(format!(
            "collection file not found: {file_name}"
        )));
    }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        trash::delete(&target)
            .map_err(|e| ApiForgeError::Workspace(format!("trash delete failed: {e}")))
    }
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    {
        soft_trash_collection_file(root, &target)?;
        Ok(())
    }
}

pub fn load_environments(root: &Path) -> Result<EnvironmentsFile, ApiForgeError> {
    let path = root.join(ENVIRONMENTS_FILE);
    if !path.exists() {
        let defaults = default_environments();
        save_environments(root, &defaults)?;
        return Ok(defaults);
    }
    let raw = std::fs::read_to_string(path)?;
    Ok(serde_yaml::from_str(&raw)?)
}

pub fn save_environments(root: &Path, envs: &EnvironmentsFile) -> Result<EnvironmentsFile, ApiForgeError> {
    let yaml = serde_yaml::to_string(envs)?;
    write_atomic(root, ENVIRONMENTS_FILE, yaml.as_bytes())?;
    Ok(envs.clone())
}

#[cfg(test)]
#[path = "yaml_store_tests.rs"]
mod tests;
