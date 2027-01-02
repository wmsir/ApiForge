use std::net::{IpAddr, SocketAddr};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DnsHostRule {
    #[serde(default)]
    pub id: String,
    pub pattern: String,
    pub target_ip: String,
    #[serde(default)]
    pub port_override: Option<u16>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub comment: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DnsResolvePreview {
    pub host: String,
    pub port: u16,
    pub matched: bool,
    #[serde(default)]
    pub resolved_ip: Option<String>,
    pub resolved_port: u16,
    #[serde(default)]
    pub matched_rule_id: Option<String>,
    #[serde(default)]
    pub pattern: Option<String>,
}

#[derive(Default)]
pub struct DnsHostManager {
    rules: Mutex<Vec<DnsHostRule>>,
}

fn normalize_host(raw: &str) -> String {
    raw.trim().trim_end_matches('.').to_ascii_lowercase()
}

fn sanitize_single_line(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !matches!(c, '\r' | '\n' | '\0'))
        .collect::<String>()
        .trim()
        .to_string()
}

fn normalize_target_ip(raw: &str) -> String {
    sanitize_single_line(raw)
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string()
}

fn normalize_rule(rule: DnsHostRule) -> Option<DnsHostRule> {
    let pattern = normalize_host(&rule.pattern);
    let target_ip = normalize_target_ip(&rule.target_ip);
    if pattern.is_empty() || target_ip.is_empty() {
        return None;
    }
    let id = sanitize_single_line(&rule.id);
    let final_id = if id.is_empty() {
        format!("dns-{}", Uuid::new_v4())
    } else {
        id
    };
    Some(DnsHostRule {
        id: final_id,
        pattern,
        target_ip,
        port_override: rule.port_override.filter(|&p| p > 0),
        enabled: rule.enabled,
        comment: sanitize_single_line(&rule.comment),
    })
}

fn glob_match(pattern: &str, text: &str) -> bool {
    let pat: Vec<char> = pattern.chars().collect();
    let txt: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let (mut star_idx, mut match_idx) = (None, 0usize);

    while ti < txt.len() {
        if pi < pat.len() && (pat[pi] == '?' || pat[pi] == txt[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < pat.len() && pat[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }

    while pi < pat.len() && pat[pi] == '*' {
        pi += 1;
    }
    pi == pat.len()
}

/// Matches a hostname against an exact rule, `*.example.com` subdomain wildcard,
/// or regex-free prefix/suffix glob (`*` / `?`).
pub fn matches_host_pattern(pattern: &str, host: &str) -> bool {
    let pat = normalize_host(pattern);
    let target = normalize_host(host);
    if pat.is_empty() || target.is_empty() {
        return false;
    }
    if pat == "*" {
        return true;
    }
    if !pat.contains(['*', '?']) {
        return target == pat;
    }
    if pat
        .strip_prefix("*.")
        .is_some_and(|r| !r.is_empty() && !r.contains(['*', '?']))
    {
        let dot_suffix = &pat[1..];
        return target.len() > dot_suffix.len()
            && target.ends_with(dot_suffix)
            && !target.starts_with('.');
    }
    glob_match(&pat, &target)
}

fn is_wildcard_pattern(pattern: &str) -> bool {
    pattern.contains(['*', '?'])
}

impl DnsHostManager {
    pub fn list(&self) -> Vec<DnsHostRule> {
        self.rules.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn replace_all(&self, rules: Vec<DnsHostRule>) -> Vec<DnsHostRule> {
        let normalized: Vec<DnsHostRule> = rules.into_iter().filter_map(normalize_rule).collect();
        if let Ok(mut guard) = self.rules.lock() {
            *guard = normalized.clone();
        }
        normalized
    }

    pub fn resolve_override(&self, host: &str, port: u16) -> DnsResolvePreview {
        let clean_host = normalize_host(host);
        if clean_host.is_empty() {
            return DnsResolvePreview {
                host: clean_host,
                port,
                matched: false,
                resolved_ip: None,
                resolved_port: port,
                matched_rule_id: None,
                pattern: None,
            };
        }

        let snapshot = self.list();
        let matched_rule = snapshot
            .iter()
            .find(|r| {
                r.enabled
                    && !is_wildcard_pattern(&r.pattern)
                    && matches_host_pattern(&r.pattern, &clean_host)
            })
            .or_else(|| {
                snapshot.iter().find(|r| {
                    r.enabled
                        && is_wildcard_pattern(&r.pattern)
                        && matches_host_pattern(&r.pattern, &clean_host)
                })
            });

        match matched_rule {
            Some(rule) => DnsResolvePreview {
                host: clean_host,
                port,
                matched: true,
                resolved_ip: Some(rule.target_ip.clone()),
                resolved_port: rule.port_override.filter(|&p| p > 0).unwrap_or(port),
                matched_rule_id: Some(rule.id.clone()),
                pattern: Some(rule.pattern.clone()),
            },
            None => DnsResolvePreview {
                host: clean_host,
                port,
                matched: false,
                resolved_ip: None,
                resolved_port: port,
                matched_rule_id: None,
                pattern: None,
            },
        }
    }
}

fn parse_ip_and_optional_port(token: &str) -> Option<(String, Option<u16>)> {
    if let Ok(ip) = token.parse::<IpAddr>() {
        return Some((ip.to_string(), None));
    }
    if let Ok(sock) = token.parse::<SocketAddr>() {
        return Some((sock.ip().to_string(), (sock.port() > 0).then_some(sock.port())));
    }
    None
}

/// Parses standard `/etc/hosts` style text (with optional `ip:port` or `[ipv6]:port`
/// and inline `# comments`) into `DnsHostRule` entries.
pub fn parse_hosts_file_text(text: &str) -> Vec<DnsHostRule> {
    let mut rules = Vec::new();
    for raw_line in text.lines() {
        let (body, comment) = match raw_line.split_once('#') {
            Some((b, c)) => (b.trim(), sanitize_single_line(c)),
            None => (raw_line.trim(), String::new()),
        };
        if body.is_empty() {
            continue;
        }
        let mut tokens = body.split_whitespace();
        let Some(ip_tok) = tokens.next() else {
            continue;
        };
        let Some((target_ip, port_override)) = parse_ip_and_optional_port(ip_tok) else {
            continue;
        };
        for host_tok in tokens {
            let pattern = normalize_host(host_tok);
            if pattern.is_empty() {
                continue;
            }
            rules.push(DnsHostRule {
                id: format!("hosts-{}", rules.len() + 1),
                pattern,
                target_ip: target_ip.clone(),
                port_override,
                enabled: true,
                comment: comment.clone(),
            });
        }
    }
    rules
}

/// Exports `DnsHostRule` entries into `/etc/hosts` compatible text.
/// Disabled rules are emitted commented out with `# `.
pub fn export_hosts_file_text(rules: &[DnsHostRule]) -> String {
    let mut lines = Vec::with_capacity(rules.len());
    for rule in rules {
        let pat = normalize_host(&rule.pattern);
        let ip = normalize_target_ip(&rule.target_ip);
        if pat.is_empty() || ip.is_empty() {
            continue;
        }
        let endpoint = match rule.port_override.filter(|&p| p > 0) {
            Some(port) if ip.contains(':') => format!("[{ip}]:{port}"),
            Some(port) => format!("{ip}:{port}"),
            None => ip,
        };
        let comment = sanitize_single_line(&rule.comment);
        let prefix = if rule.enabled { "" } else { "# " };
        if comment.is_empty() {
            lines.push(format!("{prefix}{endpoint} {pat}"));
        } else {
            lines.push(format!("{prefix}{endpoint} {pat} # {comment}"));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
#[path = "proxy_dns_hosts_tests.rs"]
mod tests;
