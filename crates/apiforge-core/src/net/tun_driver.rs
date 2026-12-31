use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunDriverCapabilities {
    pub platform: String,
    pub elevated: bool,
    pub tun_supported: bool,
    pub driver_name: String,
    pub driver_available: bool,
    pub firewall_tool: String,
    pub firewall_available: bool,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanInterfaceInfo {
    pub interface_name: String,
    pub ip: String,
    pub is_primary: bool,
    pub is_private: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatorCertRequest {
    pub target: String,
    pub ca_pem_path: String,
    #[serde(default)] pub proxy_host: Option<String>,
    #[serde(default)] pub proxy_port: Option<u16>,
    #[serde(default)] pub device_id: Option<String>,
    #[serde(default)] pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatorCertResult {
    pub ok: bool,
    pub target: String,
    pub executed: bool,
    pub tool_found: bool,
    pub commands: Vec<String>,
    pub stdout: String,
    pub stderr: String,
    pub message: String,
}

fn current_platform_name() -> &'static str {
    #[cfg(target_os = "windows")] { "windows" }
    #[cfg(target_os = "macos")] { "macos" }
    #[cfg(target_env = "ohos")] { "harmonyos" }
    #[cfg(target_os = "android")] { "android" }
    #[cfg(target_os = "ios")] { "ios" }
    #[cfg(all(target_os = "linux", not(target_env = "ohos")))] { "linux" }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux", target_os = "android", target_os = "ios", target_env = "ohos")))]
    { "unknown" }
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn run_tool_output(program: &str, args: &[&str]) -> Option<std::process::Output> {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.output().ok()
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn command_exists(name: &str) -> bool {
    #[cfg(target_os = "windows")]
    let probe = run_tool_output("where", &[name]);
    #[cfg(not(target_os = "windows"))]
    let probe = run_tool_output("which", &[name]);
    probe.is_some_and(|o| o.status.success())
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn detect_elevated() -> bool {
    #[cfg(target_os = "windows")]
    { run_tool_output("net", &["session"]).is_some_and(|o| o.status.success()) }
    #[cfg(not(target_os = "windows"))]
    { run_tool_output("id", &["-u"]).is_some_and(|o| String::from_utf8_lossy(&o.stdout).trim() == "0") }
}

/// Detects OS-level TUN driver, firewall redirection tools, and admin/root elevation status.
pub fn detect_tun_capabilities() -> TunDriverCapabilities {
    let platform = current_platform_name().to_string();
    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    {
        TunDriverCapabilities {
            platform, elevated: false, tun_supported: false, driver_name: "none".into(),
            driver_available: false, firewall_tool: "none".into(), firewall_available: false,
            notes: vec!["Mobile/HarmonyOS uses Wi-Fi HTTP proxy or system VPN profile instead of desktop TUN driver.".into()],
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let elevated = detect_elevated();
        let mut notes = Vec::new();
        #[cfg(target_os = "windows")]
        let (driver_name, driver_available, firewall_tool, firewall_available) = {
            let sys32 = std::path::Path::new(r"C:\Windows\System32\wintun.dll").exists();
            let exe_local = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("wintun.dll").exists())).unwrap_or(false);
            let wintun_ok = sys32 || exe_local;
            if !wintun_ok { notes.push("wintun.dll not found in System32 or app directory; portproxy fallback remains available.".into()); }
            ("wintun".to_string(), wintun_ok, "netsh".to_string(), command_exists("netsh"))
        };
        #[cfg(target_os = "macos")]
        let (driver_name, driver_available, firewall_tool, firewall_available) = {
            let pfctl_ok = std::path::Path::new("/sbin/pfctl").exists() || command_exists("pfctl");
            ("utun".to_string(), true, "pfctl".to_string(), pfctl_ok)
        };
        #[cfg(all(target_os = "linux", not(target_env = "ohos")))]
        let (driver_name, driver_available, firewall_tool, firewall_available) = {
            let tun_ok = std::path::Path::new("/dev/net/tun").exists();
            let ipt_ok = std::path::Path::new("/sbin/iptables").exists() || std::path::Path::new("/usr/sbin/iptables").exists() || command_exists("iptables");
            if !tun_ok { notes.push("/dev/net/tun device node not found.".into()); }
            ("/dev/net/tun".to_string(), tun_ok, "iptables".to_string(), ipt_ok)
        };
        #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
        let (driver_name, driver_available, firewall_tool, firewall_available) = ("unknown".to_string(), false, "unknown".to_string(), false);

        if !elevated { notes.push("Administrator/root privileges are required to modify OS routing or firewall rules.".into()); }
        TunDriverCapabilities {
            platform, elevated, tun_supported: driver_available || firewall_available,
            driver_name, driver_available, firewall_tool, firewall_available, notes,
        }
    }
}

fn is_usable_lan_ipv4(ip: Ipv4Addr) -> bool {
    !ip.is_loopback() && !ip.is_unspecified() && !ip.is_broadcast() && !ip.is_multicast() && !ip.is_link_local()
}

/// Extracts unique non-loopback IPv4 addresses from OS interface command output text.
pub fn parse_ipv4_candidates_from_text(raw: &str) -> Vec<Ipv4Addr> {
    let (mut seen, mut out) = (HashSet::new(), Vec::new());
    for token in raw.split(|c: char| !(c.is_ascii_digit() || c == '.')) {
        if (7..=15).contains(&token.len()) {
            if let Ok(ip) = token.parse::<Ipv4Addr>() {
                if is_usable_lan_ipv4(ip) && seen.insert(ip) { out.push(ip); }
            }
        }
    }
    out
}

fn probe_udp_route_ipv4(remote: &str) -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect(remote).ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(v4) if is_usable_lan_ipv4(v4) => Some(v4),
        _ => None,
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn collect_os_lan_ipv4s() -> Vec<Ipv4Addr> {
    #[cfg(target_os = "windows")]
    let raw = run_tool_output("ipconfig", &[]).map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    #[cfg(target_os = "macos")]
    let raw = run_tool_output("ifconfig", &[]).map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    #[cfg(all(target_os = "linux", not(target_env = "ohos")))]
    let raw = run_tool_output("hostname", &["-I"]).or_else(|| run_tool_output("ip", &["-4", "addr"])).map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    let raw = String::new();
    parse_ipv4_candidates_from_text(&raw)
}

/// Enumerates non-loopback local IPv4 addresses for mobile proxy QR setup and LAN sharing.
pub fn list_local_lan_ips() -> Vec<LanInterfaceInfo> {
    let (mut seen, mut out) = (HashSet::new(), Vec::new());
    let primary_ip = probe_udp_route_ipv4("8.8.8.8:80")
        .or_else(|| probe_udp_route_ipv4("1.1.1.1:80"))
        .or_else(|| probe_udp_route_ipv4("192.168.1.1:80"));
    if let Some(ip) = primary_ip {
        if seen.insert(ip) {
            out.push(LanInterfaceInfo { interface_name: "primary".into(), ip: ip.to_string(), is_primary: true, is_private: ip.is_private() });
        }
    }
    for probe in ["10.0.0.1:80", "172.16.0.1:80", "192.168.0.1:80"] {
        if let Some(ip) = probe_udp_route_ipv4(probe) {
            if seen.insert(ip) {
                out.push(LanInterfaceInfo { interface_name: "route".into(), ip: ip.to_string(), is_primary: out.is_empty(), is_private: ip.is_private() });
            }
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    for ip in collect_os_lan_ipv4s() {
        if seen.insert(ip) {
            out.push(LanInterfaceInfo { interface_name: "lan".into(), ip: ip.to_string(), is_primary: out.is_empty(), is_private: ip.is_private() });
        }
    }
    out
}

type CommandSpec = (String, Vec<String>);

fn build_simulator_command_specs(req: &SimulatorCertRequest) -> Result<(String, Vec<CommandSpec>), ApiForgeError> {
    let target = req.target.trim().to_ascii_lowercase();
    let ca_path = req.ca_pem_path.trim();
    if ca_path.is_empty() || ca_path.contains('\0') {
        return Err(ApiForgeError::InvalidInput("caPemPath must be a non-empty valid path".into()));
    }
    let device = req.device_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    match target.as_str() {
        "ios_simulator" => Ok((
            target,
            vec![("xcrun".into(), vec!["simctl".into(), "keychain".into(), device.unwrap_or("booted").into(), "add-root-cert".into(), ca_path.into()])],
        )),
        "android_emulator" => {
            let mut cmds = Vec::new();
            let mut push_args = Vec::new();
            if let Some(dev) = device { push_args.extend(["-s".into(), dev.into()]); }
            push_args.extend(["push".into(), ca_path.into(), "/sdcard/Download/apiforge-ca.crt".into()]);
            cmds.push(("adb".into(), push_args));
            if let (Some(host), Some(port)) = (req.proxy_host.as_deref().map(str::trim).filter(|h| !h.is_empty()), req.proxy_port.filter(|&p| p > 0)) {
                let mut proxy_args = Vec::new();
                if let Some(dev) = device { proxy_args.extend(["-s".into(), dev.into()]); }
                proxy_args.extend(["shell".into(), "settings".into(), "put".into(), "global".into(), "http_proxy".into(), format!("{host}:{port}")]);
                cmds.push(("adb".into(), proxy_args));
            }
            Ok((target, cmds))
        }
        _ => Err(ApiForgeError::InvalidInput(format!("unsupported simulator target '{target}' (expected 'ios_simulator' or 'android_emulator')"))),
    }
}

/// Provisions ApiForge Root CA (and optional proxy settings) into an iOS Simulator or Android Emulator.
pub fn provision_simulator_cert(req: SimulatorCertRequest) -> Result<SimulatorCertResult, ApiForgeError> {
    let (target, specs) = build_simulator_command_specs(&req)?;
    let commands: Vec<String> = specs.iter().map(|(bin, args)| format!("{bin} {}", args.join(" "))).collect();

    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    {
        Ok(SimulatorCertResult {
            ok: false, target, executed: false, tool_found: false, commands,
            stdout: String::new(), stderr: String::new(),
            message: "Simulator certificate provisioning is only supported on desktop platforms.".into(),
        })
    }
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        let tool_bin = specs.first().map(|(b, _)| b.as_str()).unwrap_or("");
        let tool_found = command_exists(tool_bin);
        if req.dry_run || !tool_found {
            let message = if req.dry_run {
                "Dry-run preview generated; no commands executed.".into()
            } else {
                format!("Required tool '{tool_bin}' was not found on PATH; returning dry-run command preview.")
            };
            return Ok(SimulatorCertResult {
                ok: req.dry_run, target, executed: false, tool_found, commands,
                stdout: String::new(), stderr: String::new(), message,
            });
        }
        if !std::path::Path::new(req.ca_pem_path.trim()).exists() {
            return Err(ApiForgeError::InvalidInput(format!("CA certificate file not found: {}", req.ca_pem_path)));
        }
        let (mut all_out, mut all_err, mut all_ok) = (Vec::new(), Vec::new(), true);
        for (bin, args) in &specs {
            let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
            match run_tool_output(bin, &arg_refs) {
                Some(out) => {
                    if !out.status.success() { all_ok = false; }
                    let s_out = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    let s_err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    if !s_out.is_empty() { all_out.push(s_out); }
                    if !s_err.is_empty() { all_err.push(s_err); }
                }
                None => { all_ok = false; all_err.push(format!("Failed to execute {bin}")); }
            }
        }
        Ok(SimulatorCertResult {
            ok: all_ok, target, executed: true, tool_found: true, commands,
            stdout: all_out.join("\n"), stderr: all_err.join("\n"),
            message: if all_ok { "Simulator certificate provisioning succeeded.".into() } else { "One or more provisioning commands returned an error.".into() },
        })
    }
}

#[cfg(test)]
#[path = "tun_driver_tests.rs"]
mod tests;
