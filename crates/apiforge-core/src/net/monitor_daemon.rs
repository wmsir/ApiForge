use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

const FILE_META: &[char] = &[';', '|', '&', '$', '`', '\r', '\n', '\0', '"', '\'', '<', '>', '(', ')', '{', '}', '!', '*', '?'];
const PATH_META: &[char] = &[';', '|', '&', '$', '`', '\r', '\n', '\0', '"', '\'', '<', '>', '{', '}'];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorDaemonRequest {
    pub monitor_id: String,
    pub monitor_name: String,
    pub collection_file: String,
    pub interval_sec: u64,
    #[serde(default)]
    pub cli_path: String,
    #[serde(default)]
    pub webhook_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorDaemonPreview {
    pub platform: String,
    pub task_name: String,
    pub windows_cmd: String,
    pub macos_plist: String,
    pub linux_systemd_service: String,
    pub linux_systemd_timer: String,
    pub crontab_line: String,
    pub github_actions_yaml: String,
    pub installed: bool,
}

struct ValidatedMonitor {
    id: String, name: String, rel_file: String, full_file: String,
    workspace_str: String, cli: String, webhook: String, interval_sec: u64, interval_mins: u64,
}

fn xml_esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn validate_request(workspace: &Path, req: &MonitorDaemonRequest) -> Result<ValidatedMonitor, ApiForgeError> {
    let id = req.monitor_id.trim();
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err(ApiForgeError::InvalidInput("monitorId must be 1..64 ASCII alphanumeric, '-' or '_' characters".into()));
    }
    let name = if req.monitor_name.trim().is_empty() { id } else { req.monitor_name.trim() };
    if name.contains(['\r', '\n', '\0']) {
        return Err(ApiForgeError::InvalidInput("monitorName must not contain control characters".into()));
    }
    let cf = req.collection_file.trim();
    let cf_path = Path::new(cf);
    if cf.is_empty() || cf.chars().any(|c| FILE_META.contains(&c)) || cf_path.is_absolute()
        || cf.starts_with(['/', '\\']) || cf.as_bytes().get(1) == Some(&b':')
        || cf_path.components().any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
    {
        return Err(ApiForgeError::InvalidInput("collectionFile must be a safe relative path inside workspace".into()));
    }
    let ws_str = workspace.to_string_lossy().into_owned();
    if ws_str.trim().is_empty() || ws_str.chars().any(|c| PATH_META.contains(&c)) {
        return Err(ApiForgeError::InvalidInput("workspace path contains unsafe characters".into()));
    }
    let cli = if req.cli_path.trim().is_empty() { "apiforge-cli" } else { req.cli_path.trim() };
    if cli.chars().any(|c| PATH_META.contains(&c)) {
        return Err(ApiForgeError::InvalidInput("cliPath contains unsafe shell characters".into()));
    }
    let webhook = req.webhook_url.trim();
    if !webhook.is_empty() {
        if webhook.chars().any(|c| PATH_META.contains(&c)) {
            return Err(ApiForgeError::InvalidInput("webhookUrl contains unsafe characters".into()));
        }
        let parsed = url::Url::parse(webhook).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid webhookUrl: {e}")))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(ApiForgeError::InvalidInput("webhookUrl must use http or https".into()));
        }
    }
    let interval_sec = req.interval_sec.max(60);
    let interval_mins = interval_sec.div_ceil(60).clamp(1, 1439);
    Ok(ValidatedMonitor {
        id: id.to_string(), name: name.to_string(), rel_file: cf.replace('\\', "/"),
        full_file: workspace.join(cf_path).to_string_lossy().into_owned(),
        workspace_str: ws_str, cli: cli.to_string(), webhook: webhook.to_string(), interval_sec, interval_mins,
    })
}

fn cron_expr(mins: u64) -> String {
    if mins < 60 { format!("*/{mins} * * * *") } else { format!("0 */{} * * *", (mins / 60).clamp(1, 23)) }
}

fn current_platform() -> &'static str {
    #[cfg(target_env = "ohos")] { "harmonyos" }
    #[cfg(not(target_env = "ohos"))] { std::env::consts::OS }
}

fn check_installed(id: &str) -> bool {
    #[cfg(target_os = "macos")]
    { std::env::var("HOME").is_ok_and(|h| Path::new(&h).join("Library/LaunchAgents").join(format!("cn.fwpt.apiforge.monitor.{id}.plist")).exists()) }
    #[cfg(all(target_os = "linux", not(target_env = "ohos")))]
    { std::env::var("HOME").is_ok_and(|h| Path::new(&h).join(".config/systemd/user").join(format!("apiforge-monitor-{id}.timer")).exists()) }
    #[cfg(not(any(target_os = "macos", all(target_os = "linux", not(target_env = "ohos")))))]
    { let _ = id; false }
}

fn build_preview(v: &ValidatedMonitor) -> MonitorDaemonPreview {
    let task_name = format!("ApiForge-Monitor-{}", v.id);
    let cron = cron_expr(v.interval_mins);
    let wh_flag = if v.webhook.is_empty() { String::new() } else { format!(" --webhook \"{}\"", v.webhook) };
    let win_wh = if v.webhook.is_empty() { String::new() } else { format!(" --webhook \\\"{}\\\"", v.webhook) };
    let windows_cmd = format!(
        "schtasks /Create /F /SC MINUTE /MO {} /TN \"{task_name}\" /TR \"\\\"{}\\\" run \\\"{}\\\"{win_wh}\"",
        v.interval_mins, v.cli, v.full_file
    );
    let mut pargs = format!("    <string>{}</string>\n    <string>run</string>\n    <string>{}</string>", xml_esc(&v.cli), xml_esc(&v.full_file));
    if !v.webhook.is_empty() {
        pargs.push_str(&format!("\n    <string>--webhook</string>\n    <string>{}</string>", xml_esc(&v.webhook)));
    }
    let macos_plist = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n  <key>Label</key>\n  <string>cn.fwpt.apiforge.monitor.{}</string>\n  <key>ProgramArguments</key>\n  <array>\n{pargs}\n  </array>\n  <key>WorkingDirectory</key>\n  <string>{}</string>\n  <key>StartInterval</key>\n  <integer>{}</integer>\n  <key>RunAtLoad</key>\n  <true/>\n</dict>\n</plist>\n",
        v.id, xml_esc(&v.workspace_str), v.interval_sec
    );
    let linux_systemd_service = format!(
        "[Unit]\nDescription=ApiForge Monitor {}\nAfter=network-online.target\n\n[Service]\nType=oneshot\nWorkingDirectory={}\nExecStart=\"{}\" run \"{}\"{wh_flag}\n",
        v.name, v.workspace_str, v.cli, v.full_file
    );
    let linux_systemd_timer = format!(
        "[Unit]\nDescription=ApiForge Monitor Timer ({})\n\n[Timer]\nOnBootSec=1min\nOnUnitActiveSec={}s\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n",
        v.name, v.interval_sec
    );
    let crontab_line = format!("{cron} \"{}\" run \"{}\"{wh_flag}", v.cli, v.full_file);
    let github_actions_yaml = format!(
        "name: \"ApiForge Monitor - {}\"\non:\n  schedule:\n    - cron: '{cron}'\n  workflow_dispatch: {{}}\njobs:\n  run-monitor:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - name: Run ApiForge collection\n        run: apiforge-cli run \"{}\"{wh_flag}\n",
        v.name.replace('"', ""), v.rel_file
    );
    MonitorDaemonPreview {
        platform: current_platform().to_string(), task_name, windows_cmd, macos_plist,
        linux_systemd_service, linux_systemd_timer, crontab_line, github_actions_yaml, installed: check_installed(&v.id),
    }
}

/// Validates input and generates native OS scheduler configurations for an ApiForge monitor.
pub fn build_monitor_daemon_preview(workspace: &Path, req: &MonitorDaemonRequest) -> Result<MonitorDaemonPreview, ApiForgeError> {
    Ok(build_preview(&validate_request(workspace, req)?))
}

/// Installs or uninstalls the native OS scheduled monitor task on desktop platforms.
pub fn install_monitor_daemon(workspace: &Path, req: &MonitorDaemonRequest, uninstall: bool) -> Result<String, ApiForgeError> {
    let v = validate_request(workspace, req)?;
    let preview = build_preview(&v);
    install_platform(&v, &preview, uninstall)
}

#[cfg(target_os = "windows")]
fn install_platform(v: &ValidatedMonitor, preview: &MonitorDaemonPreview, uninstall: bool) -> Result<String, ApiForgeError> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let mut cmd = Command::new("schtasks");
    cmd.creation_flags(0x0800_0000);
    if uninstall {
        cmd.args(["/Delete", "/F", "/TN", &preview.task_name]);
    } else {
        let wh = if v.webhook.is_empty() { String::new() } else { format!(" --webhook \"{}\"", v.webhook) };
        let (mo, tr) = (v.interval_mins.to_string(), format!("\"{}\" run \"{}\"{wh}", v.cli, v.full_file));
        cmd.args(["/Create", "/F", "/SC", "MINUTE", "/MO", mo.as_str(), "/TN", preview.task_name.as_str(), "/TR", tr.as_str()]);
    }
    let out = cmd.output().map_err(|e| ApiForgeError::Server(format!("schtasks failed: {e}")))?;
    if !out.status.success() {
        return Err(ApiForgeError::Server(format!("schtasks exited {}: {}", out.status, String::from_utf8_lossy(&out.stderr).trim())));
    }
    Ok(if uninstall { format!("Removed Windows scheduled task {}", preview.task_name) }
       else { format!("Installed Windows scheduled task {} (every {} min)", preview.task_name, v.interval_mins) })
}

#[cfg(target_os = "macos")]
fn install_platform(v: &ValidatedMonitor, preview: &MonitorDaemonPreview, uninstall: bool) -> Result<String, ApiForgeError> {
    use std::process::Command;

    let home = std::env::var("HOME").map_err(|_| ApiForgeError::Server("HOME environment variable not set".into()))?;
    let dir = Path::new(&home).join("Library/LaunchAgents");
    let plist = dir.join(format!("cn.fwpt.apiforge.monitor.{}.plist", v.id));
    if uninstall {
        let _ = Command::new("launchctl").arg("unload").arg(&plist).status();
        if plist.exists() { let _ = trash::delete(&plist); }
        return Ok(format!("Uninstalled macOS LaunchAgent {}", plist.display()));
    }
    std::fs::create_dir_all(&dir)?;
    std::fs::write(&plist, &preview.macos_plist)?;
    let _ = Command::new("launchctl").arg("unload").arg(&plist).status();
    let out = Command::new("launchctl").arg("load").arg(&plist).output().map_err(|e| ApiForgeError::Server(format!("launchctl load failed: {e}")))?;
    if !out.status.success() { return Err(ApiForgeError::Server(format!("launchctl failed: {}", String::from_utf8_lossy(&out.stderr).trim()))); }
    Ok(format!("Installed macOS LaunchAgent {}", plist.display()))
}

#[cfg(all(target_os = "linux", not(target_env = "ohos")))]
fn install_platform(v: &ValidatedMonitor, preview: &MonitorDaemonPreview, uninstall: bool) -> Result<String, ApiForgeError> {
    use std::process::Command;

    let home = std::env::var("HOME").map_err(|_| ApiForgeError::Server("HOME environment variable not set".into()))?;
    let dir = Path::new(&home).join(".config/systemd/user");
    let unit = format!("apiforge-monitor-{}", v.id);
    let (svc, tmr) = (dir.join(format!("{unit}.service")), dir.join(format!("{unit}.timer")));
    let tmr_unit = format!("{unit}.timer");
    if uninstall {
        let _ = Command::new("systemctl").args(["--user", "disable", "--now", tmr_unit.as_str()]).status();
        for f in [&svc, &tmr] { if f.exists() { let _ = trash::delete(f); } }
        let _ = Command::new("systemctl").args(["--user", "daemon-reload"]).status();
        return Ok(format!("Uninstalled systemd user timer {tmr_unit}"));
    }
    std::fs::create_dir_all(&dir)?;
    std::fs::write(&svc, &preview.linux_systemd_service)?;
    std::fs::write(&tmr, &preview.linux_systemd_timer)?;
    let _ = Command::new("systemctl").args(["--user", "daemon-reload"]).status();
    let out = Command::new("systemctl").args(["--user", "enable", "--now", tmr_unit.as_str()]).output()
        .map_err(|e| ApiForgeError::Server(format!("systemctl failed: {e}")))?;
    if !out.status.success() { return Err(ApiForgeError::Server(format!("systemctl failed: {}", String::from_utf8_lossy(&out.stderr).trim()))); }
    Ok(format!("Installed systemd user timer {tmr_unit}"))
}

#[cfg(not(any(target_os = "windows", target_os = "macos", all(target_os = "linux", not(target_env = "ohos")))))]
fn install_platform(_v: &ValidatedMonitor, _preview: &MonitorDaemonPreview, _uninstall: bool) -> Result<String, ApiForgeError> {
    Err(ApiForgeError::Server("Background monitor daemon installation is desktop-only; export the generated schedule config instead.".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_req() -> MonitorDaemonRequest {
        MonitorDaemonRequest {
            monitor_id: "prod_health-1".into(), monitor_name: "Prod Health".into(),
            collection_file: "collections/health.yaml".into(), interval_sec: 300,
            cli_path: String::new(), webhook_url: "https://hooks.example.com/alert".into(),
        }
    }

    #[test]
    fn builds_native_daemon_configs_across_all_platforms() {
        let prev = build_monitor_daemon_preview(Path::new("/srv/ws"), &sample_req()).expect("preview");
        assert_eq!(prev.task_name, "ApiForge-Monitor-prod_health-1");
        assert!(prev.windows_cmd.contains("schtasks /Create /F /SC MINUTE /MO 5"));
        assert!(prev.macos_plist.contains("cn.fwpt.apiforge.monitor.prod_health-1") && prev.macos_plist.contains("<integer>300</integer>"));
        assert!(prev.linux_systemd_service.contains("ExecStart=\"apiforge-cli\" run") && prev.linux_systemd_timer.contains("OnUnitActiveSec=300s"));
        assert!(prev.crontab_line.starts_with("*/5 * * * * "));
        assert!(prev.github_actions_yaml.contains("cron: '*/5 * * * *'") && prev.github_actions_yaml.contains("collections/health.yaml"));
    }

    #[test]
    fn rejects_path_traversal_and_shell_injection() {
        let ws = Path::new("/srv/ws");
        for bad_id in ["", "bad id", "../evil", "a;rm -rf /"] {
            let mut r = sample_req(); r.monitor_id = bad_id.into();
            assert!(build_monitor_daemon_preview(ws, &r).is_err());
        }
        for bad_file in ["../secret.yaml", "/etc/passwd", "a.yaml;whoami", "a.yaml|cat", "C:\\evil.yaml"] {
            let mut r = sample_req(); r.collection_file = bad_file.into();
            assert!(build_monitor_daemon_preview(ws, &r).is_err());
        }
        let mut r_wh = sample_req(); r_wh.webhook_url = "ftp://bad.example.com".into();
        assert!(build_monitor_daemon_preview(ws, &r_wh).is_err());
    }
}
