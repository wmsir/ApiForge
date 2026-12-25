use std::path::Path;
use std::time::Duration;

use reqwest::redirect::Policy;
use reqwest::{Client, NoProxy, Proxy};
use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

fn default_upstream_protocol() -> String {
    "http".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpstreamProxyConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_upstream_protocol")]
    pub protocol: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub bypass_hosts: Vec<String>,
}

impl Default for UpstreamProxyConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            protocol: default_upstream_protocol(),
            host: String::new(),
            port: 0,
            username: String::new(),
            password: String::new(),
            bypass_hosts: Vec::new(),
        }
    }
}

/// Installs the generated Root CA certificate into the current platform's trusted root store
/// (or returns clear manual / QR-code installation guidance where unattended trust is restricted).
pub fn install_ca_cert(cert_path: &Path) -> Result<String, ApiForgeError> {
    if !cert_path.exists() {
        return Err(ApiForgeError::InvalidInput(format!(
            "CA certificate file not found: {}",
            cert_path.display()
        )));
    }
    install_ca_cert_platform(cert_path)
}

#[cfg(target_os = "windows")]
fn install_ca_cert_platform(cert_path: &Path) -> Result<String, ApiForgeError> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("certutil")
        .args(["-user", "-addstore", "Root"])
        .arg(cert_path)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| ApiForgeError::Server(format!("certutil execution failed: {e}")))?;

    if output.status.success() {
        Ok("CA certificate installed into Windows Current User Trusted Root store.".into())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = if !stderr.trim().is_empty() {
            stderr.trim()
        } else {
            stdout.trim()
        };
        Err(ApiForgeError::Server(format!(
            "Windows certificate install failed: {detail}"
        )))
    }
}

#[cfg(target_os = "macos")]
fn install_ca_cert_platform(cert_path: &Path) -> Result<String, ApiForgeError> {
    use std::process::Command;

    let keychain = std::env::var("HOME")
        .map(|h| format!("{h}/Library/Keychains/login.keychain-db"))
        .unwrap_or_else(|_| "login.keychain-db".to_string());

    let output = Command::new("security")
        .args(["add-trusted-cert", "-d", "-r", "trustRoot", "-k", &keychain])
        .arg(cert_path)
        .output();

    match output {
        Ok(out) if out.status.success() => {
            Ok("CA certificate installed and trusted in macOS login keychain.".into())
        }
        Ok(out) => {
            let detail = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let reason = if detail.is_empty() {
                format!("exit {}", out.status)
            } else {
                detail
            };
            Ok(format!(
                "Keychain authorization did not complete ({reason}). Double-click \"{}\" to open Keychain Access, add to login keychain, and set Trust to Always Trust.",
                cert_path.display()
            ))
        }
        Err(err) => Ok(format!(
            "Unable to invoke macOS security tool ({err}). Double-click \"{}\" to import and trust the certificate in Keychain Access.",
            cert_path.display()
        )),
    }
}

#[cfg(all(target_os = "linux", not(target_env = "ohos")))]
fn install_ca_cert_platform(cert_path: &Path) -> Result<String, ApiForgeError> {
    use std::process::Command;

    let script =
        "cp \"$1\" /usr/local/share/ca-certificates/apiforge-ca.crt && update-ca-certificates";
    let output = Command::new("pkexec")
        .args(["sh", "-c", script, "_"])
        .arg(cert_path)
        .output();

    if output.is_ok_and(|out| out.status.success()) {
        return Ok(
            "CA certificate installed into Linux system trust store (/usr/local/share/ca-certificates/apiforge-ca.crt)."
                .into(),
        );
    }

    Ok(format!(
        "Run the following command to trust the CA certificate system-wide:\nsudo cp \"{}\" /usr/local/share/ca-certificates/apiforge-ca.crt && sudo update-ca-certificates",
        cert_path.display()
    ))
}

#[cfg(not(any(
    target_os = "windows",
    target_os = "macos",
    all(target_os = "linux", not(target_env = "ohos"))
)))]
fn install_ca_cert_platform(_cert_path: &Path) -> Result<String, ApiForgeError> {
    Ok(
        "Scan the QR code or open the certificate download URL on your device, then install and trust the Root CA in system security settings."
            .into(),
    )
}

/// Builds an outbound HTTP client configured for the optional upstream (secondary) proxy.
/// Uses `no_proxy()` when disabled to prevent proxy loops back into the local capture listener.
pub fn build_upstream_proxy_client(upstream: &UpstreamProxyConfig) -> Result<Client, ApiForgeError> {
    let builder = Client::builder()
        .redirect(Policy::limited(10))
        .pool_max_idle_per_host(32)
        .pool_idle_timeout(Duration::from_secs(60))
        .user_agent(concat!("ApiForge/", env!("CARGO_PKG_VERSION")));

    let host = upstream.host.trim();
    if !upstream.enabled || host.is_empty() || upstream.port == 0 {
        return builder
            .no_proxy()
            .build()
            .map_err(|e| ApiForgeError::Http(format!("failed to build direct client: {e}")));
    }

    let proxy_url = format_upstream_proxy_url(&upstream.protocol, host, upstream.port)?;
    let mut proxy = Proxy::all(&proxy_url)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid upstream proxy URL: {e}")))?;

    if !upstream.username.is_empty() {
        proxy = proxy.basic_auth(&upstream.username, &upstream.password);
    }

    let bypass_csv: String = upstream
        .bypass_hosts
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(",");
    if !bypass_csv.is_empty() {
        proxy = proxy.no_proxy(NoProxy::from_string(&bypass_csv));
    }

    builder
        .proxy(proxy)
        .build()
        .map_err(|e| ApiForgeError::Http(format!("failed to build upstream proxy client: {e}")))
}

fn format_upstream_proxy_url(protocol: &str, host: &str, port: u16) -> Result<String, ApiForgeError> {
    let normalized = protocol.trim().to_ascii_lowercase();
    let scheme = match normalized.as_str() {
        "" | "http" => "http",
        "https" => "https",
        "socks5" => "socks5",
        "socks5h" => "socks5h",
        "socks4" => "socks4",
        "socks4a" => "socks4a",
        other => {
            return Err(ApiForgeError::InvalidInput(format!(
                "unsupported upstream proxy protocol: {other}"
            )));
        }
    };

    if host.contains(['/', '\\', ' ', '\r', '\n', '@']) {
        return Err(ApiForgeError::InvalidInput(
            "upstream proxy host contains invalid characters".into(),
        ));
    }
    let formatted_host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    Ok(format!("{scheme}://{formatted_host}:{port}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_direct_and_upstream_proxy_clients() {
        let direct = UpstreamProxyConfig::default();
        assert!(build_upstream_proxy_client(&direct).is_ok());

        let http_cfg = UpstreamProxyConfig {
            enabled: true,
            protocol: "http".into(),
            host: "127.0.0.1".into(),
            port: 8080,
            username: "proxyuser".into(),
            password: "secret".into(),
            bypass_hosts: vec!["localhost".into(), "127.0.0.1".into(), "*.internal".into()],
        };
        assert!(build_upstream_proxy_client(&http_cfg).is_ok());

        let socks_cfg = UpstreamProxyConfig {
            enabled: true,
            protocol: "socks5".into(),
            host: "::1".into(),
            port: 1080,
            username: String::new(),
            password: String::new(),
            bypass_hosts: vec![],
        };
        assert_eq!(
            format_upstream_proxy_url("socks5", "::1", 1080).unwrap(),
            "socks5://[::1]:1080"
        );
        assert!(build_upstream_proxy_client(&socks_cfg).is_ok());

        let bad_cfg = UpstreamProxyConfig {
            enabled: true,
            protocol: "ftp".into(),
            host: "127.0.0.1".into(),
            port: 21,
            ..Default::default()
        };
        assert!(build_upstream_proxy_client(&bad_cfg).is_err());
    }

    #[test]
    fn install_ca_cert_rejects_missing_file() {
        let missing = Path::new("nonexistent-apiforge-root-ca-file.pem");
        let err = install_ca_cert(missing).unwrap_err();
        assert_eq!(err.code(), "INVALID_INPUT");
    }
}
