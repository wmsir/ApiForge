use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchInfo {
    pub current: String,
    pub local: Vec<String>,
    pub remote: Vec<String>,
    pub merging: bool,
    pub conflicts: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitMergeResult {
    pub ok: bool,
    pub summary: String,
    pub conflicts: Vec<String>,
}

fn validate_branch_name(raw: &str) -> Result<String, ApiForgeError> {
    let name = raw.trim();
    if name.is_empty()
        || name == "@"
        || name.starts_with(['-', '/', '.'])
        || name.ends_with(['/', '.'])
        || name.ends_with(".lock")
        || name.contains("..")
        || name.contains("@{")
        || name.contains("//")
        || name.contains("/.")
        || name.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\'))
        || name.split('/').any(|seg| seg.is_empty() || seg.ends_with(".lock"))
    {
        return Err(ApiForgeError::InvalidInput(format!("invalid git branch name: {raw}")));
    }
    Ok(name.to_string())
}

fn validate_rel_path(raw: &str) -> Result<String, ApiForgeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err(ApiForgeError::InvalidInput(format!("invalid git file path: {raw}")));
    }
    let normalized = trimmed.replace('\\', "/");
    if normalized.starts_with('/') || normalized.contains(':') {
        return Err(ApiForgeError::InvalidInput(format!("absolute git file path rejected: {raw}")));
    }
    let mut parts = Vec::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.is_empty() { return Err(ApiForgeError::InvalidInput(format!("invalid path segment: {raw}"))); }
                parts.push(s.into_owned());
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(ApiForgeError::InvalidInput(format!("path traversal rejected: {raw}")));
            }
        }
    }
    if parts.is_empty() || parts[0].starts_with('-') {
        return Err(ApiForgeError::InvalidInput(format!("invalid git file path: {raw}")));
    }
    Ok(parts.join("/"))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn run_git(workspace: &Path, args: &[&str]) -> Result<(bool, String, String), ApiForgeError> {
    use std::process::Command;

    if !workspace.is_dir() {
        return Err(ApiForgeError::Workspace(format!("workspace directory not found: {}", workspace.display())));
    }
    let mut cmd = Command::new("git");
    cmd.current_dir(workspace).args(["-c", "core.quotepath=false"]).args(args).env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| ApiForgeError::Workspace(format!("failed to invoke git CLI: {e}")))?;
    Ok((out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned()))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn list_conflicts(workspace: &Path) -> Vec<String> {
    match run_git(workspace, &["diff", "--name-only", "--diff-filter=U"]) {
        Ok((true, out, _)) => out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn pick_detail(primary: &str, fallback: &str, default_msg: String) -> String {
    let p = primary.trim();
    if !p.is_empty() { return p.to_string(); }
    let f = fallback.trim();
    if !f.is_empty() { return f.to_string(); }
    default_msg
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn run_git_checked(workspace: &Path, args: &[&str], label: &str, default_ok: String) -> Result<String, ApiForgeError> {
    let (ok, out, err) = run_git(workspace, args)?;
    if !ok {
        return Err(ApiForgeError::Workspace(format!("{label} failed: {}", pick_detail(&err, &out, "error".into()))));
    }
    Ok(pick_detail(&out, &err, default_ok))
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn desktop_only() -> ApiForgeError {
    ApiForgeError::Workspace("Local Git branch operations require a desktop environment".into())
}

/// Lists current, local, and remote branches along with active merge and conflict status.
pub fn git_workspace_branches(workspace: &Path) -> Result<GitBranchInfo, ApiForgeError> {
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    { let _ = workspace; return Err(desktop_only()); }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let (inside_ok, inside, _) = run_git(workspace, &["rev-parse", "--is-inside-work-tree"])?;
        if !inside_ok || inside.trim() != "true" {
            return Ok(GitBranchInfo { current: String::new(), local: Vec::new(), remote: Vec::new(), merging: false, conflicts: Vec::new() });
        }
        let current = match run_git(workspace, &["rev-parse", "--abbrev-ref", "HEAD"])? {
            (true, out, _) if !out.trim().is_empty() => out.trim().to_string(),
            _ => match run_git(workspace, &["symbolic-ref", "--short", "HEAD"]) {
                Ok((true, out, _)) => out.trim().to_string(),
                _ => String::new(),
            },
        };
        let local = match run_git(workspace, &["branch", "--format=%(refname:short)"])? {
            (true, out, _) => out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect(),
            _ => Vec::new(),
        };
        let remote = match run_git(workspace, &["branch", "-r", "--format=%(refname:short)"])? {
            (true, out, _) => out
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty() && !l.contains("->") && !l.ends_with("/HEAD") && *l != "HEAD")
                .map(str::to_string)
                .collect(),
            _ => Vec::new(),
        };
        let merging = run_git(workspace, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).map(|(ok, _, _)| ok).unwrap_or(false);
        let conflicts = list_conflicts(workspace);
        Ok(GitBranchInfo { current, local, remote, merging, conflicts })
    }
}

/// Checks out an existing branch or creates and switches to a new branch.
pub fn git_workspace_checkout(workspace: &Path, branch: &str, create: bool) -> Result<String, ApiForgeError> {
    let safe_branch = validate_branch_name(branch)?;
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    { let _ = (workspace, safe_branch, create); return Err(desktop_only()); }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let args: &[&str] = if create { &["checkout", "-b", &safe_branch] } else { &["checkout", &safe_branch] };
        run_git_checked(workspace, args, "git checkout", format!("Switched to branch {safe_branch}"))
    }
}

/// Merges a branch into the current HEAD, returning conflict details cleanly when merge conflicts arise.
pub fn git_workspace_merge(workspace: &Path, branch: &str) -> Result<GitMergeResult, ApiForgeError> {
    let safe_branch = validate_branch_name(branch)?;
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    { let _ = (workspace, safe_branch); return Err(desktop_only()); }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let (ok, out, err) = run_git(workspace, &["merge", "--no-edit", &safe_branch])?;
        let conflicts = list_conflicts(workspace);
        if ok {
            return Ok(GitMergeResult { ok: true, summary: pick_detail(&out, &err, format!("Merged {safe_branch}")), conflicts });
        }
        if !conflicts.is_empty() {
            let summary = pick_detail(&out, &err, format!("Merge conflicts in {} file(s)", conflicts.len()));
            return Ok(GitMergeResult { ok: false, summary, conflicts });
        }
        Err(ApiForgeError::Workspace(format!("git merge failed: {}", pick_detail(&err, &out, "merge error".into()))))
    }
}

/// Resolves merge conflicts or stages/unstages a file (`abort`, `ours`, `theirs`, `stage`, `unstage`).
pub fn git_workspace_resolve(workspace: &Path, action: &str, file_path: Option<&str>) -> Result<String, ApiForgeError> {
    let act = action.trim().to_ascii_lowercase();
    let safe_path = match act.as_str() {
        "abort" => None,
        "ours" | "theirs" | "stage" | "unstage" => {
            let raw = file_path
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| ApiForgeError::InvalidInput(format!("filePath is required for git {act}")))?;
            Some(validate_rel_path(raw)?)
        }
        other => return Err(ApiForgeError::InvalidInput(format!("unsupported git resolve action: {other}"))),
    };
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    { let _ = (workspace, act, safe_path); return Err(desktop_only()); }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        if act == "abort" {
            return run_git_checked(workspace, &["merge", "--abort"], "git merge --abort", "Merge aborted".into());
        }
        let Some(rel) = safe_path else {
            return Err(ApiForgeError::InvalidInput("filePath is required".into()));
        };
        match act.as_str() {
            "ours" | "theirs" => {
                let side = if act == "ours" { "--ours" } else { "--theirs" };
                run_git_checked(workspace, &["checkout", side, "--", &rel], "git checkout", String::new())?;
                run_git_checked(workspace, &["add", "--", &rel], "git add", String::new())?;
                Ok(format!("Resolved {rel} using {act}"))
            }
            "stage" => {
                run_git_checked(workspace, &["add", "--", &rel], "git add", String::new())?;
                Ok(format!("Staged {rel}"))
            }
            "unstage" => {
                run_git_checked(workspace, &["reset", "HEAD", "--", &rel], "git reset", String::new())?;
                Ok(format!("Unstaged {rel}"))
            }
            _ => Err(ApiForgeError::InvalidInput(format!("unsupported git resolve action: {act}"))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_git_branch_names_strictly() {
        for ok in ["main", "develop", "feat/oauth-2", "release/v1.2.3", "origin/main", "fix_issue_42"] {
            assert_eq!(validate_branch_name(ok).expect("valid branch"), ok);
        }
        for bad in [
            "", "   ", "-flag", "--exec", "a..b", "head@{1}", "has space", "tab\there", "nl\nbranch",
            "tilde~1", "caret^2", "colon:ref", "q?mark", "star*", "bra[ket", "back\\slash",
            "trailing/", "branch.lock", "dir/sub.lock", "/leading", ".hidden", "a/.hidden", "a//b", "@",
        ] {
            assert!(validate_branch_name(bad).is_err(), "expected rejection for branch {bad:?}");
        }
    }

    #[test]
    fn validates_relative_paths_and_resolve_actions() {
        assert_eq!(validate_rel_path("collections/auth.yaml").expect("rel"), "collections/auth.yaml");
        assert_eq!(validate_rel_path("flows\\smoke.yaml").expect("win rel"), "flows/smoke.yaml");
        for bad in ["", "  ", "../secret", "a/../../b", "/etc/passwd", "C:\\Windows\\win.ini", "-f", "--opt", "a\0b", "x\ny"] {
            assert!(validate_rel_path(bad).is_err(), "expected rejection for path {bad:?}");
        }
        assert!(git_workspace_resolve(Path::new("."), "drop", None).is_err());
        assert!(git_workspace_resolve(Path::new("."), "ours", None).is_err());
        assert!(git_workspace_resolve(Path::new("."), "stage", Some("../escape")).is_err());
    }
}
