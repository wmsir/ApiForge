use std::path::{Component, Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiForgeError;

fn default_timeout_ms() -> u64 { 10_000 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalProgramRequest {
    pub runtime: String,
    pub script_path: String,
    #[serde(default)] pub args: Vec<String>,
    #[serde(default)] pub stdin_json: String,
    #[serde(default = "default_timeout_ms")] pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalProgramResponse {
    pub ok: bool,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    #[serde(default)] pub parsed_json: Option<Value>,
    pub duration_ms: u64,
    #[serde(default)] pub error: Option<String>,
}

fn resolve_confined_script(workspace_root: &Path, raw: &str) -> Result<PathBuf, ApiForgeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err(ApiForgeError::InvalidInput("scriptPath must be a non-empty relative path inside scripts/".into()));
    }
    if trimmed.contains('\\') || trimmed.contains(':') || trimmed.starts_with('/') {
        return Err(ApiForgeError::InvalidInput("scriptPath must be a relative POSIX path inside scripts/".into()));
    }
    let no_dot = trimmed.strip_prefix("./").unwrap_or(trimmed);
    let rel = no_dot.strip_prefix("scripts/").unwrap_or(no_dot);
    if rel.is_empty() { return Err(ApiForgeError::InvalidInput("scriptPath is missing a script filename".into())); }
    let rel_path = Path::new(rel);
    if rel_path.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(ApiForgeError::InvalidInput("scriptPath must not contain '..' or root prefixes".into()));
    }
    let scripts_dir = workspace_root.join("scripts");
    if !scripts_dir.is_dir() { return Err(ApiForgeError::InvalidInput("workspace scripts/ directory does not exist".into())); }
    if std::fs::symlink_metadata(&scripts_dir)?.file_type().is_symlink() {
        return Err(ApiForgeError::InvalidInput("workspace scripts/ directory must not be a symlink".into()));
    }
    let mut probe = scripts_dir.clone();
    for comp in rel_path.components() {
        probe.push(comp);
        let meta = std::fs::symlink_metadata(&probe).map_err(|_| ApiForgeError::InvalidInput(format!("script not found inside scripts/: {rel}")))?;
        if meta.file_type().is_symlink() { return Err(ApiForgeError::InvalidInput("symlinks are not permitted in scriptPath".into())); }
    }
    let (canon_root, canon_target) = (std::fs::canonicalize(&scripts_dir)?, std::fs::canonicalize(&probe)?);
    if !canon_target.starts_with(&canon_root) || !canon_target.is_file() {
        return Err(ApiForgeError::InvalidInput("scriptPath escapes workspace scripts/ directory".into()));
    }
    #[cfg(target_os = "windows")]
    let canon_target = {
        let s = canon_target.to_string_lossy();
        s.strip_prefix(r"\\?\").map(PathBuf::from).unwrap_or(canon_target)
    };
    Ok(canon_target)
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn build_command(runtime: &str, script: &Path, args: &[String]) -> Result<std::process::Command, ApiForgeError> {
    let mut cmd = match runtime.trim().to_ascii_lowercase().as_str() {
        "python" | "python3" => { let mut c = std::process::Command::new(if cfg!(target_os = "windows") { "python" } else { "python3" }); c.arg(script); c }
        "node" | "nodejs" => { let mut c = std::process::Command::new("node"); c.arg(script); c }
        "java_jar" | "jar" => { let mut c = std::process::Command::new("java"); c.arg("-jar").arg(script); c }
        "shell" | "sh" => if cfg!(target_os = "windows") {
            let mut c = std::process::Command::new("cmd"); c.arg("/C").arg(script); c
        } else {
            let mut c = std::process::Command::new("sh"); c.arg(script); c
        },
        other => return Err(ApiForgeError::InvalidInput(format!("unsupported external runtime '{other}' (expected python|node|java_jar|shell)"))),
    };
    for arg in args {
        if arg.contains('\0') { return Err(ApiForgeError::InvalidInput("null byte not allowed in args".into())); }
        cmd.arg(arg);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    Ok(cmd)
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn spawn_and_collect(
    mut cmd: std::process::Command, stdin_json: &str, timeout_ms: u64, started: Instant,
) -> Result<ExternalProgramResponse, ApiForgeError> {
    use std::io::{Read, Write};
    use std::process::Stdio;
    use std::time::Duration;

    const MAX_CAPTURE_BYTES: usize = 512 * 1024;
    let limit = Duration::from_millis(timeout_ms.clamp(200, 60_000));
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| ApiForgeError::Server(format!("failed to spawn external program: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() { let _ = stdin.write_all(stdin_json.as_bytes()); let _ = stdin.flush(); }
    let drain = |mut r: Box<dyn Read + Send>| std::thread::spawn(move || {
        let mut buf = Vec::new(); let _ = r.by_ref().take(MAX_CAPTURE_BYTES as u64).read_to_end(&mut buf);
        String::from_utf8_lossy(&buf).into_owned()
    });
    let stdout_h = child.stdout.take().map(|r| drain(Box::new(r)));
    let stderr_h = child.stderr.take().map(|r| drain(Box::new(r)));
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) if started.elapsed() >= limit => { timed_out = true; let _ = child.kill(); let _ = child.wait(); break -1; }
            Ok(None) => std::thread::sleep(Duration::from_millis(15)),
            Err(e) => { let _ = child.kill(); return Err(ApiForgeError::Server(format!("failed waiting for external program: {e}"))); }
        }
    };
    let stdout = stdout_h.and_then(|h| h.join().ok()).unwrap_or_default();
    let stderr = stderr_h.and_then(|h| h.join().ok()).unwrap_or_default();
    let parsed_json = serde_json::from_str::<Value>(stdout.trim()).ok();
    let duration_ms = started.elapsed().as_millis() as u64;
    let ok = !timed_out && exit_code == 0;
    let error = if timed_out { Some(format!("external program timed out after {} ms", limit.as_millis())) } else if exit_code != 0 { Some(format!("external program exited with code {exit_code}")) } else { None };
    Ok(ExternalProgramResponse { ok, exit_code, stdout, stderr, parsed_json, duration_ms, error })
}

/// Runs a workspace-confined external hook script under `<workspace_root>/scripts/`.
pub fn run_external_program(workspace_root: &Path, req: ExternalProgramRequest) -> Result<ExternalProgramResponse, ApiForgeError> {
    let started = Instant::now();
    let script = resolve_confined_script(workspace_root, &req.script_path)?;
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let mut cmd = build_command(&req.runtime, &script, &req.args)?;
        if let Some(parent) = script.parent() { cmd.current_dir(parent); }
        spawn_and_collect(cmd, &req.stdin_json, req.timeout_ms, started)
    }
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    {
        let _ = (script, req);
        Ok(ExternalProgramResponse { ok: false, exit_code: -1, stdout: String::new(), stderr: String::new(), parsed_json: None, duration_ms: started.elapsed().as_millis() as u64, error: Some("External program execution is only available on desktop platforms".into()) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_path_traversal_and_executes_confined_shell_script() {
        let dir = tempfile::tempdir().expect("tmp");
        let scripts = dir.path().join("scripts");
        std::fs::create_dir_all(&scripts).expect("mkdir");
        for bad in ["", "../escape.sh", "/etc/passwd", "C:\\Windows\\cmd.exe", "sub/../../evil.sh"] {
            assert!(run_external_program(dir.path(), ExternalProgramRequest { runtime: "shell".into(), script_path: bad.into(), args: vec![], stdin_json: String::new(), timeout_ms: 2000 }).is_err(), "expected rejection for {bad}");
        }
        let (fname, body) = if cfg!(target_os = "windows") { ("echo_json.cmd", "@echo off\r\necho {\"ok\":true,\"arg\":\"%~1\"}\r\n") } else { ("echo_json.sh", "echo '{\"ok\":true,\"arg\":\"'$1'\"}'\n") };
        std::fs::write(scripts.join(fname), body).expect("write script");
        let res = run_external_program(dir.path(), ExternalProgramRequest { runtime: "shell".into(), script_path: format!("scripts/{fname}"), args: vec!["hello".into()], stdin_json: r#"{"ping":1}"#.into(), timeout_ms: 5000 }).expect("run");
        assert!(res.ok && res.exit_code == 0);
        assert_eq!(res.parsed_json.as_ref().and_then(|v| v["ok"].as_bool()), Some(true));
        assert_eq!(res.parsed_json.as_ref().and_then(|v| v["arg"].as_str()), Some("hello"));
    }
}
