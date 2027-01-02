use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

const DEFAULT_TUN_LISTEN_PORT: u16 = 18899;

fn default_tun_port() -> u16 {
    DEFAULT_TUN_LISTEN_PORT
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TunRouteApplyRequest {
    #[serde(default = "default_tun_port")]
    pub listen_port: u16,
    #[serde(default)]
    pub include_processes: Vec<String>,
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TunRouteStatus {
    pub active: bool,
    pub platform: String,
    pub listen_port: u16,
    pub dry_run: bool,
    pub applied_commands: Vec<String>,
    pub rollback_commands: Vec<String>,
    pub output: String,
    pub warning: Option<String>,
}

#[derive(Debug, Clone)]
struct RouteStep {
    program: String,
    args: Vec<String>,
    stdin_payload: Option<String>,
}

impl RouteStep {
    fn new(program: &str, args: &[&str], stdin_payload: Option<String>) -> Self {
        Self { program: program.to_string(), args: args.iter().map(|s| (*s).to_string()).collect(), stdin_payload }
    }

    fn display_command(&self) -> String {
        let base = if self.args.is_empty() { self.program.clone() } else { format!("{} {}", self.program, self.args.join(" ")) };
        match &self.stdin_payload {
            Some(payload) => format!("{base} << '{}'", payload.trim().replace('\n', "; ")),
            None => base,
        }
    }
}

struct GuardState {
    active: bool,
    listen_port: u16,
    dry_run: bool,
    applied_commands: Vec<String>,
    rollback_commands: Vec<String>,
    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    rollback_specs: Vec<RouteStep>,
    output: String,
    warning: Option<String>,
}

impl Default for GuardState {
    fn default() -> Self {
        Self {
            active: false, listen_port: DEFAULT_TUN_LISTEN_PORT, dry_run: true,
            applied_commands: Vec::new(), rollback_commands: Vec::new(),
            #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
            rollback_specs: Vec::new(),
            output: String::new(), warning: None,
        }
    }
}

#[derive(Default)]
pub struct TunRouteGuard {
    state: Mutex<GuardState>,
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

fn sanitize_processes(processes: &[String]) -> Vec<String> {
    processes
        .iter()
        .map(|p| p.trim().chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')).collect::<String>())
        .filter(|p| !p.is_empty())
        .collect()
}

fn build_route_steps(platform: &str, listen_port: u16) -> (Vec<RouteStep>, Vec<RouteStep>) {
    let port_str = listen_port.to_string();
    match platform {
        "windows" => {
            let cp = format!("connectport={port_str}");
            (
                vec![
                    RouteStep::new("netsh", &["interface", "portproxy", "add", "v4tov4", "listenaddress=127.0.0.1", "listenport=443", "connectaddress=127.0.0.1", &cp], None),
                    RouteStep::new("netsh", &["interface", "portproxy", "add", "v4tov4", "listenaddress=127.0.0.1", "listenport=80", "connectaddress=127.0.0.1", &cp], None),
                ],
                vec![
                    RouteStep::new("netsh", &["interface", "portproxy", "delete", "v4tov4", "listenaddress=127.0.0.1", "listenport=443"], None),
                    RouteStep::new("netsh", &["interface", "portproxy", "delete", "v4tov4", "listenaddress=127.0.0.1", "listenport=80"], None),
                ],
            )
        }
        "macos" => {
            let rules = format!("rdr pass on lo0 inet proto tcp from any to any port 443 -> 127.0.0.1 port {port_str}\nrdr pass on lo0 inet proto tcp from any to any port 80 -> 127.0.0.1 port {port_str}\n");
            (
                vec![RouteStep::new("pfctl", &["-a", "com.apiforge.transparent", "-f", "-"], Some(rules)), RouteStep::new("pfctl", &["-e"], None)],
                vec![RouteStep::new("pfctl", &["-a", "com.apiforge.transparent", "-F", "all"], None)],
            )
        }
        "linux" => (
            vec![
                RouteStep::new("iptables", &["-t", "nat", "-A", "OUTPUT", "-o", "lo", "-j", "RETURN"], None),
                RouteStep::new("iptables", &["-t", "nat", "-A", "OUTPUT", "-p", "tcp", "--dport", "443", "-j", "REDIRECT", "--to-ports", &port_str], None),
                RouteStep::new("iptables", &["-t", "nat", "-A", "OUTPUT", "-p", "tcp", "--dport", "80", "-j", "REDIRECT", "--to-ports", &port_str], None),
            ],
            vec![
                RouteStep::new("iptables", &["-t", "nat", "-D", "OUTPUT", "-p", "tcp", "--dport", "443", "-j", "REDIRECT", "--to-ports", &port_str], None),
                RouteStep::new("iptables", &["-t", "nat", "-D", "OUTPUT", "-p", "tcp", "--dport", "80", "-j", "REDIRECT", "--to-ports", &port_str], None),
                RouteStep::new("iptables", &["-t", "nat", "-D", "OUTPUT", "-o", "lo", "-j", "RETURN"], None),
            ],
        ),
        _ => (Vec::new(), Vec::new()),
    }
}

/// Builds human-readable apply and rollback route commands for a given platform and port.
pub fn build_platform_route_plan(platform: &str, listen_port: u16) -> (Vec<String>, Vec<String>) {
    let (apply_steps, rollback_steps) = build_route_steps(platform, listen_port);
    if apply_steps.is_empty() {
        return (
            vec![format!("# Platform ({platform}): configure Wi-Fi HTTP proxy or VPN profile on port {listen_port}")],
            vec![format!("# Platform ({platform}): disable Wi-Fi HTTP proxy or VPN profile")],
        );
    }
    (apply_steps.iter().map(RouteStep::display_command).collect(), rollback_steps.iter().map(RouteStep::display_command).collect())
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
fn execute_route_step(step: &RouteStep) -> Result<String, String> {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let mut cmd = Command::new(&step.program);
    cmd.args(&step.args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let output = if let Some(payload) = &step.stdin_payload {
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| format!("failed to spawn {}: {e}", step.program))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(payload.as_bytes()).map_err(|e| format!("stdin write failed for {}: {e}", step.program))?;
        }
        child.wait_with_output().map_err(|e| format!("failed waiting for {}: {e}", step.program))?
    } else {
        cmd.output().map_err(|e| format!("failed to execute {}: {e}", step.program))?
    };

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if output.status.success() {
        Ok(if stdout.is_empty() { stderr } else { stdout })
    } else {
        let detail = if !stderr.is_empty() { stderr } else if !stdout.is_empty() { stdout } else { format!("exit {}", output.status) };
        Err(format!("{} failed: {detail}", step.program))
    }
}

fn snapshot_status(state: &GuardState) -> TunRouteStatus {
    TunRouteStatus {
        active: state.active, platform: current_platform_name().to_string(),
        listen_port: state.listen_port, dry_run: state.dry_run,
        applied_commands: state.applied_commands.clone(), rollback_commands: state.rollback_commands.clone(),
        output: state.output.clone(), warning: state.warning.clone(),
    }
}

impl TunRouteGuard {
    pub fn status(&self) -> TunRouteStatus {
        self.state.lock().map(|g| snapshot_status(&g)).unwrap_or_else(|_| snapshot_status(&GuardState::default()))
    }

    pub fn apply(&self, req: TunRouteApplyRequest) -> Result<TunRouteStatus, ApiForgeError> {
        #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
        { self.apply_with_runner(req, execute_route_step) }
        #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
        { self.apply_preview_only(req, Some("Automatic OS routing is desktop-only; configure Wi-Fi HTTP proxy or VPN profile instead.".into())) }
    }

    pub fn rollback(&self) -> TunRouteStatus {
        #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
        { self.rollback_with_runner(execute_route_step) }
        #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
        {
            if let Ok(mut g) = self.state.lock() {
                g.active = false;
                g.output = "No active OS routes to roll back on this platform.".into();
                return snapshot_status(&g);
            }
            self.status()
        }
    }

    fn apply_preview_only(&self, req: TunRouteApplyRequest, extra_warning: Option<String>) -> Result<TunRouteStatus, ApiForgeError> {
        if req.listen_port == 0 {
            return Err(ApiForgeError::InvalidInput("listenPort must be between 1 and 65535".into()));
        }
        let platform = current_platform_name();
        let (applied_commands, rollback_commands) = build_platform_route_plan(platform, req.listen_port);
        let procs = sanitize_processes(&req.include_processes);
        let mut output = format!("Dry-run preview generated for {platform} (port {}); no OS routes were modified.", req.listen_port);
        if !procs.is_empty() { output.push_str(&format!(" Process filter: {}.", procs.join(", "))); }
        if let Ok(mut g) = self.state.lock() {
            g.active = false; g.listen_port = req.listen_port; g.dry_run = true;
            g.applied_commands = applied_commands; g.rollback_commands = rollback_commands;
            #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
            g.rollback_specs.clear();
            g.output = output; g.warning = extra_warning;
            return Ok(snapshot_status(&g));
        }
        Ok(self.status())
    }

    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    fn apply_with_runner<F>(&self, req: TunRouteApplyRequest, runner: F) -> Result<TunRouteStatus, ApiForgeError>
    where
        F: Fn(&RouteStep) -> Result<String, String>,
    {
        if req.listen_port == 0 { return Err(ApiForgeError::InvalidInput("listenPort must be between 1 and 65535".into())); }
        if req.dry_run { return self.apply_preview_only(req, None); }
        let was_active = self.state.lock().is_ok_and(|g| g.active && !g.dry_run);
        if was_active { let _ = self.rollback_with_runner(&runner); }

        let platform = current_platform_name();
        let (apply_steps, rollback_steps) = build_route_steps(platform, req.listen_port);
        let (applied_commands, rollback_commands) = build_platform_route_plan(platform, req.listen_port);
        if apply_steps.is_empty() {
            return self.apply_preview_only(req, Some("OS route automation is unavailable on this platform.".into()));
        }

        let (mut logs, mut failed_err, mut applied_count) = (Vec::new(), None, 0usize);
        for step in &apply_steps {
            match runner(step) {
                Ok(out) => { applied_count += 1; if !out.is_empty() { logs.push(out); } }
                Err(err) => { failed_err = Some(err); break; }
            }
        }
        let procs = sanitize_processes(&req.include_processes);
        if let Some(err) = failed_err {
            if applied_count > 0 { for rb in &rollback_steps { let _ = runner(rb); } }
            if let Ok(mut g) = self.state.lock() {
                g.active = false; g.listen_port = req.listen_port; g.dry_run = false;
                g.applied_commands = applied_commands; g.rollback_commands = rollback_commands;
                g.rollback_specs.clear(); g.output = logs.join("\n");
                g.warning = Some(format!("Route apply failed and was rolled back (Administrator/root privileges may be required): {err}"));
                return Ok(snapshot_status(&g));
            }
            return Ok(self.status());
        }

        let warning = (!procs.is_empty()).then(|| format!("OS routes redirect TCP 80/443; process filter ({}) is applied inside the transparent listener.", procs.join(", ")));
        let output = if logs.is_empty() { format!("Applied {} OS route command(s) for port {}.", apply_steps.len(), req.listen_port) } else { logs.join("\n") };
        if let Ok(mut g) = self.state.lock() {
            g.active = true; g.listen_port = req.listen_port; g.dry_run = false;
            g.applied_commands = applied_commands; g.rollback_commands = rollback_commands;
            g.rollback_specs = rollback_steps; g.output = output; g.warning = warning;
            return Ok(snapshot_status(&g));
        }
        Ok(self.status())
    }

    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    fn rollback_with_runner<F>(&self, runner: F) -> TunRouteStatus
    where
        F: Fn(&RouteStep) -> Result<String, String>,
    {
        let pending = self.state.lock().ok().and_then(|mut g| {
            let active = g.active && !g.dry_run;
            g.active = false;
            if active { Some(std::mem::take(&mut g.rollback_specs)) } else { g.rollback_specs.clear(); None }
        });
        let Some(steps) = pending else {
            if let Ok(mut g) = self.state.lock() {
                g.output = "No active OS routes to roll back.".into();
                return snapshot_status(&g);
            }
            return self.status();
        };
        let (mut logs, mut errors) = (Vec::new(), Vec::new());
        for step in &steps {
            match runner(step) {
                Ok(out) => if !out.is_empty() { logs.push(out); },
                Err(err) => errors.push(err),
            }
        }
        if let Ok(mut g) = self.state.lock() {
            g.active = false;
            g.output = if logs.is_empty() { format!("Rolled back {} OS route command(s).", steps.len()) } else { logs.join("\n") };
            g.warning = (!errors.is_empty()).then(|| errors.join("; "));
            return snapshot_status(&g);
        }
        self.status()
    }
}

impl Drop for TunRouteGuard {
    fn drop(&mut self) {
        let should_rollback = self.state.lock().is_ok_and(|g| g.active && !g.dry_run);
        if should_rollback {
            let _ = self.rollback();
        }
    }
}

#[cfg(test)]
#[path = "tun_route_guard_tests.rs"]
mod tests;
