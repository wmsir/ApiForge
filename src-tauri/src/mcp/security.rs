use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::models::EnvVariable;
use crate::net::redact::REDACTED_VALUE;

pub use crate::mcp::ssrf::{
    is_blocked_metadata_ip, is_loopback_ip, validate_execute_target_url,
    validate_execute_target_url_async, validate_execute_target_url_with_ports,
};

pub const MIN_RATE_LIMIT_PER_MIN: u32 = 10;
pub const MAX_RATE_LIMIT_PER_MIN: u32 = 600;
const RATE_WINDOW: Duration = Duration::from_secs(60);

/// Generates a 256-bit OS CSPRNG hex token prefixed with `af_mcp_`.
pub fn generate_auth_token() -> String {
    format!(
        "af_mcp_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// Constant-time byte slice comparison via bitwise XOR accumulation.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    for idx in 0..a.len().max(b.len()) {
        diff |= usize::from(a.get(idx).copied().unwrap_or(0) ^ b.get(idx).copied().unwrap_or(0));
    }
    diff == 0
}

/// Strictly validates HTTP `Host` header against loopback + expected port (anti-DNS-rebinding).
pub fn validate_host_header(host: &str, expected_port: u16) -> bool {
    let trimmed = host.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower == format!("127.0.0.1:{expected_port}")
        || lower == format!("localhost:{expected_port}")
        || lower == format!("[::1]:{expected_port}")
    {
        return true;
    }
    expected_port == 80 && matches!(lower.as_str(), "127.0.0.1" | "localhost" | "[::1]")
}

/// Validates HTTP `Origin` header: absent is allowed (non-browser MCP clients),
/// present must strictly be a local loopback or desktop app origin.
pub fn validate_origin_header(origin: Option<&str>) -> bool {
    let Some(raw) = origin else { return true };
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("null")
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return false;
    }
    let Some((scheme_raw, rest)) = trimmed.split_once("://") else {
        return false;
    };
    if rest.contains(['/', '?', '#', '@']) {
        return false;
    }
    let Ok(parsed) = url::Url::parse(trimmed) else { return false };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    match scheme_raw.to_ascii_lowercase().as_str() {
        "http" => matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "tauri.localhost"),
        "https" => host == "tauri.localhost" && parsed.port().is_none(),
        "tauri" => host == "localhost" && parsed.port().is_none(),
        _ => false,
    }
}

/// Extracts Bearer token from HTTP headers (case-insensitive header and scheme).
pub fn extract_bearer_token(headers: &[(String, String)]) -> Option<&str> {
    let raw = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("authorization"))
        .map(|(_, v)| v.trim())?;
    let (scheme, token) = raw.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let trimmed = token.trim();
    (!trimmed.is_empty()).then_some(trimmed)
}

/// Thread-safe 60-second sliding window rate limiter.
pub struct SlidingWindowRateLimiter {
    timestamps: Mutex<VecDeque<Instant>>,
    max_per_min: AtomicU32,
}

impl SlidingWindowRateLimiter {
    pub fn new(max_requests_per_min: u32) -> Self {
        Self {
            timestamps: Mutex::new(VecDeque::new()),
            max_per_min: AtomicU32::new(
                max_requests_per_min.clamp(MIN_RATE_LIMIT_PER_MIN, MAX_RATE_LIMIT_PER_MIN),
            ),
        }
    }

    pub fn set_limit(&self, max_requests_per_min: u32) {
        self.max_per_min.store(
            max_requests_per_min.clamp(MIN_RATE_LIMIT_PER_MIN, MAX_RATE_LIMIT_PER_MIN),
            Ordering::SeqCst,
        );
    }

    pub fn allow(&self) -> bool {
        let limit = self.max_per_min.load(Ordering::SeqCst) as usize;
        let now = Instant::now();
        let Ok(mut queue) = self.timestamps.lock() else { return false };
        while let Some(&front) = queue.front() {
            if now.duration_since(front) >= RATE_WINDOW {
                queue.pop_front();
            } else {
                break;
            }
        }
        if queue.len() >= limit {
            return false;
        }
        queue.push_back(now);
        true
    }
}

/// UTF-8 char-boundary safe truncation capped at `max_bytes`.
pub fn truncate_utf8_bytes(input: &str, max_bytes: usize) -> (String, bool) {
    if input.len() <= max_bytes {
        return (input.to_string(), false);
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    (input[..end].to_string(), true)
}

/// Redacts EVERY `secret: true` env variable value (enabled or disabled) longest-first.
pub fn scrub_all_env_secrets(input: &str, env_vars: &[EnvVariable]) -> String {
    let mut secrets: Vec<&str> = env_vars
        .iter()
        .filter(|v| v.secret && !v.value.is_empty())
        .map(|v| v.value.as_str())
        .collect();
    if secrets.is_empty() {
        return input.to_string();
    }
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    secrets.dedup();
    let mut out = input.to_string();
    for secret in secrets {
        out = out.replace(secret, REDACTED_VALUE);
    }
    out
}

#[cfg(test)]
#[path = "security_tests.rs"]
mod tests;
