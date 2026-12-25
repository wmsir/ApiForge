/// Resolves the local client process name owning an established loopback TCP peer port.
/// Never panics; returns an empty string when unknown, unsupported, or from a remote LAN host.
pub fn lookup_client_process(local_peer_port: u16) -> String {
    if local_peer_port == 0 {
        return String::new();
    }
    lookup_client_process_platform(local_peer_port)
}

#[cfg(target_os = "windows")]
fn lookup_client_process_platform(local_peer_port: u16) -> String {
    use std::collections::HashMap;
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CACHE_TTL: Duration = Duration::from_secs(2);
    const MIN_REFRESH_INTERVAL: Duration = Duration::from_millis(150);

    #[derive(Default)]
    struct WinProcCache {
        netstat_at: Option<Instant>,
        port_to_pid: HashMap<u16, u32>,
        pid_to_name: HashMap<u32, (String, Instant)>,
    }

    static CACHE: OnceLock<Mutex<WinProcCache>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(WinProcCache::default()));

    let mut pid = None;
    let mut should_refresh_netstat = false;
    if let Ok(guard) = cache.lock() {
        if guard.netstat_at.is_some_and(|t| t.elapsed() < CACHE_TTL) {
            pid = guard.port_to_pid.get(&local_peer_port).copied();
        }
        if pid.is_none() {
            should_refresh_netstat = guard
                .netstat_at
                .is_none_or(|t| t.elapsed() >= MIN_REFRESH_INTERVAL);
        }
    }

    if pid.is_none() && should_refresh_netstat {
        let out = Command::new("netstat")
            .args(["-ano", "-p", "tcp"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        if let Ok(output) = out {
            let text = String::from_utf8_lossy(&output.stdout);
            let parsed = parse_netstat_loopback_map(&text);
            pid = parsed.get(&local_peer_port).copied();
            if let Ok(mut guard) = cache.lock() {
                guard.port_to_pid = parsed;
                guard.netstat_at = Some(Instant::now());
            }
        }
    }

    let Some(target_pid) = pid else {
        return String::new();
    };

    let cached_name = cache.lock().ok().and_then(|guard| {
        guard
            .pid_to_name
            .get(&target_pid)
            .filter(|(_, ts)| ts.elapsed() < CACHE_TTL)
            .map(|(name, _)| name.clone())
    });
    if let Some(name) = cached_name {
        return name;
    }

    let filter = format!("PID eq {target_pid}");
    let out = Command::new("tasklist")
        .args(["/FI", &filter, "/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let resolved = out
        .ok()
        .and_then(|o| parse_tasklist_csv_name(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_default();

    if let Ok(mut guard) = cache.lock() {
        if guard.pid_to_name.len() >= 256 {
            guard.pid_to_name.retain(|_, (_, ts)| ts.elapsed() < CACHE_TTL);
        }
        guard
            .pid_to_name
            .insert(target_pid, (resolved.clone(), Instant::now()));
    }
    resolved
}

#[cfg(any(test, target_os = "windows"))]
fn parse_netstat_loopback_map(output: &str) -> std::collections::HashMap<u16, u32> {
    let mut map = std::collections::HashMap::new();
    for line in output.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 || !cols[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        let Some(p_str) = cols[1]
            .strip_prefix("127.0.0.1:")
            .or_else(|| cols[1].strip_prefix("[::1]:"))
        else {
            continue;
        };
        let Some(&pid_str) = cols.last() else {
            continue;
        };
        let (Ok(port), Ok(pid)) = (p_str.parse::<u16>(), pid_str.parse::<u32>()) else {
            continue;
        };
        if port > 0 && pid > 0 {
            map.insert(port, pid);
        }
    }
    map
}

#[cfg(any(test, target_os = "windows"))]
fn parse_tasklist_csv_name(output: &str) -> Option<String> {
    for raw in output.lines() {
        let line = raw.trim();
        let Some(rest) = line.strip_prefix('"') else {
            continue;
        };
        let Some((image_name, _)) = rest.split_once("\",\"") else {
            continue;
        };
        let clean = image_name.trim();
        if !clean.is_empty() {
            return Some(clean.to_string());
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn lookup_client_process_platform(local_peer_port: u16) -> String {
    use std::process::Command;
    let port_filter = format!("-iTCP:{local_peer_port}");
    let Ok(out) = Command::new("lsof")
        .args(["-nP", &port_filter, "-sTCP:ESTABLISHED", "-F", "c"])
        .output()
    else {
        return String::new();
    };
    parse_lsof_command(&String::from_utf8_lossy(&out.stdout), std::process::id()).unwrap_or_default()
}

#[cfg(any(test, target_os = "macos"))]
fn parse_lsof_command(output: &str, self_pid: u32) -> Option<String> {
    let mut current_pid: Option<u32> = None;
    for raw in output.lines() {
        let line = raw.trim();
        if let Some(pid_str) = line.strip_prefix('p') {
            current_pid = pid_str.parse::<u32>().ok();
        } else if let Some(cmd) = line.strip_prefix('c') {
            if current_pid == Some(self_pid) {
                continue;
            }
            let clean = cmd.replace("\\x20", " ").trim().to_string();
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    None
}

#[cfg(all(target_os = "linux", not(target_env = "ohos")))]
fn lookup_client_process_platform(local_peer_port: u16) -> String {
    let inode = std::fs::read_to_string("/proc/net/tcp")
        .ok()
        .and_then(|raw| parse_proc_net_tcp_inode(&raw, local_peer_port))
        .or_else(|| {
            std::fs::read_to_string("/proc/net/tcp6")
                .ok()
                .and_then(|raw| parse_proc_net_tcp_inode(&raw, local_peer_port))
        });
    let Some(target_inode) = inode else {
        return String::new();
    };
    let needle = format!("socket:[{target_inode}]");
    let Ok(proc_dir) = std::fs::read_dir("/proc") else {
        return String::new();
    };
    for entry in proc_dir.flatten() {
        let file_name = entry.file_name();
        let Some(pid_str) = file_name.to_str() else {
            continue;
        };
        if !pid_str.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let Ok(fds) = std::fs::read_dir(entry.path().join("fd")) else {
            continue;
        };
        let matched = fds.flatten().any(|fd| {
            std::fs::read_link(fd.path()).is_ok_and(|p| p.to_str() == Some(needle.as_str()))
        });
        if !matched {
            continue;
        }
        if let Ok(comm) = std::fs::read_to_string(entry.path().join("comm")) {
            return comm.trim().to_string();
        }
    }
    String::new()
}

#[cfg(any(test, all(target_os = "linux", not(target_env = "ohos"))))]
fn parse_hex_port(addr_hex: &str) -> Option<u16> {
    let (_, port_hex) = addr_hex.trim().split_once(':')?;
    u16::from_str_radix(port_hex, 16).ok()
}

#[cfg(any(test, all(target_os = "linux", not(target_env = "ohos"))))]
fn parse_proc_net_tcp_inode(content: &str, local_port: u16) -> Option<u64> {
    for line in content.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 10 {
            continue;
        }
        let Some((ip_hex, _)) = cols[1].split_once(':') else {
            continue;
        };
        let is_loopback = ip_hex.eq_ignore_ascii_case("0100007F")
            || ip_hex.eq_ignore_ascii_case("7F000001")
            || ip_hex.eq_ignore_ascii_case("00000000000000000000000001000000")
            || ip_hex.eq_ignore_ascii_case("00000000000000000000000000000001")
            || ip_hex.eq_ignore_ascii_case("0000000000000000FFFF00000100007F");
        if !is_loopback || parse_hex_port(cols[1]) != Some(local_port) {
            continue;
        }
        if let Some(inode) = cols[9].parse::<u64>().ok().filter(|&n| n > 0) {
            return Some(inode);
        }
    }
    None
}

#[cfg(not(any(
    target_os = "windows",
    target_os = "macos",
    all(target_os = "linux", not(target_env = "ohos"))
)))]
fn lookup_client_process_platform(_local_peer_port: u16) -> String {
    String::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hex_port_and_proc_net_tcp_inode() {
        assert_eq!(parse_hex_port("0100007F:D431"), Some(54321));
        assert_eq!(parse_hex_port("0100007F:01BB"), Some(443));
        assert_eq!(parse_hex_port("invalid"), None);

        let sample = "\
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: C0A8010A:D431 0100007F:22C3 01 00000000:00000000 00:00000000 00000000  1000        0 111111 1
   1: 0100007F:D431 0100007F:22C3 01 00000000:00000000 00:00000000 00000000  1000        0 987654 1
";
        assert_eq!(parse_proc_net_tcp_inode(sample, 54321), Some(987654));
        assert_eq!(parse_proc_net_tcp_inode(sample, 9999), None);
    }

    #[test]
    fn parses_windows_netstat_and_tasklist_csv() {
        let netstat = "\
Active Connections
  Proto  Local Address          Foreign Address        State           PID
  TCP    127.0.0.1:51234        127.0.0.1:8899         ESTABLISHED     4321
  TCP    [::1]:51235            [::1]:8899             ESTABLISHED     8765
  TCP    192.168.1.9:51236      192.168.1.9:8899       ESTABLISHED     9999
";
        let map = parse_netstat_loopback_map(netstat);
        assert_eq!(map.get(&51234), Some(&4321));
        assert_eq!(map.get(&51235), Some(&8765));
        assert_eq!(map.get(&51236), None);

        let csv = "\"chrome.exe\",\"4321\",\"Console\",\"1\",\"120,000 K\"\r\n";
        assert_eq!(parse_tasklist_csv_name(csv).as_deref(), Some("chrome.exe"));
        assert_eq!(parse_tasklist_csv_name("INFO: No tasks are running."), None);
    }

    #[test]
    fn parses_macos_lsof_skipping_self() {
        let lsof = "p100\ncapiforge\np200\ncGoogle\\x20Chrome\n";
        assert_eq!(parse_lsof_command(lsof, 100).as_deref(), Some("Google Chrome"));
    }
}
