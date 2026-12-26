use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceQaRequest {
    pub action: String,
    #[serde(default)]
    pub serial: String,
    #[serde(default)]
    pub proxy_host: String,
    #[serde(default)]
    pub proxy_port: u16,
    #[serde(default)]
    pub ca_cert_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceQaDevice {
    pub serial: String,
    pub state: String,
    pub model: String,
    pub product: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceQaResponse {
    pub ok: bool,
    pub action: String,
    pub devices: Vec<DeviceQaDevice>,
    pub processes: Vec<String>,
    pub summary: String,
    pub output: String,
    pub error: Option<String>,
}

fn validate_safe_token(value: &str, field: &str, max_len: usize) -> Result<String, ApiForgeError> {
    let trimmed = value.trim();
    if trimmed.len() > max_len {
        return Err(ApiForgeError::InvalidInput(format!("{field} exceeds max length {max_len}")));
    }
    if trimmed.starts_with('-') {
        return Err(ApiForgeError::InvalidInput(format!("{field} must not start with '-'")));
    }
    let valid = trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':'));
    if !valid {
        return Err(ApiForgeError::InvalidInput(format!("{field} contains disallowed characters")));
    }
    Ok(trimmed.to_string())
}

fn validate_ca_path(path: &str) -> Result<String, ApiForgeError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("caCertPath is required for push_ca".into()));
    }
    if trimmed.contains('\0') || trimmed.contains('\r') || trimmed.contains('\n') || trimmed.contains("..") {
        return Err(ApiForgeError::InvalidInput("caCertPath contains disallowed characters or traversal".into()));
    }
    Ok(trimmed.to_string())
}

pub(crate) fn parse_adb_devices_output(output: &str) -> Vec<DeviceQaDevice> {
    let mut devices = Vec::new();
    for raw in output.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with("List of devices") || line.starts_with('*') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let (Some(serial), Some(state)) = (parts.next(), parts.next()) else { continue };
        let (mut model, mut product) = (String::new(), String::new());
        for token in parts {
            if let Some(m) = token.strip_prefix("model:") {
                model = m.to_string();
            } else if let Some(p) = token.strip_prefix("product:") {
                product = p.to_string();
            }
        }
        devices.push(DeviceQaDevice {
            serial: serial.to_string(),
            state: state.to_string(),
            model,
            product,
        });
    }
    devices
}

pub(crate) fn parse_frida_ps_output(output: &str) -> Vec<String> {
    let mut procs = Vec::new();
    for raw in output.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with("PID") || line.starts_with("---") {
            continue;
        }
        let mut parts = line.split_whitespace();
        let Some(first) = parts.next() else { continue };
        if !first.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let rest: Vec<&str> = parts.collect();
        if !rest.is_empty() {
            procs.push(format!("{first} {}", rest.join(" ")));
        }
    }
    procs
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn exec_tool(program: &str, args: &[String]) -> Result<(bool, String, String), String> {
    use std::process::Command;

    let mut cmd = Command::new(program);
    cmd.args(args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.output() {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            Ok((out.status.success(), stdout, stderr))
        }
        Err(e) => Err(format!("Failed to launch '{program}': {e}. Ensure '{program}' is installed and on PATH.")),
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn run_desktop_qa_action(
    action: &str, serial: &str, proxy_host: &str, proxy_port: u16, ca_path: &str,
) -> DeviceQaResponse {
    let mut adb_prefix: Vec<String> = Vec::new();
    if !serial.is_empty() {
        adb_prefix.push("-s".into());
        adb_prefix.push(serial.into());
    }
    let (tool, args): (&str, Vec<String>) = match action {
        "devices" => ("adb", vec!["devices".into(), "-l".into()]),
        "set_proxy" => {
            let mut a = adb_prefix;
            a.extend(["shell", "settings", "put", "global", "http_proxy"].into_iter().map(String::from));
            a.push(format!("{proxy_host}:{proxy_port}"));
            ("adb", a)
        }
        "clear_proxy" => {
            let mut a = adb_prefix;
            a.extend(["shell", "settings", "put", "global", "http_proxy", ":0"].into_iter().map(String::from));
            ("adb", a)
        }
        "push_ca" => {
            let mut a = adb_prefix;
            a.extend(["push".into(), ca_path.into(), "/sdcard/Download/ApiForge-Root-CA.crt".into()]);
            ("adb", a)
        }
        "frida_ps" => {
            let a = if serial.is_empty() {
                vec!["-U".into()]
            } else {
                vec!["-D".into(), serial.into()]
            };
            ("frida-ps", a)
        }
        _ => unreachable!(),
    };

    match exec_tool(tool, &args) {
        Ok((success, stdout, stderr)) => {
            let combined = if stderr.is_empty() { stdout.clone() } else if stdout.is_empty() { stderr.clone() } else { format!("{stdout}\n{stderr}") };
            let devices = if action == "devices" && success { parse_adb_devices_output(&stdout) } else { Vec::new() };
            let processes = if action == "frida_ps" && success { parse_frida_ps_output(&stdout) } else { Vec::new() };
            let summary = match action {
                "devices" if success => format!("Found {} connected device(s)", devices.len()),
                "set_proxy" if success => format!("Configured device HTTP proxy to {proxy_host}:{proxy_port}"),
                "clear_proxy" if success => "Cleared device global HTTP proxy".into(),
                "push_ca" if success => "Pushed root CA certificate to /sdcard/Download/ApiForge-Root-CA.crt".into(),
                "frida_ps" if success => format!("Listed {} running process(es) via Frida", processes.len()),
                _ => format!("{action} failed"),
            };
            DeviceQaResponse {
                ok: success,
                action: action.into(),
                devices,
                processes,
                summary,
                output: combined,
                error: if success { None } else { Some(if stderr.is_empty() { "Command exited with non-zero status".into() } else { stderr }) },
            }
        }
        Err(msg) => DeviceQaResponse {
            ok: false,
            action: action.into(),
            devices: Vec::new(),
            processes: Vec::new(),
            summary: format!("{tool} unavailable"),
            output: String::new(),
            error: Some(msg),
        },
    }
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn run_desktop_qa_action(
    action: &str, _serial: &str, _proxy_host: &str, _proxy_port: u16, _ca_path: &str,
) -> DeviceQaResponse {
    DeviceQaResponse {
        ok: false,
        action: action.into(),
        devices: Vec::new(),
        processes: Vec::new(),
        summary: "Desktop-only QA bridge".into(),
        output: String::new(),
        error: Some("ADB/Frida local QA bridge is only supported on desktop platforms.".into()),
    }
}

/// Runs a validated local ADB or Frida QA bridge command (`devices`, `set_proxy`, `clear_proxy`, `push_ca`, `frida_ps`).
pub fn run_device_qa_action(req: DeviceQaRequest) -> Result<DeviceQaResponse, ApiForgeError> {
    let action = req.action.trim().to_ascii_lowercase();
    if !matches!(action.as_str(), "devices" | "set_proxy" | "clear_proxy" | "push_ca" | "frida_ps") {
        return Err(ApiForgeError::InvalidInput(format!("unsupported device QA action: '{action}'")));
    }
    let serial = if req.serial.trim().is_empty() {
        String::new()
    } else {
        validate_safe_token(&req.serial, "serial", 64)?
    };
    let proxy_host = if action == "set_proxy" {
        let host = validate_safe_token(&req.proxy_host, "proxyHost", 128)?;
        if host.is_empty() {
            return Err(ApiForgeError::InvalidInput("proxyHost is required for set_proxy".into()));
        }
        if req.proxy_port == 0 {
            return Err(ApiForgeError::InvalidInput("proxyPort must be greater than 0".into()));
        }
        host
    } else {
        String::new()
    };
    let ca_path = if action == "push_ca" {
        validate_ca_path(&req.ca_cert_path)?
    } else {
        String::new()
    };
    Ok(run_desktop_qa_action(&action, &serial, &proxy_host, req.proxy_port, &ca_path))
}

#[cfg(test)]
#[path = "device_qa_bridge_tests.rs"]
mod tests;
