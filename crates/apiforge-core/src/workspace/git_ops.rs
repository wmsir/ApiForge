use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
use crate::net::redact::redact_url_query;

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
const MAX_DIFF_BYTES: usize = 512 * 1024;
#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
const MAX_UNTRACKED_PREVIEW_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitFileChange {
    pub path: String,
    pub status: String,
    pub staged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSummary {
    pub is_repo: bool,
    pub branch: String,
    pub ahead: u32,
    pub behind: u32,
    pub changes: Vec<GitFileChange>,
    pub remotes: Vec<String>,
    pub recent_commits: Vec<String>,
}

fn validate_git_rel_path(raw: &str) -> Result<String, ApiForgeError> {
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

#[cfg(any(test, not(any(target_os = "android", target_os = "ios", target_env = "ohos"))))]
fn parse_branch_header(line: &str) -> (String, u32, u32) {
    let rest = line.strip_prefix("## ").unwrap_or(line).trim();
    if let Some(branch) = rest.strip_prefix("No commits yet on ").or_else(|| rest.strip_prefix("Initial commit on ")) {
        return (branch.trim().to_string(), 0, 0);
    }
    let (head_part, bracket) = match rest.find(" [") {
        Some(idx) => (&rest[..idx], Some(&rest[idx + 2..])),
        None => (rest, None),
    };
    let branch = head_part.split("...").next().unwrap_or(head_part).trim().to_string();
    let (mut ahead, mut behind) = (0u32, 0u32);
    if let Some(meta) = bracket {
        for token in meta.trim_end_matches(']').split(',') {
            let t = token.trim();
            if let Some(n) = t.strip_prefix("ahead ") { ahead = n.trim().parse().unwrap_or(0); }
            else if let Some(n) = t.strip_prefix("behind ") { behind = n.trim().parse().unwrap_or(0); }
        }
    }
    (branch, ahead, behind)
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios", target_env = "ohos"))))]
fn parse_porcelain_changes(output: &str) -> Vec<GitFileChange> {
    let mut changes = Vec::new();
    for line in output.lines() {
        if line.starts_with("## ") || line.len() < 4 { continue; }
        let bytes = line.as_bytes();
        let (x, y) = (bytes[0] as char, bytes[1] as char);
        let raw_path = line[3..].trim();
        let path = raw_path.rsplit_once(" -> ").map(|(_, dst)| dst).unwrap_or(raw_path).trim_matches('"').to_string();
        if path.is_empty() { continue; }
        let (status, staged) = if x == '?' && y == '?' {
            ("?".to_string(), false)
        } else {
            ((if y != ' ' { y } else { x }).to_string(), x != ' ')
        };
        changes.push(GitFileChange { path, status, staged });
    }
    changes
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

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn desktop_only() -> ApiForgeError {
    ApiForgeError::Workspace("Local Git synchronization requires a desktop environment".into())
}

/// Inspects Git repository status, branch tracking counters, changed files, remotes, and recent commits.
pub fn git_workspace_status(workspace: &Path) -> Result<GitStatusSummary, ApiForgeError> {
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    { let _ = workspace; return Err(desktop_only()); }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let (ok, inside, _) = run_git(workspace, &["rev-parse", "--is-inside-work-tree"])?;
        if !ok || inside.trim() != "true" {
            return Ok(GitStatusSummary { is_repo: false, branch: String::new(), ahead: 0, behind: 0, changes: Vec::new(), remotes: Vec::new(), recent_commits: Vec::new() });
        }
        let (st_ok, st_out, st_err) = run_git(workspace, &["status", "--porcelain=v1", "-b"])?;
        if !st_ok { return Err(ApiForgeError::Workspace(format!("git status failed: {}", st_err.trim()))); }
        let (branch, ahead, behind) = st_out.lines().find(|l| l.starts_with("## ")).map(parse_branch_header).unwrap_or_default();
        let changes = parse_porcelain_changes(&st_out);
        let mut remotes = Vec::new();
        if let Ok((true, rem_out, _)) = run_git(workspace, &["remote", "-v"]) {
            for line in rem_out.lines().filter(|l| l.ends_with("(fetch)")) {
                let mut parts = line.split_whitespace();
                if let (Some(name), Some(url)) = (parts.next(), parts.next()) {
                    remotes.push(format!("{name} ({})", redact_url_query(url)));
                }
            }
        }
        let recent_commits = match run_git(workspace, &["log", "-n", "8", "--pretty=format:%h %s"]) {
            Ok((true, log_out, _)) => log_out.lines().filter(|l| !l.trim().is_empty()).map(str::to_string).collect(),
            _ => Vec::new(),
        };
        Ok(GitStatusSummary { is_repo: true, branch, ahead, behind, changes, remotes, recent_commits })
    }
}

/// Returns a unified diff for the workspace or a specific validated relative file path.
pub fn git_workspace_diff(workspace: &Path, file_path: Option<&str>) -> Result<String, ApiForgeError> {
    let safe_path = match file_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => Some(validate_git_rel_path(p)?),
        None => None,
    };
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    { let _ = (workspace, safe_path); return Err(desktop_only()); }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let mut diff = if let Some(ref rel) = safe_path {
            let (ok, out, _) = run_git(workspace, &["diff", "HEAD", "--", rel])?;
            if ok && !out.is_empty() { out } else {
                let (_, wt, _) = run_git(workspace, &["diff", "--", rel])?;
                if !wt.is_empty() { wt } else {
                    let (_, cached, _) = run_git(workspace, &["diff", "--cached", "--", rel])?;
                    if !cached.is_empty() { cached } else {
                        let abs = workspace.join(rel);
                        if abs.is_file() {
                            let bytes = std::fs::read(&abs).unwrap_or_default();
                            let body = String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_UNTRACKED_PREVIEW_BYTES)]);
                            let lines: Vec<String> = body.lines().map(|l| format!("+{l}")).collect();
                            format!("--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{} @@\n{}\n", lines.len(), lines.join("\n"))
                        } else { String::new() }
                    }
                }
            }
        } else {
            let (ok, out, _) = run_git(workspace, &["diff", "HEAD"])?;
            if ok { out } else { run_git(workspace, &["diff"])?.1 }
        };
        if diff.len() > MAX_DIFF_BYTES {
            let mut cut = MAX_DIFF_BYTES;
            while cut > 0 && !diff.is_char_boundary(cut) { cut -= 1; }
            diff.truncate(cut);
            diff.push_str("\n... (diff truncated at 512 KiB)\n");
        }
        Ok(diff)
    }
}

/// Stages all workspace changes and creates a Git commit with the given message.
pub fn git_workspace_commit(workspace: &Path, message: &str) -> Result<String, ApiForgeError> {
    let msg = message.trim();
    if msg.is_empty() || msg.contains('\0') {
        return Err(ApiForgeError::InvalidInput("commit message is required".into()));
    }
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    { let _ = (workspace, msg); return Err(desktop_only()); }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let (add_ok, _, add_err) = run_git(workspace, &["add", "-A"])?;
        if !add_ok { return Err(ApiForgeError::Workspace(format!("git add failed: {}", add_err.trim()))); }
        let (ok, out, err) = run_git(workspace, &["commit", "-m", msg])?;
        if !ok {
            let detail = if !err.trim().is_empty() { err.trim() } else { out.trim() };
            return Err(ApiForgeError::Workspace(format!("git commit failed: {detail}")));
        }
        Ok(out.trim().to_string())
    }
}

/// Runs a workspace Git lifecycle action: `"init"`, `"pull"`, or `"push"`.
pub fn git_workspace_sync(workspace: &Path, action: &str) -> Result<String, ApiForgeError> {
    let act = action.trim().to_ascii_lowercase();
    let args: &[&str] = match act.as_str() {
        "init" => &["init"],
        "pull" => &["pull", "--ff-only"],
        "push" => &["push"],
        other => return Err(ApiForgeError::InvalidInput(format!("unsupported git sync action: {other}"))),
    };
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    { let _ = (workspace, args); return Err(desktop_only()); }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let (ok, out, err) = run_git(workspace, args)?;
        if !ok {
            let detail = if !err.trim().is_empty() { err.trim() } else { out.trim() };
            return Err(ApiForgeError::Workspace(format!("git {act} failed: {detail}")));
        }
        let msg = if !out.trim().is_empty() { out.trim() } else { err.trim() };
        Ok(if msg.is_empty() { format!("git {act} completed") } else { msg.to_string() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branch_headers_and_porcelain_v1_changes() {
        assert_eq!(parse_branch_header("## main...origin/main [ahead 2, behind 1]"), ("main".into(), 2, 1));
        assert_eq!(parse_branch_header("## No commits yet on develop"), ("develop".into(), 0, 0));
        assert_eq!(parse_branch_header("## feat/sync...origin/feat/sync [behind 4]"), ("feat/sync".into(), 0, 4));
        assert_eq!(parse_branch_header("## HEAD (no branch)"), ("HEAD (no branch)".into(), 0, 0));

        let sample = "## main...origin/main [ahead 1]\nM  collections/a.yaml\n M environments.yaml\nA  flows/smoke.yaml\nR  old.yaml -> new.yaml\n?? scratch.json\n";
        let changes = parse_porcelain_changes(sample);
        assert_eq!(changes.len(), 5);
        assert_eq!(changes[0], GitFileChange { path: "collections/a.yaml".into(), status: "M".into(), staged: true });
        assert_eq!(changes[1], GitFileChange { path: "environments.yaml".into(), status: "M".into(), staged: false });
        assert_eq!(changes[3], GitFileChange { path: "new.yaml".into(), status: "R".into(), staged: true });
        assert_eq!(changes[4], GitFileChange { path: "scratch.json".into(), status: "?".into(), staged: false });
    }

    #[test]
    fn rejects_path_traversal_and_flag_injection() {
        assert_eq!(validate_git_rel_path("collections/users.yaml").unwrap(), "collections/users.yaml");
        assert_eq!(validate_git_rel_path("flows\\smoke.yaml").unwrap(), "flows/smoke.yaml");
        for bad in ["", "   ", "../secret", "a/../../b", "/etc/passwd", "C:\\win.ini", "--exec=bad", "-u", "a\0b"] {
            assert!(validate_git_rel_path(bad).is_err(), "expected rejection for {bad:?}");
        }
        assert!(git_workspace_sync(Path::new("."), "reset").is_err());
    }
}
