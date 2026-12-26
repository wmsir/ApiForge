#[cfg(any(test, not(any(target_os = "android", target_os = "ios", target_env = "ohos"))))]
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

fn default_browser() -> String { "auto".to_string() }
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserLaunchRequest {
    pub proxy_port: u16,
    #[serde(default = "default_browser")]
    pub browser: String,
    #[serde(default)]
    pub start_url: String,
    #[serde(default = "default_true")]
    pub ignore_cert_errors: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserLaunchResult {
    pub ok: bool,
    pub browser: String,
    pub pid: Option<u32>,
    pub profile_dir: String,
    pub summary: String,
    #[serde(default)]
    pub error: Option<String>,
}

fn normalize_browser(raw: &str) -> Result<&'static str, ApiForgeError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "auto" => Ok("auto"),
        "chrome" | "google-chrome" => Ok("chrome"),
        "edge" | "msedge" => Ok("edge"),
        "brave" | "brave-browser" => Ok("brave"),
        "firefox" => Ok("firefox"),
        other => Err(ApiForgeError::InvalidInput(format!("unsupported browser target: {other}"))),
    }
}

fn validate_start_url(port: u16, raw: &str) -> Result<String, ApiForgeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() { return Ok(format!("http://127.0.0.1:{port}/mobile")); }
    if trimmed.chars().any(char::is_control) {
        return Err(ApiForgeError::InvalidUrl("startUrl contains invalid control characters".into()));
    }
    let parsed = url::Url::parse(trimmed).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid startUrl: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(ApiForgeError::InvalidUrl("startUrl must use http:// or https://".into()));
    }
    Ok(parsed.to_string())
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios", target_env = "ohos"))))]
fn build_blink_args(port: u16, profile_dir: &Path, start_url: &str, ignore_cert_errors: bool) -> Vec<String> {
    let mut args = vec![
        format!("--proxy-server=http://127.0.0.1:{port}"),
        format!("--user-data-dir={}", profile_dir.display()),
        "--no-first-run".into(),
        "--no-default-browser-check".into(),
        "--proxy-bypass-list=<-loopback>".into(),
    ];
    if ignore_cert_errors { args.push("--ignore-certificate-errors".into()); }
    args.push(start_url.to_string());
    args
}

#[cfg(any(test, not(any(target_os = "android", target_os = "ios", target_env = "ohos"))))]
fn build_firefox_prefs(port: u16, ignore_cert_errors: bool) -> String {
    let mut prefs = format!(
        "user_pref(\"network.proxy.type\", 1);\n\
         user_pref(\"network.proxy.http\", \"127.0.0.1\");\n\
         user_pref(\"network.proxy.http_port\", {port});\n\
         user_pref(\"network.proxy.ssl\", \"127.0.0.1\");\n\
         user_pref(\"network.proxy.ssl_port\", {port});\n\
         user_pref(\"network.proxy.no_proxies_on\", \"\");\n\
         user_pref(\"network.proxy.allow_hijacking_localhost\", true);\n\
         user_pref(\"browser.shell.checkDefaultBrowser\", false);\n"
    );
    if ignore_cert_errors { prefs.push_str("user_pref(\"security.enterprise_roots.enabled\", true);\n"); }
    prefs
}

/// Launches an isolated browser session pre-wired to `http://127.0.0.1:<proxy_port>` with a fresh temp profile.
pub fn launch_isolated_proxy_browser(req: BrowserLaunchRequest) -> Result<BrowserLaunchResult, ApiForgeError> {
    if req.proxy_port == 0 {
        return Err(ApiForgeError::InvalidInput("proxyPort must be between 1 and 65535".into()));
    }
    let browser = normalize_browser(&req.browser)?;
    let start_url = validate_start_url(req.proxy_port, &req.start_url)?;
    launch_platform(req.proxy_port, browser, &start_url, req.ignore_cert_errors)
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
fn launch_platform(port: u16, browser: &str, _start_url: &str, _ignore_cert_errors: bool) -> Result<BrowserLaunchResult, ApiForgeError> {
    Ok(BrowserLaunchResult {
        ok: false,
        browser: browser.to_string(),
        pid: None,
        profile_dir: String::new(),
        summary: format!("Isolated browser launch is desktop-only. Configure your device Wi-Fi proxy to port {port} and open the mobile companion page."),
        error: Some("desktop_only".into()),
    })
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn find_in_path(names: &[&str]) -> Option<std::path::PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() { return Some(candidate); }
        }
    }
    None
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn locate_single_browser(kind: &str) -> Option<std::path::PathBuf> {
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    #[cfg(target_os = "windows")]
    {
        let (rels, bins): (&[&str], &[&str]) = match kind {
            "chrome" => (&["Google\\Chrome\\Application\\chrome.exe"], &["chrome.exe"]),
            "edge" => (&["Microsoft\\Edge\\Application\\msedge.exe"], &["msedge.exe"]),
            "brave" => (&["BraveSoftware\\Brave-Browser\\Application\\brave.exe"], &["brave.exe"]),
            "firefox" => (&["Mozilla Firefox\\firefox.exe"], &["firefox.exe"]),
            _ => (&[], &[]),
        };
        for env_key in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
            if let Some(root) = std::env::var_os(env_key) {
                for r in rels { candidates.push(std::path::PathBuf::from(&root).join(r)); }
            }
        }
        candidates.into_iter().find(|p| p.is_file()).or_else(|| find_in_path(bins))
    }
    #[cfg(target_os = "macos")]
    {
        let rel = match kind {
            "chrome" => "Google Chrome.app/Contents/MacOS/Google Chrome",
            "edge" => "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "brave" => "Brave Browser.app/Contents/MacOS/Brave Browser",
            "firefox" => "Firefox.app/Contents/MacOS/firefox",
            _ => return None,
        };
        candidates.push(std::path::PathBuf::from("/Applications").join(rel));
        if let Some(home) = std::env::var_os("HOME") { candidates.push(std::path::PathBuf::from(home).join("Applications").join(rel)); }
        candidates.into_iter().find(|p| p.is_file()).or_else(|| find_in_path(&[kind]))
    }
    #[cfg(all(target_os = "linux", not(target_env = "ohos")))]
    {
        let bins: &[&str] = match kind {
            "chrome" => &["google-chrome", "google-chrome-stable"],
            "edge" => &["microsoft-edge", "microsoft-edge-stable"],
            "brave" => &["brave-browser", "brave"],
            "firefox" => &["firefox", "firefox-esr"],
            _ => &[],
        };
        for dir in ["/usr/bin", "/usr/local/bin", "/snap/bin"] {
            for b in bins { candidates.push(std::path::PathBuf::from(dir).join(b)); }
        }
        candidates.into_iter().find(|p| p.is_file()).or_else(|| find_in_path(bins))
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (&mut candidates, kind);
        None
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn locate_browser(requested: &str) -> Option<(&'static str, std::path::PathBuf)> {
    let order: &[&str] = match requested {
        "chrome" => &["chrome"], "edge" => &["edge"], "brave" => &["brave"], "firefox" => &["firefox"],
        _ => &["chrome", "edge", "brave", "firefox"],
    };
    order.iter().find_map(|&kind| locate_single_browser(kind).map(|p| (kind, p)))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn launch_platform(port: u16, requested: &str, start_url: &str, ignore_cert_errors: bool) -> Result<BrowserLaunchResult, ApiForgeError> {
    use std::process::{Command, Stdio};

    let Some((kind, bin)) = locate_browser(requested) else {
        return Ok(BrowserLaunchResult {
            ok: false, browser: requested.to_string(), pid: None, profile_dir: String::new(),
            summary: format!("No supported browser ({requested}) was found on this machine."),
            error: Some("browser_not_found".into()),
        });
    };
    let profile_dir = std::env::temp_dir().join(format!("apiforge-browser-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&profile_dir)?;
    let args = if kind == "firefox" {
        let prefs = build_firefox_prefs(port, ignore_cert_errors);
        std::fs::write(profile_dir.join("prefs.js"), &prefs)?;
        std::fs::write(profile_dir.join("user.js"), &prefs)?;
        vec!["-no-remote".into(), "-profile".into(), profile_dir.display().to_string(), start_url.to_string()]
    } else {
        build_blink_args(port, &profile_dir, start_url, ignore_cert_errors)
    };
    let child = Command::new(&bin).args(&args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
        .spawn().map_err(|e| ApiForgeError::Workspace(format!("failed to launch {kind} ({}): {e}", bin.display())))?;
    Ok(BrowserLaunchResult {
        ok: true, browser: kind.to_string(), pid: Some(child.id()), profile_dir: profile_dir.display().to_string(),
        summary: format!("Launched isolated {kind} session via proxy 127.0.0.1:{port}"), error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_urls_normalizes_browsers_and_builds_isolated_args() {
        assert_eq!(validate_start_url(8899, "").unwrap(), "http://127.0.0.1:8899/mobile");
        assert_eq!(validate_start_url(8899, "https://example.com/app").unwrap(), "https://example.com/app");
        assert!(validate_start_url(8899, "file:///etc/passwd").is_err());
        assert!(validate_start_url(8899, "javascript:alert(1)").is_err());
        assert!(validate_start_url(8899, "https://example.com/\r\n").is_err());

        assert_eq!(normalize_browser("").unwrap(), "auto");
        assert_eq!(normalize_browser("Edge").unwrap(), "edge");
        assert!(normalize_browser("safari-unknown").is_err());
        assert!(launch_isolated_proxy_browser(BrowserLaunchRequest {
            proxy_port: 0, browser: "auto".into(), start_url: String::new(), ignore_cert_errors: true,
        }).is_err());

        let args = build_blink_args(8899, Path::new("/tmp/af-prof"), "http://127.0.0.1:8899/mobile", true);
        assert!(args.contains(&"--proxy-server=http://127.0.0.1:8899".to_string()));
        assert!(args.contains(&"--user-data-dir=/tmp/af-prof".to_string()));
        assert!(args.contains(&"--ignore-certificate-errors".to_string()));
        assert_eq!(args.last().map(String::as_str), Some("http://127.0.0.1:8899/mobile"));

        let ff = build_firefox_prefs(9090, true);
        assert!(ff.contains("\"network.proxy.http_port\", 9090") && ff.contains("\"network.proxy.ssl_port\", 9090"));
        assert!(ff.contains("security.enterprise_roots.enabled"));
    }
}
