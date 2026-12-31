use std::collections::{BTreeMap, HashSet};
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, CollectionFile, EnvVariable, EnvironmentProfile, EnvironmentsFile, HttpRequestSpec, KeyValueItem};

const COLLECTION_META_FILE: &str = "collection.yaml";
const REQUESTS_DIR: &str = "requests";
const ENVIRONMENTS_DIR: &str = "environments";
const ENV_META_FILE: &str = "_meta.yaml";
const REQUEST_EXT: &str = ".apiforge.yaml";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitTextSyncReport {
    pub workspace_dir: String,
    pub collection_file: String,
    pub request_files: Vec<String>,
    pub environment_files: Vec<String>,
    pub total_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitTextConflict {
    pub relative_path: String,
    pub line: usize,
    pub marker: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitTextImportResult {
    pub collection: CollectionFile,
    pub environments: EnvironmentsFile,
    pub files_read: usize,
    pub conflicts: Vec<GitTextConflict>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CollectionMetaYaml {
    id: String,
    name: String,
    #[serde(default)] description: String,
    #[serde(default)] auth: AuthConfig,
    #[serde(default)] headers: Vec<KeyValueItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestDocYaml {
    folder: String,
    order: usize,
    request: HttpRequestSpec,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct EnvMetaYaml {
    active_id: String,
    #[serde(default)] globals: Vec<EnvVariable>,
}

pub fn sanitize_slug(input: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(input.len().min(64));
    let mut prev_dash = false;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 64 { break; }
    }
    let trimmed = out.trim_matches(['-', '_', '.']);
    if trimmed.is_empty() { fallback.to_string() } else { trimmed.to_string() }
}

fn validate_segment(seg: &str) -> Result<(), ApiForgeError> {
    if seg.is_empty() || seg == "." || seg == ".." || seg.contains("..")
        || seg.contains('/') || seg.contains('\\') || seg.contains(':') || seg.contains('\0')
        || Path::new(seg).is_absolute()
    {
        return Err(ApiForgeError::Workspace(format!("unsafe workspace path segment: {seg}")));
    }
    let mut comps = Path::new(seg).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err(ApiForgeError::Workspace(format!("invalid path segment: {seg}"))),
    }
}

fn reject_symlink(path: &Path) -> Result<(), ApiForgeError> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(ApiForgeError::Workspace(format!(
            "symlinks are not permitted in git text workspace: {}", path.display()
        ))),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(ApiForgeError::Io(e)),
    }
}

fn safe_join(root: &Path, parts: &[&str]) -> Result<PathBuf, ApiForgeError> {
    reject_symlink(root)?;
    let mut current = root.to_path_buf();
    for part in parts {
        validate_segment(part)?;
        current.push(part);
        reject_symlink(&current)?;
    }
    Ok(current)
}

fn extract_folder_and_slug(req: &HttpRequestSpec) -> (String, String) {
    if let Some((folder_raw, leaf_raw)) = req.name.split_once('/') {
        return (sanitize_slug(folder_raw, "default"), sanitize_slug(leaf_raw, "request"));
    }
    let folder = if !req.status_tag.trim().is_empty() { sanitize_slug(&req.status_tag, "default") } else { "default".to_string() };
    (folder, sanitize_slug(&req.name, "request"))
}

fn detect_conflicts(rel_path: &str, content: &str, out: &mut Vec<GitTextConflict>) {
    for (idx, line) in content.lines().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("<<<<<<<") || trimmed.starts_with("=======") || trimmed.starts_with(">>>>>>>") {
            out.push(GitTextConflict {
                relative_path: rel_path.to_string(),
                line: idx + 1,
                marker: trimmed.chars().take(7).collect(),
            });
        }
    }
}

fn write_text_checked(path: &Path, content: &str) -> Result<(), ApiForgeError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
        reject_symlink(parent)?;
    }
    reject_symlink(path)?;
    std::fs::write(path, content.as_bytes())?;
    Ok(())
}

/// Exports a collection and environments JSON into a deterministic, Git-friendly YAML directory tree.
pub fn export_git_text_workspace(
    workspace_dir: &Path,
    collection_json: &str,
    envs_json: &str,
) -> Result<GitTextSyncReport, ApiForgeError> {
    if workspace_dir.as_os_str().is_empty() {
        return Err(ApiForgeError::Workspace("workspace directory cannot be empty".into()));
    }
    reject_symlink(workspace_dir)?;
    std::fs::create_dir_all(workspace_dir)?;
    reject_symlink(workspace_dir)?;

    let collection: CollectionFile = serde_json::from_str(collection_json)?;
    let envs: EnvironmentsFile = if envs_json.trim().is_empty() {
        EnvironmentsFile::default()
    } else {
        serde_json::from_str(envs_json)?
    };

    let mut meta_headers = collection.headers.clone();
    meta_headers.sort_by(|a, b| a.key.cmp(&b.key).then_with(|| a.value.cmp(&b.value)));
    let meta = CollectionMetaYaml {
        id: collection.id.clone(), name: collection.name.clone(),
        description: collection.description.clone(), auth: collection.auth.clone(), headers: meta_headers,
    };
    write_text_checked(&safe_join(workspace_dir, &[COLLECTION_META_FILE])?, &serde_yaml::to_string(&meta)?)?;

    let mut keyed_reqs: Vec<(String, String, usize, HttpRequestSpec)> = collection
        .requests.iter().enumerate()
        .map(|(idx, r)| { let (folder, slug) = extract_folder_and_slug(r); (folder, slug, idx, r.clone()) })
        .collect();
    keyed_reqs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.3.id.cmp(&b.3.id)));

    let mut used_paths = HashSet::new();
    let mut request_files = Vec::with_capacity(keyed_reqs.len());
    for (folder, base_slug, order, req) in keyed_reqs {
        let mut slug = base_slug.clone();
        let mut n = 2usize;
        while !used_paths.insert((folder.clone(), slug.clone())) { slug = format!("{base_slug}-{n}"); n += 1; }
        let file_name = format!("{slug}{REQUEST_EXT}");
        let abs = safe_join(workspace_dir, &[REQUESTS_DIR, &folder, &file_name])?;
        write_text_checked(&abs, &serde_yaml::to_string(&RequestDocYaml { folder: folder.clone(), order, request: req })?)?;
        request_files.push(format!("{REQUESTS_DIR}/{folder}/{file_name}"));
    }

    let mut sorted_profiles = envs.profiles.clone();
    sorted_profiles.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    let mut used_env_slugs = HashSet::new();
    let mut environment_files = Vec::new();
    for mut prof in sorted_profiles {
        prof.variables.sort_by(|a, b| a.key.cmp(&b.key));
        let base = sanitize_slug(&prof.name, "env");
        let mut slug = base.clone();
        let mut n = 2usize;
        while !used_env_slugs.insert(slug.clone()) { slug = format!("{base}-{n}"); n += 1; }
        let file_name = format!("{slug}.yaml");
        write_text_checked(&safe_join(workspace_dir, &[ENVIRONMENTS_DIR, &file_name])?, &serde_yaml::to_string(&prof)?)?;
        environment_files.push(format!("{ENVIRONMENTS_DIR}/{file_name}"));
    }

    if !envs.active_id.is_empty() || !envs.globals.is_empty() {
        let mut globals = envs.globals.clone();
        globals.sort_by(|a, b| a.key.cmp(&b.key));
        let env_meta = EnvMetaYaml { active_id: envs.active_id, globals };
        write_text_checked(&safe_join(workspace_dir, &[ENVIRONMENTS_DIR, ENV_META_FILE])?, &serde_yaml::to_string(&env_meta)?)?;
        environment_files.push(format!("{ENVIRONMENTS_DIR}/{ENV_META_FILE}"));
    }

    request_files.sort();
    environment_files.sort();
    let total_files = 1 + request_files.len() + environment_files.len();
    Ok(GitTextSyncReport {
        workspace_dir: workspace_dir.display().to_string(),
        collection_file: COLLECTION_META_FILE.into(),
        request_files, environment_files, total_files,
    })
}

fn collect_yaml_files(dir: &Path, rel_prefix: &str, out: &mut BTreeMap<String, PathBuf>) -> Result<(), ApiForgeError> {
    if !dir.exists() { return Ok(()); }
    reject_symlink(dir)?;
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        reject_symlink(&path)?;
        let name = entry.file_name().to_string_lossy().to_string();
        validate_segment(&name)?;
        let rel = if rel_prefix.is_empty() { name.clone() } else { format!("{rel_prefix}/{name}") };
        if path.is_dir() {
            collect_yaml_files(&path, &rel, out)?;
        } else if name.ends_with(".yaml") || name.ends_with(".yml") {
            out.insert(rel, path);
        }
    }
    Ok(())
}

/// Imports a Git-friendly plain-text YAML workspace back into `CollectionFile` + `EnvironmentsFile`
/// while detecting Git merge conflict markers (`<<<<<<<`).
pub fn import_git_text_workspace(workspace_dir: &Path) -> Result<GitTextImportResult, ApiForgeError> {
    if !workspace_dir.exists() {
        return Err(ApiForgeError::Workspace(format!("workspace directory not found: {}", workspace_dir.display())));
    }
    reject_symlink(workspace_dir)?;

    let (mut conflicts, mut warnings, mut files_read) = (Vec::new(), Vec::new(), 0usize);
    let col_path = safe_join(workspace_dir, &[COLLECTION_META_FILE])?;
    if !col_path.exists() {
        return Err(ApiForgeError::Workspace(format!("missing {COLLECTION_META_FILE} in workspace")));
    }
    let raw_col = std::fs::read_to_string(&col_path)?;
    files_read += 1;
    detect_conflicts(COLLECTION_META_FILE, &raw_col, &mut conflicts);
    let mut collection = match serde_yaml::from_str::<CollectionMetaYaml>(&raw_col) {
        Ok(m) => CollectionFile {
            id: m.id, name: m.name, file_name: COLLECTION_META_FILE.into(),
            description: m.description, auth: m.auth, headers: m.headers, requests: Vec::new(),
        },
        Err(e) => {
            warnings.push(format!("{COLLECTION_META_FILE}: {e}"));
            CollectionFile {
                id: "imported".into(), name: "Imported Collection".into(), file_name: COLLECTION_META_FILE.into(),
                description: String::new(), auth: AuthConfig::None, headers: Vec::new(), requests: Vec::new(),
            }
        }
    };

    let mut req_files = BTreeMap::new();
    collect_yaml_files(&safe_join(workspace_dir, &[REQUESTS_DIR])?, REQUESTS_DIR, &mut req_files)?;
    let mut indexed_reqs: Vec<(usize, String, HttpRequestSpec)> = Vec::new();
    for (rel, path) in req_files {
        let raw = std::fs::read_to_string(&path)?;
        files_read += 1;
        detect_conflicts(&rel, &raw, &mut conflicts);
        if let Ok(doc) = serde_yaml::from_str::<RequestDocYaml>(&raw) {
            indexed_reqs.push((doc.order, rel, doc.request));
        } else if let Ok(spec) = serde_yaml::from_str::<HttpRequestSpec>(&raw) {
            indexed_reqs.push((usize::MAX, rel, spec));
        } else {
            warnings.push(format!("failed to parse request file: {rel}"));
        }
    }
    indexed_reqs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    collection.requests = indexed_reqs.into_iter().map(|(_, _, r)| r).collect();

    let mut env_files = BTreeMap::new();
    collect_yaml_files(&safe_join(workspace_dir, &[ENVIRONMENTS_DIR])?, ENVIRONMENTS_DIR, &mut env_files)?;
    let mut environments = EnvironmentsFile::default();
    for (rel, path) in env_files {
        let raw = std::fs::read_to_string(&path)?;
        files_read += 1;
        detect_conflicts(&rel, &raw, &mut conflicts);
        if Path::new(&rel).file_name().and_then(|n| n.to_str()) == Some(ENV_META_FILE) {
            if let Ok(meta) = serde_yaml::from_str::<EnvMetaYaml>(&raw) {
                environments.active_id = meta.active_id;
                environments.globals = meta.globals;
            } else {
                warnings.push(format!("failed to parse environment meta: {rel}"));
            }
        } else if let Ok(prof) = serde_yaml::from_str::<EnvironmentProfile>(&raw) {
            environments.profiles.push(prof);
        } else {
            warnings.push(format!("failed to parse environment file: {rel}"));
        }
    }

    Ok(GitTextImportResult { collection, environments, files_read, conflicts, warnings })
}

#[cfg(test)]
#[path = "git_text_workspace_tests.rs"]
mod tests;
