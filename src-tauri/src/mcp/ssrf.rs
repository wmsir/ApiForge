use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

const DNS_CHECK_TIMEOUT: Duration = Duration::from_secs(2);

const BLOCKED_METADATA_HOSTS: &[&str] = &[
    "metadata.google.internal",
    "metadata.goog",
    "metadata",
    "instance-data",
    "instance-data.ec2.internal",
    "metadata.azure.com",
    "metadata.tencentyun.com",
];

fn ipv6_embedded_ipv4(v6: Ipv6Addr) -> Option<Ipv4Addr> {
    let seg = v6.segments();
    let is_mapped = seg[0..5] == [0, 0, 0, 0, 0] && seg[5] == 0xffff;
    let is_compat = seg[0..6] == [0, 0, 0, 0, 0, 0] && !(seg[6] == 0 && seg[7] <= 1);
    if is_mapped || is_compat {
        let [a, b] = seg[6].to_be_bytes();
        let [c, d] = seg[7].to_be_bytes();
        Some(Ipv4Addr::new(a, b, c, d))
    } else {
        None
    }
}

pub fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || ipv6_embedded_ipv4(v6).map(|v4| v4.is_loopback()).unwrap_or(false)
        }
    }
}

pub fn is_local_bind_ip(ip: IpAddr) -> bool {
    if is_loopback_ip(ip) {
        return true;
    }
    match ip {
        IpAddr::V4(v4) => v4.is_unspecified(),
        IpAddr::V6(v6) => {
            v6.is_unspecified()
                || ipv6_embedded_ipv4(v6).map(|v4| v4.is_unspecified()).unwrap_or(false)
        }
    }
}

/// Returns true if an IP belongs to cloud metadata, link-local, or IPv6 transition bypass ranges.
pub fn is_blocked_metadata_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_link_local() || v4 == Ipv4Addr::new(100, 100, 100, 200) || v4.is_unspecified()
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = ipv6_embedded_ipv4(v6) {
                return is_blocked_metadata_ip(IpAddr::V4(v4));
            }
            let seg = v6.segments();
            let is_link_local = (seg[0] & 0xffc0) == 0xfe80;
            let is_aws_imds_v6 = v6 == Ipv6Addr::new(0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254);
            let is_nat64_wk = seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2..6] == [0, 0, 0, 0];
            let is_nat64_local = seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2] == 0x0001;
            let is_6to4 = seg[0] == 0x2002;
            let is_teredo = seg[0] == 0x2001 && seg[1] == 0x0000;
            is_link_local
                || is_aws_imds_v6
                || is_nat64_wk
                || is_nat64_local
                || is_6to4
                || is_teredo
                || v6.is_unspecified()
        }
    }
}

fn normalize_host(host: &str) -> String {
    host.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

fn is_blocked_metadata_hostname(host: &str) -> bool {
    let norm = normalize_host(host);
    BLOCKED_METADATA_HOSTS.iter().any(|&b| {
        norm == b
            || (norm.len() > b.len()
                && norm.ends_with(b)
                && norm.as_bytes()[norm.len() - b.len() - 1] == b'.')
    })
}

fn host_matches_allowlist(host: &str, effective_port: u16, allowed_hosts: &[String]) -> bool {
    let active: Vec<&str> = allowed_hosts
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if active.is_empty() {
        return true;
    }
    let norm = normalize_host(host);
    let with_port = if norm.contains(':') {
        format!("[{norm}]:{effective_port}")
    } else {
        format!("{norm}:{effective_port}")
    };
    for raw_pat in active {
        let pat = raw_pat.trim_end_matches('.').to_ascii_lowercase();
        if let Some(suffix) = pat.strip_prefix("*.") {
            if !suffix.is_empty()
                && norm.len() > suffix.len()
                && norm.ends_with(suffix)
                && norm.as_bytes()[norm.len() - suffix.len() - 1] == b'.'
            {
                return true;
            }
            continue;
        }
        if norm == normalize_host(&pat) || with_port == pat {
            return true;
        }
    }
    false
}

/// Validates target URL against scheme, SSRF metadata rules, and allowlist.
pub fn validate_execute_target_url(
    raw_url: &str,
    allowed_hosts: &[String],
    block_private_metadata: bool,
) -> Result<(), String> {
    validate_execute_target_url_with_ports(raw_url, allowed_hosts, block_private_metadata, &[])
}

/// Validates target URL additionally blocking loopback requests to internal local ports.
pub fn validate_execute_target_url_with_ports(
    raw_url: &str,
    allowed_hosts: &[String],
    block_private_metadata: bool,
    blocked_local_ports: &[u16],
) -> Result<(), String> {
    let parsed = url::Url::parse(raw_url.trim()).map_err(|e| format!("invalid target URL: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!("disallowed URL scheme: {}", parsed.scheme()));
    }
    let host_str = parsed
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| "target URL is missing host".to_string())?;
    let effective_port = parsed.port_or_known_default().unwrap_or(80);

    match parsed.host() {
        Some(url::Host::Ipv4(v4)) => {
            let ip = IpAddr::V4(v4);
            if block_private_metadata && is_blocked_metadata_ip(ip) {
                return Err(format!("cloud metadata / link-local IP blocked: {v4}"));
            }
            if is_local_bind_ip(ip) && blocked_local_ports.contains(&effective_port) {
                return Err(format!("blocked internal local service port: {effective_port}"));
            }
        }
        Some(url::Host::Ipv6(v6)) => {
            let ip = IpAddr::V6(v6);
            if block_private_metadata && is_blocked_metadata_ip(ip) {
                return Err(format!("cloud metadata / link-local IPv6 blocked: {v6}"));
            }
            if is_local_bind_ip(ip) && blocked_local_ports.contains(&effective_port) {
                return Err(format!("blocked internal local service port: {effective_port}"));
            }
        }
        Some(url::Host::Domain(domain)) => {
            let norm = normalize_host(domain);
            if block_private_metadata && is_blocked_metadata_hostname(&norm) {
                return Err(format!("cloud metadata host blocked: {domain}"));
            }
            if (norm == "localhost" || norm.ends_with(".localhost"))
                && blocked_local_ports.contains(&effective_port)
            {
                return Err(format!("blocked internal local service port: {effective_port}"));
            }
            if let Ok(ip) = norm.parse::<IpAddr>() {
                if block_private_metadata && is_blocked_metadata_ip(ip) {
                    return Err(format!("cloud metadata IP blocked: {ip}"));
                }
                if is_local_bind_ip(ip) && blocked_local_ports.contains(&effective_port) {
                    return Err(format!("blocked internal local service port: {effective_port}"));
                }
            }
        }
        None => return Err("target URL is missing host".to_string()),
    }

    if !host_matches_allowlist(host_str, effective_port, allowed_hosts) {
        return Err(format!("target host not in allowed_hosts: {host_str}"));
    }
    Ok(())
}

/// Fail-closed async DNS SSRF validation returning validated `SocketAddr`s for DNS pinning.
pub async fn validate_execute_target_url_async(
    raw_url: &str,
    allowed_hosts: &[String],
    block_private_metadata: bool,
    blocked_local_ports: &[u16],
) -> Result<Vec<SocketAddr>, String> {
    validate_execute_target_url_with_ports(
        raw_url,
        allowed_hosts,
        block_private_metadata,
        blocked_local_ports,
    )?;
    let parsed = url::Url::parse(raw_url.trim()).map_err(|e| format!("invalid target URL: {e}"))?;
    let port = parsed.port_or_known_default().unwrap_or(80);

    match parsed.host() {
        Some(url::Host::Ipv4(v4)) => Ok(vec![SocketAddr::new(IpAddr::V4(v4), port)]),
        Some(url::Host::Ipv6(v6)) => Ok(vec![SocketAddr::new(IpAddr::V6(v6), port)]),
        Some(url::Host::Domain(domain)) => {
            let resolved = tokio::time::timeout(
                DNS_CHECK_TIMEOUT,
                tokio::net::lookup_host((domain, port)),
            )
            .await
            .map_err(|_| format!("DNS lookup timed out for {domain}"))?
            .map_err(|e| format!("DNS lookup failed for {domain}: {e}"))?;

            let addrs: Vec<SocketAddr> = resolved.collect();
            if addrs.is_empty() {
                return Err(format!("DNS lookup returned no addresses for {domain}"));
            }
            for addr in &addrs {
                if block_private_metadata && is_blocked_metadata_ip(addr.ip()) {
                    return Err(format!("domain {domain} resolved to blocked IP {}", addr.ip()));
                }
                if is_local_bind_ip(addr.ip()) && blocked_local_ports.contains(&addr.port()) {
                    return Err(format!(
                        "domain {domain} resolved to blocked local service port {}",
                        addr.port()
                    ));
                }
            }
            Ok(addrs)
        }
        None => Err("target URL is missing host".to_string()),
    }
}
