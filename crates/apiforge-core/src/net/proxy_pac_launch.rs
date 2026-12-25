use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

fn default_cmd_timeout_ms() -> u64 { 30_000 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxiedCommandRequest {
    pub command: String,
    pub proxy_port: u16,
    #[serde(default)]
    pub ca_cert_path: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default = "default_cmd_timeout_ms")]
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxiedCommandResponse {
    pub ok: bool,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
}

fn sanitize_pac_host(raw: &str) -> String {
    let trimmed = raw.trim();
    let valid = !trimmed.is_empty()
        && trimmed.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']'));
    if !valid {
        return "127.0.0.1".to_string();
    }
    if trimmed.contains(':') && !trimmed.starts_with('[') {
        format!("[{trimmed}]")
    } else {
        trimmed.to_string()
    }
}

fn sanitize_pac_exclude(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let valid = !trimmed.is_empty()
        && trimmed.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '*' | '?' | ':'));
    if !valid || trimmed.eq_ignore_ascii_case("localhost") || trimmed == "127.0.0.1" || trimmed == "::1" {
        return None;
    }
    Some(trimmed.to_string())
}

/// Builds a sanitized Proxy Auto-Config (PAC) script routing traffic through the capture proxy.
pub fn build_pac_script(proxy_host: &str, proxy_port: u16, exclude_hosts: &[String]) -> String {
    let host = sanitize_pac_host(proxy_host);
    let mut extras: Vec<String> = Vec::new();
    for item in exclude_hosts {
        if let Some(clean) = sanitize_pac_exclude(item).filter(|c| !extras.iter().any(|x| x.eq_ignore_ascii_case(c))) {
            extras.push(clean);
        }
    }
    let mut script = String::from(
        "function FindProxyForURL(url, host) {\n  if (\n    isPlainHostName(host) ||\n    host === \"localhost\" ||\n    host === \"127.0.0.1\" ||\n    host === \"::1\" ||\n    host === \"[::1]\"",
    );
    for pat in &extras {
        script.push_str(&format!(" ||\n    shExpMatch(host, \"{pat}\")"));
    }
    script.push_str(&format!(
        "\n  ) {{\n    return \"DIRECT\";\n  }}\n  return \"PROXY {host}:{proxy_port}; DIRECT\";\n}}\n"
    ));
    script
}

#[derive(Clone, Copy)]
enum Quote { Single, Double }

fn split_cli_args(raw: &str) -> Result<Vec<String>, ApiForgeError> {
    if raw.chars().any(|c| matches!(c, '\0' | '\r' | '\n')) {
        return Err(ApiForgeError::InvalidInput("command must be a single line without control characters".into()));
    }
    let (mut args, mut cur, mut in_tok, mut quote) = (Vec::new(), String::new(), false, None);
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(Quote::Single) if ch == '\'' => quote = None,
            Some(Quote::Single) => cur.push(ch),
            Some(Quote::Double) if ch == '"' => quote = None,
            Some(Quote::Double) if ch == '\\' && matches!(chars.peek(), Some('"' | '\\')) => cur.extend(chars.next()),
            Some(Quote::Double) => cur.push(ch),
            None => match ch {
                '\'' => { quote = Some(Quote::Single); in_tok = true; }
                '"' => { quote = Some(Quote::Double); in_tok = true; }
                c if c.is_whitespace() => if in_tok { args.push(std::mem::take(&mut cur)); in_tok = false; },
                '\\' if matches!(chars.peek(), Some('"' | '\'' | ' ' | '\t')) => { cur.extend(chars.next()); in_tok = true; }
                _ => { cur.push(ch); in_tok = true; }
            },
        }
    }
    if quote.is_some() {
        return Err(ApiForgeError::InvalidInput("unterminated quote in command".into()));
    }
    if in_tok { args.push(cur); }
    if args.is_empty() {
        return Err(ApiForgeError::InvalidInput("command is required".into()));
    }
    Ok(args)
}

/// Runs a local command directly (without a shell) with proxy and CA certificate environment variables injected.
pub async fn run_proxied_command(req: ProxiedCommandRequest) -> Result<ProxiedCommandResponse, ApiForgeError> {
    if req.proxy_port == 0 {
        return Err(ApiForgeError::InvalidInput("proxyPort must be between 1 and 65535".into()));
    }
    let argv = split_cli_args(&req.command)?;
    if req.ca_cert_path.chars().any(char::is_control) {
        return Err(ApiForgeError::InvalidInput("invalid control characters in caCertPath".into()));
    }
    if req.cwd.as_deref().is_some_and(|d| d.chars().any(char::is_control)) {
        return Err(ApiForgeError::InvalidInput("invalid control characters in cwd".into()));
    }
    run_platform(req, argv).await
}

#[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
async fn run_platform(_req: ProxiedCommandRequest, _argv: Vec<String>) -> Result<ProxiedCommandResponse, ApiForgeError> {
    Err(ApiForgeError::Workspace("Launching proxied commands requires a desktop environment".into()))
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
async fn run_platform(req: ProxiedCommandRequest, argv: Vec<String>) -> Result<ProxiedCommandResponse, ApiForgeError> {
    use std::io::Read;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    const MAX_OUTPUT_BYTES: usize = 128 * 1024;
    const TRUNC_NOTICE: &str = "\n... (output truncated at 128 KiB)";

    fn decode_capped(raw: &[u8]) -> String {
        let truncated = raw.len() > MAX_OUTPUT_BYTES;
        let slice = if truncated { &raw[..MAX_OUTPUT_BYTES] } else { raw };
        let mut text = String::from_utf8_lossy(slice).into_owned();
        let limit = if truncated { MAX_OUTPUT_BYTES.saturating_sub(TRUNC_NOTICE.len()) } else { MAX_OUTPUT_BYTES };
        if text.len() > limit {
            let mut cut = limit;
            while cut > 0 && !text.is_char_boundary(cut) { cut -= 1; }
            text.truncate(cut);
        }
        if truncated { text.push_str(TRUNC_NOTICE); }
        text
    }

    let timeout = Duration::from_millis(req.timeout_ms.clamp(1_000, 60_000));
    let proxy_url = format!("http://127.0.0.1:{}", req.proxy_port);
    let ca_path = req.ca_cert_path.trim().to_string();
    let cwd = req.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(PathBuf::from);
    if let Some(dir) = cwd.as_ref().filter(|d| !d.is_dir()) {
        return Err(ApiForgeError::InvalidInput(format!("working directory not found: {}", dir.display())));
    }

    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_bg = Arc::clone(&cancel);
    let started = Instant::now();

    let handle = tokio::task::spawn_blocking(move || -> Result<ProxiedCommandResponse, ApiForgeError> {
        let Some((program, rest)) = argv.split_first() else {
            return Err(ApiForgeError::InvalidInput("command is required".into()));
        };
        let mut cmd = Command::new(program);
        cmd.args(rest).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .env("HTTP_PROXY", &proxy_url).env("HTTPS_PROXY", &proxy_url)
            .env("http_proxy", &proxy_url).env("https_proxy", &proxy_url).env("ALL_PROXY", &proxy_url);
        if !ca_path.is_empty() {
            cmd.env("SSL_CERT_FILE", &ca_path).env("NODE_EXTRA_CA_CERTS", &ca_path)
                .env("REQUESTS_CA_BUNDLE", &ca_path).env("CURL_CA_BUNDLE", &ca_path);
        }
        if let Some(dir) = cwd { cmd.current_dir(dir); }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().map_err(|e| ApiForgeError::Workspace(format!("failed to launch '{program}': {e}")))?;
        let cap = (MAX_OUTPUT_BYTES + 1) as u64;
        let t_out = child.stdout.take().map(|o| std::thread::spawn(move || { let mut b = Vec::new(); let _ = o.take(cap).read_to_end(&mut b); b }));
        let t_err = child.stderr.take().map(|e| std::thread::spawn(move || { let mut b = Vec::new(); let _ = e.take(cap).read_to_end(&mut b); b }));

        let wait_res = loop {
            match child.try_wait() {
                Ok(Some(st)) => break Ok(st),
                Ok(None) if cancel_bg.load(Ordering::Relaxed) || started.elapsed() >= timeout => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(ApiForgeError::Stream(format!("proxied command timed out after {}ms", timeout.as_millis())));
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(15)),
                Err(e) => { let _ = child.kill(); break Err(ApiForgeError::Workspace(format!("process wait failed: {e}"))); }
            }
        };
        let out_b = t_out.and_then(|t| t.join().ok()).unwrap_or_default();
        let err_b = t_err.and_then(|t| t.join().ok()).unwrap_or_default();
        let status = wait_res?;
        Ok(ProxiedCommandResponse {
            ok: status.success(),
            exit_code: status.code().unwrap_or(-1),
            stdout: decode_capped(&out_b),
            stderr: decode_capped(&err_b),
            duration_ms: started.elapsed().as_millis() as u64,
        })
    });

    match tokio::time::timeout(timeout + Duration::from_millis(300), handle).await {
        Ok(Ok(res)) => res,
        Ok(Err(e)) => Err(ApiForgeError::Workspace(format!("command worker failed: {e}"))),
        Err(_) => { cancel.store(true, Ordering::Relaxed); Err(ApiForgeError::Stream("proxied command timed out".into())) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_sanitized_pac_script() {
        let pac = build_pac_script(
            "127.0.0.1\"; alert(1)//",
            8888,
            &["*.internal.local".into(), "localhost".into(), "bad\";inject()".into()],
        );
        assert!(pac.contains("function FindProxyForURL(url, host)"));
        assert!(pac.contains("isPlainHostName(host)"));
        assert!(pac.contains("shExpMatch(host, \"*.internal.local\")"));
        assert!(pac.contains("PROXY 127.0.0.1:8888; DIRECT"));
        assert!(!pac.contains("alert(1)") && !pac.contains("inject()"));
    }

    #[test]
    fn splits_cli_args_with_quotes_and_rejects_malformed() {
        let parsed = split_cli_args("curl -H \"X-Test: a \\\"b\\\"\" 'https://api.example.com/v1' C:\\certs\\ca.pem")
            .expect("split");
        assert_eq!(parsed, vec!["curl", "-H", "X-Test: a \"b\"", "https://api.example.com/v1", "C:\\certs\\ca.pem"]);
        assert_eq!(split_cli_args("echo \"\"").expect("empty quoted"), vec!["echo", ""]);
        assert!(split_cli_args("   ").is_err());
        assert!(split_cli_args("curl \"unterminated").is_err());
        assert!(split_cli_args("curl a\nwhoami").is_err());
    }
}
