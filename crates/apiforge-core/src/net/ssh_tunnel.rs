use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;

use crate::error::ApiForgeError;

const BANNER_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BANNER_BYTES: usize = 1024;
fn default_ssh_port() -> u16 { 22 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshTunnelConfig {
    #[serde(default)] pub id: String,
    #[serde(default)] pub name: String,
    pub ssh_host: String,
    #[serde(default = "default_ssh_port")] pub ssh_port: u16,
    #[serde(default)] pub ssh_user: String,
    #[serde(default)] pub ssh_password: Option<String>,
    #[serde(default)] pub identity_file: Option<String>,
    pub remote_host: String,
    pub remote_port: u16,
    #[serde(default)] pub local_port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshTunnelStatus {
    pub id: String, pub name: String, pub running: bool, pub local_port: u16,
    pub remote_target: String, pub ssh_banner: String, pub pid: Option<u32>,
    #[serde(default)] pub error: Option<String>,
}

struct TunnelEntry {
    status: SshTunnelStatus,
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    child: Option<std::process::Child>,
}

#[derive(Default)]
pub struct SshTunnelService { tunnels: Mutex<HashMap<String, TunnelEntry>> }

impl Drop for SshTunnelService { fn drop(&mut self) { self.stop_all(); } }

fn is_safe_host(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('-') && s.len() <= 253
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b':' | b'[' | b']'))
}

fn is_safe_user(s: &str) -> bool {
    s.is_empty() || (!s.starts_with('-') && s.len() <= 128
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b'+')))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedSshConfig {
    pub ssh_host: String, pub ssh_port: u16, pub ssh_user: String,
    pub remote_host: String, pub remote_port: u16, pub identity_file: Option<String>,
}

/// Validates SSH tunnel parameters strictly against shell/flag injection.
pub fn validate_ssh_config(cfg: &SshTunnelConfig) -> Result<ValidatedSshConfig, ApiForgeError> {
    let (ssh_host, remote_host, ssh_user) = (cfg.ssh_host.trim().to_string(), cfg.remote_host.trim().to_string(), cfg.ssh_user.trim().to_string());
    let ssh_port = if cfg.ssh_port == 0 { 22 } else { cfg.ssh_port };
    if !is_safe_host(&ssh_host) { return Err(ApiForgeError::InvalidInput("invalid SSH host name".into())); }
    if !is_safe_host(&remote_host) || cfg.remote_port == 0 { return Err(ApiForgeError::InvalidInput("invalid remote tunnel target host or port".into())); }
    if !is_safe_user(&ssh_user) { return Err(ApiForgeError::InvalidInput("invalid SSH username".into())); }
    let identity_file = cfg.identity_file.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(|s| {
        if s.starts_with('-') || s.contains(['\0', '\r', '\n']) { Err(ApiForgeError::InvalidInput("invalid SSH identity file path".into())) } else { Ok(s.to_string()) }
    }).transpose()?;
    Ok(ValidatedSshConfig { ssh_host, ssh_port, ssh_user, remote_host, remote_port: cfg.remote_port, identity_file })
}

/// Connects over TCP and reads the server's RFC 4253 SSH-2 identification banner.
pub async fn probe_ssh_banner(host: &str, port: u16, timeout: Duration) -> Result<String, ApiForgeError> {
    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host, port))).await
        .map_err(|_| ApiForgeError::Stream("SSH TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("SSH connect failed: {e}")))?;
    let (mut buf, mut chunk, deadline) = (Vec::with_capacity(128), [0u8; 256], tokio::time::Instant::now() + timeout);
    while buf.len() < MAX_BANNER_BYTES {
        if let Some(line) = buf.split(|&b| b == b'\n').take(8).find(|l| l.starts_with(b"SSH-")) {
            return Ok(String::from_utf8_lossy(line).trim().to_string());
        }
        let Some(rem) = deadline.checked_duration_since(tokio::time::Instant::now()).filter(|d| !d.is_zero()) else { break; };
        let n = match tokio::time::timeout(rem, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) => break,
            Ok(Ok(n)) => n,
            Ok(Err(e)) => return Err(ApiForgeError::Stream(format!("SSH banner read failed: {e}"))),
        };
        buf.extend_from_slice(&chunk[..n.min(MAX_BANNER_BYTES - buf.len())]);
    }
    if let Some(line) = buf.split(|&b| b == b'\n').take(8).find(|l| l.starts_with(b"SSH-")) {
        return Ok(String::from_utf8_lossy(line).trim().to_string());
    }
    Err(ApiForgeError::Stream("remote server did not return an SSH-2 banner".into()))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn resolve_local_port(requested: u16) -> Result<u16, ApiForgeError> {
    if requested > 0 { return Ok(requested); }
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).map_err(|e| ApiForgeError::Stream(format!("failed to allocate local tunnel port: {e}")))?;
    listener.local_addr().map(|a| a.port()).map_err(|e| ApiForgeError::Stream(format!("failed to read local port: {e}")))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn ensure_askpass_helper() -> Result<std::path::PathBuf, ApiForgeError> {
    #[cfg(windows)]
    let (fname, body) = (
        "apiforge_ssh_askpass.cmd",
        "@echo off\r\nsetlocal enabledelayedexpansion\r\necho(!APIFORGE_SSH_PASS!\r\n",
    );
    #[cfg(not(windows))]
    let (fname, body) = (
        "apiforge_ssh_askpass.sh",
        "#!/bin/sh\nprintf '%s\\n' \"$APIFORGE_SSH_PASS\"\n",
    );
    let path = std::env::temp_dir().join(fname);
    std::fs::write(&path, body)
        .map_err(|e| ApiForgeError::Stream(format!("failed to prepare SSH askpass helper: {e}")))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700));
    }
    Ok(path)
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
pub(crate) fn build_ssh_forward_args(v: &ValidatedSshConfig, local_port: u16, has_password: bool) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-N".into(), "-T".into(),
        "-o".into(), "ExitOnForwardFailure=yes".into(),
        "-o".into(), "StrictHostKeyChecking=accept-new".into(),
        "-o".into(), "ConnectTimeout=8".into(),
    ];
    if has_password {
        args.extend(["-o".into(), "BatchMode=no".into(), "-o".into(), "PreferredAuthentications=password,keyboard-interactive,publickey".into()]);
    } else {
        args.extend(["-o".into(), "BatchMode=yes".into()]);
    }
    args.extend(["-p".into(), v.ssh_port.to_string(), "-L".into(), format!("127.0.0.1:{local_port}:{}:{}", v.remote_host, v.remote_port)]);
    if let Some(id_path) = v.identity_file.as_deref() { args.extend(["-i".into(), id_path.to_string()]); }
    let dest = if v.ssh_user.is_empty() { v.ssh_host.clone() } else { format!("{}@{}", v.ssh_user, v.ssh_host) };
    args.extend(["--".into(), dest]);
    args
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn spawn_ssh_forward(v: &ValidatedSshConfig, local_port: u16, password: Option<&str>) -> Result<std::process::Child, ApiForgeError> {
    use std::process::{Command, Stdio};
    let pw = password.filter(|s| !s.is_empty());
    let mut cmd = Command::new("ssh");
    cmd.args(build_ssh_forward_args(v, local_port, pw.is_some()))
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped());
    if let Some(secret) = pw {
        let helper = ensure_askpass_helper()?;
        cmd.env("APIFORGE_SSH_PASS", secret)
            .env("SSH_ASKPASS", helper)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env("DISPLAY", "none");
    }
    #[cfg(windows)] { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); }
    cmd.spawn().map_err(|e| ApiForgeError::Stream(format!("failed to launch ssh client: {e}")))
}

impl SshTunnelService {
    /// Probes SSH-2 banner over TCP and (on desktop) spawns a managed `ssh -N -L` local port-forwarding process.
    pub async fn start(&self, cfg: SshTunnelConfig) -> Result<SshTunnelStatus, ApiForgeError> {
        let v = validate_ssh_config(&cfg)?;
        let id = if cfg.id.trim().is_empty() { format!("tun-{}", &uuid::Uuid::new_v4().simple().to_string()[..8]) } else { cfg.id.trim().to_string() };
        let remote_target = format!("{}:{}", v.remote_host, v.remote_port);
        let name = if cfg.name.trim().is_empty() { remote_target.clone() } else { cfg.name.trim().to_string() };
        let ssh_banner = probe_ssh_banner(&v.ssh_host, v.ssh_port, BANNER_TIMEOUT).await?;

        #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
        {
            let _ = self.stop(&id);
            let local_port = resolve_local_port(cfg.local_port)?;
            let mut child = spawn_ssh_forward(&v, local_port, cfg.ssh_password.as_deref())?;
            let pid = child.id();
            tokio::time::sleep(Duration::from_millis(120)).await;
            if let Ok(Some(exit)) = child.try_wait() {
                let mut err_txt = String::new();
                if let Some(mut se) = child.stderr.take() { let _ = std::io::Read::read_to_string(&mut se, &mut err_txt); }
                let msg = if !err_txt.trim().is_empty() { err_txt.trim().to_string() } else { format!("ssh tunnel exited immediately ({exit})") };
                return Ok(SshTunnelStatus { id, name, running: false, local_port, remote_target, ssh_banner, pid: None, error: Some(msg) });
            }
            let status = SshTunnelStatus { id: id.clone(), name, running: true, local_port, remote_target, ssh_banner, pid: Some(pid), error: None };
            if let Ok(mut map) = self.tunnels.lock() { map.insert(id, TunnelEntry { status: status.clone(), child: Some(child) }); }
            Ok(status)
        }

        #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
        {
            let _ = v;
            let status = SshTunnelStatus {
                id: id.clone(), name, running: false, local_port: cfg.local_port, remote_target, ssh_banner, pid: None,
                error: Some("SSH-2 server reachable; managed local port-forwarding subprocesses are desktop-only".into()),
            };
            if let Ok(mut map) = self.tunnels.lock() { map.insert(id, TunnelEntry { status: status.clone() }); }
            Ok(status)
        }
    }

    /// Stops and removes a managed SSH tunnel by ID, returning `true` if it existed.
    pub fn stop(&self, tunnel_id: &str) -> bool {
        let Ok(mut map) = self.tunnels.lock() else { return false; };
        let Some(entry) = map.remove(tunnel_id.trim()) else { return false; };
        #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
        if let Some(mut child) = entry.child { let _ = child.kill(); let _ = child.wait(); }
        #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
        let _ = entry;
        true
    }

    /// Terminates all active SSH tunnel subprocesses and clears the registry.
    pub fn stop_all(&self) {
        let Ok(mut map) = self.tunnels.lock() else { return; };
        for (_, entry) in map.drain() {
            #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
            if let Some(mut child) = entry.child { let _ = child.kill(); let _ = child.wait(); }
            #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
            let _ = entry;
        }
    }

    /// Lists all registered SSH tunnels, refreshing live running state on desktop.
    pub fn list(&self) -> Vec<SshTunnelStatus> {
        let Ok(mut map) = self.tunnels.lock() else { return Vec::new(); };
        let mut out = Vec::with_capacity(map.len());
        for entry in map.values_mut() {
            #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
            if let Some(Ok(Some(exit))) = entry.child.as_mut().map(std::process::Child::try_wait) {
                entry.status.running = false; entry.status.pid = None;
                if entry.status.error.is_none() { entry.status.error = Some(format!("ssh process exited ({exit})")); }
                entry.child = None;
            }
            out.push(entry.status.clone());
        }
        out.sort_by(|a, b| a.id.cmp(&b.id));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;
    use tokio::net::TcpListener;

    #[test]
    fn rejects_flag_and_shell_injection_in_ssh_config() {
        let bad = SshTunnelConfig {
            id: "1".into(), name: "t".into(), ssh_host: "-oProxyCommand=calc".into(), ssh_port: 22,
            ssh_user: "root".into(), ssh_password: None, identity_file: None, remote_host: "127.0.0.1".into(), remote_port: 5432, local_port: 15432,
        };
        assert!(validate_ssh_config(&bad).is_err());
        assert!(validate_ssh_config(&SshTunnelConfig { ssh_host: "bastion.local".into(), ssh_user: "root;rm".into(), ..bad.clone() }).is_err());
        assert!(validate_ssh_config(&SshTunnelConfig { ssh_host: "bastion.local".into(), identity_file: Some("-oFoo=bar".into()), ..bad }).is_err());
        let good = SshTunnelConfig {
            id: "ok".into(), name: "pg".into(), ssh_host: "bastion.example.com".into(), ssh_port: 0,
            ssh_user: "ops_user".into(), ssh_password: Some("s3cr3t!".into()), identity_file: Some("C:/Users/me/.ssh/id_ed25519".into()),
            remote_host: "10.0.0.5".into(), remote_port: 5432, local_port: 0,
        };
        let v = validate_ssh_config(&good).expect("valid");
        assert_eq!((v.ssh_port, v.remote_port, v.identity_file.as_deref()), (22, 5432, Some("C:/Users/me/.ssh/id_ed25519")));
        #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
        {
            let a_key = build_ssh_forward_args(&v, 15432, false);
            assert!(a_key.iter().any(|x| x == "BatchMode=yes"));
            let a_pw = build_ssh_forward_args(&v, 15432, true);
            assert!(a_pw.iter().any(|x| x == "BatchMode=no") && !a_pw.iter().any(|x| x.contains("s3cr3t!")));
        }
    }

    #[tokio::test]
    async fn probes_real_ssh2_banner_and_manages_registry_over_loopback() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("accept");
            s.write_all(b"Welcome notice\r\nSSH-2.0-OpenSSH_9.6p1 ApiForge\r\n").await.expect("banner");
        });
        assert_eq!(probe_ssh_banner("127.0.0.1", port, Duration::from_secs(2)).await.expect("probe"), "SSH-2.0-OpenSSH_9.6p1 ApiForge");
        let svc = SshTunnelService::default();
        assert!(svc.list().is_empty() && !svc.stop("nonexistent"));
        svc.stop_all();
    }
}
