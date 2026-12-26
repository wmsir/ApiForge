use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::error::ApiForgeError;
use crate::license::write_atomic;
use crate::workspace::yaml_store::soft_trash_collection_file;

const MAX_ID_LEN: usize = 80;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AssetFormat {
    Yaml,
    Json,
}

fn resolve_kind(kind: &str) -> Result<(&'static str, AssetFormat), ApiForgeError> {
    match kind.trim() {
        "schemas" => Ok(("schemas", AssetFormat::Yaml)),
        "grpc" => Ok(("grpc", AssetFormat::Yaml)),
        "sockets" => Ok(("sockets", AssetFormat::Yaml)),
        "flows" => Ok(("flows", AssetFormat::Yaml)),
        "monitors" => Ok(("monitors", AssetFormat::Yaml)),
        "plugins" => Ok(("plugins", AssetFormat::Json)),
        "comments" => Ok(("comments", AssetFormat::Yaml)),
        "proxy_sessions" => Ok(("proxy_sessions", AssetFormat::Json)),
        "team_tokens" => Ok(("team_tokens", AssetFormat::Json)),
        "collection_history" => Ok(("collection_history", AssetFormat::Json)),
        "schema_models" => Ok(("schema_models", AssetFormat::Yaml)),
        "mock_expectations" => Ok(("mock_expectations", AssetFormat::Json)),
        "endpoint_revisions" => Ok(("endpoint_revisions", AssetFormat::Json)),
        "team_users" => Ok(("team_users", AssetFormat::Json)),
        "team_audit" => Ok(("team_audit", AssetFormat::Json)),
        "team_proposals" => Ok(("team_proposals", AssetFormat::Json)),
        "team_envs" => Ok(("team_envs", AssetFormat::Json)),
        other => Err(ApiForgeError::InvalidInput(format!(
            "unsupported workspace asset kind: {other}"
        ))),
    }
}

fn sanitize_asset_id(id: &str) -> Result<String, ApiForgeError> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('.')
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains('\0')
        || trimmed.chars().any(|c| c.is_control())
    {
        return Err(ApiForgeError::InvalidInput(format!(
            "invalid workspace asset id: {id}"
        )));
    }
    let cleaned: String = trimmed
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let safe = cleaned.trim_matches(|c| c == '-' || c == '_');
    if safe.is_empty() {
        return Err(ApiForgeError::InvalidInput(format!(
            "invalid workspace asset id: {id}"
        )));
    }
    Ok(safe.chars().take(MAX_ID_LEN).collect())
}

fn asset_file_name(safe_id: &str, fmt: AssetFormat) -> String {
    match fmt {
        AssetFormat::Yaml => format!("{safe_id}.yaml"),
        AssetFormat::Json => format!("{safe_id}.json"),
    }
}

fn asset_dir(workspace: &Path, kind_dir: &str) -> PathBuf {
    workspace.join(kind_dir)
}

fn matches_extension(path: &Path, fmt: AssetFormat) -> bool {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    match fmt {
        AssetFormat::Yaml => ext.eq_ignore_ascii_case("yaml") || ext.eq_ignore_ascii_case("yml"),
        AssetFormat::Json => ext.eq_ignore_ascii_case("json"),
    }
}

fn sort_key(val: &Value) -> (String, String) {
    let name = val
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let id = val
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    (name, id)
}

/// Lists all persisted workspace assets for an allowlisted `kind`.
pub fn list_assets(workspace: &Path, kind: &str) -> Result<Vec<Value>, ApiForgeError> {
    let (kind_dir, fmt) = resolve_kind(kind)?;
    let dir = asset_dir(workspace, kind_dir);
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    for entry in std::fs::read_dir(&dir)? {
        let entry = entry?;
        let path = entry.path();
        if !path.is_file() || !matches_extension(&path, fmt) {
            continue;
        }
        let fname = entry.file_name().to_string_lossy().to_string();
        if fname.starts_with('.') {
            continue;
        }
        let raw = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(err) => {
                log::warn!("skipping unreadable asset {}: {err}", path.display());
                continue;
            }
        };
        let parsed: Result<Value, String> = match fmt {
            AssetFormat::Yaml => serde_yaml::from_str(&raw).map_err(|e| e.to_string()),
            AssetFormat::Json => serde_json::from_str(&raw).map_err(|e| e.to_string()),
        };
        match parsed {
            Ok(val) => items.push(val),
            Err(err) => log::warn!("skipping invalid asset {}: {err}", path.display()),
        }
    }
    items.sort_by_cached_key(sort_key);
    Ok(items)
}

/// Atomically persists a workspace asset under `<workspace>/<kind>/<safe_id>.(yaml|json)`.
pub fn save_asset(
    workspace: &Path,
    kind: &str,
    id: &str,
    payload: &Value,
) -> Result<Value, ApiForgeError> {
    let (kind_dir, fmt) = resolve_kind(kind)?;
    let safe_id = sanitize_asset_id(id)?;
    let mut saved = payload.clone();
    if let Value::Object(ref mut map) = saved {
        let missing_id = map
            .get("id")
            .and_then(Value::as_str)
            .is_none_or(|s| s.trim().is_empty());
        if missing_id {
            map.insert("id".into(), Value::String(id.trim().to_string()));
        }
    }
    let bytes = match fmt {
        AssetFormat::Yaml => serde_yaml::to_string(&saved)?.into_bytes(),
        AssetFormat::Json => serde_json::to_vec_pretty(&saved)?,
    };
    let dir = asset_dir(workspace, kind_dir);
    let file_name = asset_file_name(&safe_id, fmt);
    write_atomic(&dir, &file_name, &bytes)?;
    Ok(saved)
}

/// Safely moves a persisted workspace asset into `<workspace>/.trash/`.
/// Returns `Ok(true)` if the file existed and was moved, or `Ok(false)` if absent.
pub fn delete_asset(workspace: &Path, kind: &str, id: &str) -> Result<bool, ApiForgeError> {
    let (kind_dir, fmt) = resolve_kind(kind)?;
    let safe_id = sanitize_asset_id(id)?;
    let dir = asset_dir(workspace, kind_dir);
    let primary = dir.join(asset_file_name(&safe_id, fmt));
    let target = if primary.is_file() {
        primary
    } else if fmt == AssetFormat::Yaml {
        let alt = dir.join(format!("{safe_id}.yml"));
        if alt.is_file() {
            alt
        } else {
            return Ok(false);
        }
    } else {
        return Ok(false);
    };
    soft_trash_collection_file(workspace, &target)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn round_trips_yaml_and_json_assets_and_soft_deletes() {
        let dir = tempfile::tempdir().expect("tmp");
        let root = dir.path();

        assert!(list_assets(root, "flows").expect("empty list").is_empty());

        let flow = json!({
            "id": "smoke-flow",
            "name": "Smoke Test Flow",
            "nodes": [{ "id": "n1", "type": "delay", "delayMs": 10 }]
        });
        let saved = save_asset(root, "flows", "smoke-flow", &flow).expect("save flow");
        assert_eq!(saved["id"], "smoke-flow");
        assert!(root.join("flows").join("smoke-flow.yaml").is_file());

        let flows = list_assets(root, "flows").expect("list flows");
        assert_eq!(flows.len(), 1);
        assert_eq!(flows[0]["name"], "Smoke Test Flow");

        let sess = json!({
            "name": "Checkout Capture",
            "entryCount": 1,
            "entries": [{ "method": "GET", "url": "https://example.test/ping" }]
        });
        let saved_sess = save_asset(root, "proxy_sessions", "sess-01", &sess).expect("save session");
        assert_eq!(saved_sess["id"], "sess-01");
        assert!(root.join("proxy_sessions").join("sess-01.json").is_file());

        let sessions = list_assets(root, "proxy_sessions").expect("list sessions");
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0]["entryCount"], 1);

        assert!(delete_asset(root, "flows", "smoke-flow").expect("delete existing"));
        assert!(!delete_asset(root, "flows", "smoke-flow").expect("delete absent"));
        assert!(list_assets(root, "flows").expect("after delete").is_empty());
        assert!(root.join(".trash").is_dir());
    }

    #[test]
    fn rejects_invalid_kind_and_path_traversal_ids() {
        let dir = tempfile::tempdir().expect("tmp");
        let root = dir.path();
        assert!(list_assets(root, "collections").is_err());
        assert!(save_asset(root, "../evil", "a", &json!({})).is_err());

        for bad_id in ["", "   ", "..", "../secret", "a/b", "a\\b", "bad\0id", ".hidden", "C:drive"] {
            assert!(save_asset(root, "grpc", bad_id, &json!({})).is_err(), "expected err for {bad_id:?}");
            assert!(delete_asset(root, "grpc", bad_id).is_err(), "expected err for {bad_id:?}");
        }
    }
}
