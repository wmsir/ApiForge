use std::sync::atomic::{AtomicBool, Ordering};

use crate::error::ApiForgeError;

pub struct SystemProxyGuard {
    enabled_by_app: AtomicBool,
}

impl Default for SystemProxyGuard {
    fn default() -> Self {
        Self {
            enabled_by_app: AtomicBool::new(false),
        }
    }
}

impl SystemProxyGuard {
    pub fn is_enabled(&self) -> bool {
        self.enabled_by_app.load(Ordering::SeqCst)
    }

    pub fn set_enabled(&self, enabled: bool, port: u16) -> Result<bool, ApiForgeError> {
        if enabled {
            enable_os_proxy(port)?;
            self.enabled_by_app.store(true, Ordering::SeqCst);
            Ok(true)
        } else {
            disable_os_proxy()?;
            self.enabled_by_app.store(false, Ordering::SeqCst);
            Ok(false)
        }
    }

    pub fn cleanup_if_active(&self) {
        if self.enabled_by_app.swap(false, Ordering::SeqCst) {
            let _ = disable_os_proxy();
        }
    }
}

#[cfg(target_os = "windows")]
fn enable_os_proxy(port: u16) -> Result<(), ApiForgeError> {
    use std::process::Command;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    let server = format!("127.0.0.1:{port}");
    let override_list = "localhost;127.*;10.*;172.16.*;192.168.*;<local>";
    run_cmd(
        Command::new("reg").args(["add", key, "/v", "ProxyServer", "/t", "REG_SZ", "/d", &server, "/f"]),
        "set Windows ProxyServer",
    )?;
    run_cmd(
        Command::new("reg").args(["add", key, "/v", "ProxyOverride", "/t", "REG_SZ", "/d", override_list, "/f"]),
        "set Windows ProxyOverride",
    )?;
    run_cmd(
        Command::new("reg").args(["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "1", "/f"]),
        "enable Windows ProxyEnable",
    )?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn disable_os_proxy() -> Result<(), ApiForgeError> {
    use std::process::Command;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    run_cmd(
        Command::new("reg").args(["add", key, "/v", "ProxyEnable", "/t", "REG_DWORD", "/d", "0", "/f"]),
        "disable Windows ProxyEnable",
    )
}

#[cfg(target_os = "macos")]
fn active_macos_services() -> Vec<String> {
    use std::process::Command;
    let Ok(out) = Command::new("networksetup")
        .arg("-listallnetworkservices")
        .output()
    else {
        return vec!["Wi-Fi".to_string()];
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let services: Vec<String> = text
        .lines()
        .skip(1)
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('*'))
        .filter(|l| l.contains("Wi-Fi") || l.contains("Ethernet") || l.contains("USB"))
        .map(ToOwned::to_owned)
        .collect();
    if services.is_empty() {
        vec!["Wi-Fi".to_string()]
    } else {
        services
    }
}

#[cfg(target_os = "macos")]
fn enable_os_proxy(port: u16) -> Result<(), ApiForgeError> {
    use std::process::Command;
    let p = port.to_string();
    for svc in active_macos_services() {
        let _ = Command::new("networksetup").args(["-setwebproxy", &svc, "127.0.0.1", &p]).status();
        let _ = Command::new("networksetup").args(["-setsecurewebproxy", &svc, "127.0.0.1", &p]).status();
        let _ = Command::new("networksetup").args(["-setwebproxystate", &svc, "on"]).status();
        let _ = Command::new("networksetup").args(["-setsecurewebproxystate", &svc, "on"]).status();
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn disable_os_proxy() -> Result<(), ApiForgeError> {
    use std::process::Command;
    for svc in active_macos_services() {
        let _ = Command::new("networksetup").args(["-setwebproxystate", &svc, "off"]).status();
        let _ = Command::new("networksetup").args(["-setsecurewebproxystate", &svc, "off"]).status();
    }
    Ok(())
}

#[cfg(all(target_os = "linux", not(target_env = "ohos")))]
fn enable_os_proxy(port: u16) -> Result<(), ApiForgeError> {
    use std::process::Command;
    let p = port.to_string();
    let _ = Command::new("gsettings").args(["set", "org.gnome.system.proxy", "mode", "'manual'"]).status();
    let _ = Command::new("gsettings").args(["set", "org.gnome.system.proxy.http", "host", "'127.0.0.1'"]).status();
    let _ = Command::new("gsettings").args(["set", "org.gnome.system.proxy.http", "port", &p]).status();
    let _ = Command::new("gsettings").args(["set", "org.gnome.system.proxy.https", "host", "'127.0.0.1'"]).status();
    let _ = Command::new("gsettings").args(["set", "org.gnome.system.proxy.https", "port", &p]).status();
    Ok(())
}

#[cfg(all(target_os = "linux", not(target_env = "ohos")))]
fn disable_os_proxy() -> Result<(), ApiForgeError> {
    use std::process::Command;
    let _ = Command::new("gsettings").args(["set", "org.gnome.system.proxy", "mode", "'none'"]).status();
    Ok(())
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn enable_os_proxy(_port: u16) -> Result<(), ApiForgeError> {
    Err(ApiForgeError::Server(
        "System proxy toggle is desktop-only; configure Wi-Fi proxy or use Reverse Proxy.".into(),
    ))
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn disable_os_proxy() -> Result<(), ApiForgeError> {
    Ok(())
}

#[cfg(target_os = "windows")]
fn run_cmd(cmd: &mut std::process::Command, label: &str) -> Result<(), ApiForgeError> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let status = cmd
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map_err(|e| ApiForgeError::Server(format!("{label} failed: {e}")))?;
    if !status.success() {
        return Err(ApiForgeError::Server(format!("{label} exited with {status}")));
    }
    Ok(())
}
