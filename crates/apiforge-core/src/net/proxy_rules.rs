use std::path::Path;
use std::time::Duration;

use regex::RegexBuilder;

use crate::license::write_atomic;
use crate::models::KeyValueItem;
use crate::models_proxy::{
    GatewayAction, GatewayRule, MirrorRule, ProxyRulesBundle, RewriteMode, RewriteRule,
    ThrottleConfig,
};

const RULES_FILE: &str = "proxy_rules.json";
const MAX_THROTTLE_WAIT_MS: u64 = 12_000;

pub fn load_proxy_rules(config_dir: Option<&Path>) -> ProxyRulesBundle {
    config_dir
        .and_then(|dir| std::fs::read_to_string(dir.join(RULES_FILE)).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_proxy_rules(config_dir: Option<&Path>, bundle: &ProxyRulesBundle) {
    if let (Some(dir), Ok(bytes)) = (config_dir, serde_json::to_vec_pretty(bundle)) {
        let _ = write_atomic(dir, RULES_FILE, &bytes);
    }
}

/// Matches a URL or host against a wildcard (`*`, `?`) or `/regex/` pattern.
pub fn matches_pattern(pattern: &str, target: &str) -> bool {
    let pat = pattern.trim();
    if pat.is_empty() || pat == "*" { return true; }
    if let Some(inner) = pat.strip_prefix('/').and_then(|s| s.strip_suffix('/')) {
        return RegexBuilder::new(inner)
            .size_limit(256 * 1024)
            .dfa_size_limit(256 * 1024)
            .case_insensitive(true)
            .build()
            .map(|re| re.is_match(target))
            .unwrap_or(false);
    }
    wildcard_match(&pat.to_ascii_lowercase(), &target.to_ascii_lowercase())
}

fn wildcard_match(pat: &str, text: &str) -> bool {
    if !pat.contains('*') && !pat.contains('?') { return text.contains(pat); }
    let (p, t): (Vec<char>, Vec<char>) = (pat.chars().collect(), text.chars().collect());
    let (mut pi, mut ti, mut star, mut match_i) = (0usize, 0usize, None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) { pi += 1; ti += 1; }
        else if pi < p.len() && p[pi] == '*' { star = Some(pi); match_i = ti; pi += 1; }
        else if let Some(s) = star { pi = s + 1; match_i += 1; ti = match_i; }
        else { return false; }
    }
    while pi < p.len() && p[pi] == '*' { pi += 1; }
    pi == p.len()
}

pub fn method_matches(rule_method: &str, req_method: &str) -> bool {
    let m = rule_method.trim();
    m.is_empty() || m.eq_ignore_ascii_case("ALL") || m.eq_ignore_ascii_case(req_method)
}

pub fn evaluate_gateway<'a>(
    rules: &'a [GatewayRule],
    method: &str,
    url: &str,
    host: &str,
) -> Option<&'a GatewayRule> {
    for rule in rules {
        if !rule.enabled || !method_matches(&rule.method, method) {
            continue;
        }
        if matches_pattern(&rule.url_pattern, url) || matches_pattern(&rule.url_pattern, host) {
            return Some(rule);
        }
    }
    None
}

pub fn apply_mirror(rules: &[MirrorRule], full_url: &str) -> Option<(String, String)> {
    let mut parsed = url::Url::parse(full_url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    let host_port = match parsed.port() {
        Some(p) => format!("{host}:{p}"),
        None => host.clone(),
    };
    for rule in rules {
        if !rule.enabled || rule.source_host.trim().is_empty() || rule.target_host.trim().is_empty()
        {
            continue;
        }
        if !matches_pattern(&rule.source_host, &host)
            && !matches_pattern(&rule.source_host, &host_port)
        {
            continue;
        }
        let target = rule.target_host.trim();
        let (t_host, t_port) = if let Some((h, p)) = target.rsplit_once(':') {
            if let Ok(port_num) = p.parse::<u16>() {
                (h, Some(port_num))
            } else {
                (target, None)
            }
        } else {
            (target, None)
        };
        if !rule.target_scheme.trim().is_empty() {
            let _ = parsed.set_scheme(rule.target_scheme.trim());
        }
        if parsed.set_host(Some(t_host)).is_ok() {
            let _ = parsed.set_port(t_port);
            return Some((parsed.to_string(), rule.name.clone()));
        }
    }
    None
}

pub struct ShortCircuitResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub struct RequestRewriteOutcome {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub rewritten: bool,
    pub short_circuit: Option<ShortCircuitResponse>,
}

pub fn apply_request_rewrites(
    rules: &[RewriteRule],
    method: &str,
    url: String,
    mut headers: Vec<(String, String)>,
    mut body: Vec<u8>,
) -> RequestRewriteOutcome {
    let mut cur_url = url;
    let mut rewritten = false;

    for rule in rules {
        if !rule.enabled || !method_matches(&rule.method, method) {
            continue;
        }
        if !matches_pattern(&rule.url_pattern, &cur_url) {
            continue;
        }
        match rule.mode {
            RewriteMode::Redirect => {
                if !rule.target_url.trim().is_empty() {
                    cur_url = rule.target_url.trim().to_string();
                    rewritten = true;
                }
            }
            RewriteMode::ReplaceRequest => {
                headers = rule
                    .set_headers
                    .iter()
                    .filter(|h| h.enabled && !h.key.trim().is_empty())
                    .map(|h| (h.key.trim().to_string(), h.value.clone()))
                    .collect();
                body = rule.body_replacement.as_bytes().to_vec();
                rewritten = true;
            }
            RewriteMode::ReplaceResponse => {
                let mut resp_headers: Vec<(String, String)> = rule
                    .set_headers
                    .iter()
                    .filter(|h| h.enabled && !h.key.trim().is_empty())
                    .map(|h| (h.key.trim().to_string(), h.value.clone()))
                    .collect();
                if !resp_headers
                    .iter()
                    .any(|(k, _)| k.eq_ignore_ascii_case("content-type"))
                {
                    resp_headers.push(("content-type".into(), "application/json; charset=utf-8".into()));
                }
                return RequestRewriteOutcome {
                    url: cur_url,
                    headers,
                    body,
                    rewritten: true,
                    short_circuit: Some(ShortCircuitResponse {
                        status: rule.status_override.unwrap_or(200),
                        headers: resp_headers,
                        body: rule.body_replacement.as_bytes().to_vec(),
                    }),
                };
            }
            RewriteMode::ModifyRequest => {
                cur_url = mutate_url_query(&cur_url, &rule.set_query, &rule.remove_query);
                mutate_headers(&mut headers, &rule.set_headers, &rule.remove_headers);
                mutate_body(&mut body, &rule.body_find, &rule.body_replace);
                rewritten = true;
            }
            RewriteMode::ModifyResponse => {}
        }
    }

    RequestRewriteOutcome {
        url: cur_url,
        headers,
        body,
        rewritten,
        short_circuit: None,
    }
}

pub fn apply_response_rewrites(
    rules: &[RewriteRule],
    method: &str,
    url: &str,
    mut status: u16,
    mut headers: Vec<(String, String)>,
    mut body: Vec<u8>,
) -> (u16, Vec<(String, String)>, Vec<u8>, bool) {
    let mut rewritten = false;
    for rule in rules {
        if !rule.enabled || !method_matches(&rule.method, method) {
            continue;
        }
        if !matches_pattern(&rule.url_pattern, url) {
            continue;
        }
        if rule.mode == RewriteMode::ModifyResponse {
            if let Some(st) = rule.status_override {
                status = st;
            }
            mutate_headers(&mut headers, &rule.set_headers, &rule.remove_headers);
            mutate_body(&mut body, &rule.body_find, &rule.body_replace);
            rewritten = true;
        }
    }
    (status, headers, body, rewritten)
}

fn mutate_headers(headers: &mut Vec<(String, String)>, set_headers: &[KeyValueItem], remove_headers: &[String]) {
    for rm in remove_headers {
        let key = rm.trim();
        if !key.is_empty() { headers.retain(|(k, _)| !k.eq_ignore_ascii_case(key)); }
    }
    for item in set_headers {
        if !item.enabled || item.key.trim().is_empty() { continue; }
        let k = item.key.trim();
        if let Some(existing) = headers.iter_mut().find(|(ek, _)| ek.eq_ignore_ascii_case(k)) {
            existing.1 = item.value.clone();
        } else {
            headers.push((k.to_string(), item.value.clone()));
        }
    }
}

fn mutate_url_query(url_str: &str, set_query: &[KeyValueItem], remove_query: &[String]) -> String {
    if set_query.is_empty() && remove_query.is_empty() { return url_str.to_string(); }
    let Ok(mut parsed) = url::Url::parse(url_str) else { return url_str.to_string(); };
    let mut pairs: Vec<(String, String)> = parsed.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    for rm in remove_query {
        let key = rm.trim();
        if !key.is_empty() { pairs.retain(|(k, _)| k != key); }
    }
    for item in set_query {
        if !item.enabled || item.key.trim().is_empty() { continue; }
        let k = item.key.trim();
        if let Some(existing) = pairs.iter_mut().find(|(ek, _)| ek == k) { existing.1 = item.value.clone(); }
        else { pairs.push((k.to_string(), item.value.clone())); }
    }
    if pairs.is_empty() { parsed.set_query(None); }
    else {
        let mut ser = parsed.query_pairs_mut();
        ser.clear();
        for (k, v) in pairs { ser.append_pair(&k, &v); }
    }
    parsed.to_string()
}

fn mutate_body(body: &mut Vec<u8>, find: &str, replace: &str) {
    if find.is_empty() {
        return;
    }
    let text = String::from_utf8_lossy(body);
    let next = if let Some(inner) = find.strip_prefix('/').and_then(|s| s.strip_suffix('/')) {
        if let Ok(re) = RegexBuilder::new(inner)
            .size_limit(256 * 1024)
            .dfa_size_limit(256 * 1024)
            .build()
        {
            re.replace_all(&text, replace).into_owned()
        } else {
            return;
        }
    } else {
        text.replace(find, replace)
    };
    *body = next.into_bytes();
}

pub fn should_drop_packet(cfg: &ThrottleConfig) -> bool {
    if !cfg.enabled || cfg.drop_rate_pct == 0 {
        return false;
    }
    let sample = (uuid::Uuid::new_v4().as_bytes()[0] as u16 * 100) / 256;
    sample < u16::from(cfg.drop_rate_pct.min(100))
}

pub fn compute_throttle_delay_ms(cfg: &ThrottleConfig, bytes_len: usize, is_upload: bool) -> u64 {
    if !cfg.enabled {
        return 0;
    }
    let kbps = if is_upload { cfg.upload_kbps } else { cfg.download_kbps };
    let transfer_ms = if kbps > 0 && bytes_len > 0 {
        ((bytes_len as u64) * 1000) / (kbps * 1024).max(1)
    } else {
        0
    };
    let latency = if is_upload { cfg.latency_ms } else { 0 };
    latency.saturating_add(transfer_ms).min(MAX_THROTTLE_WAIT_MS)
}

pub async fn sleep_throttle(cfg: &ThrottleConfig, bytes_len: usize, is_upload: bool) {
    let ms = compute_throttle_delay_ms(cfg, bytes_len, is_upload);
    if ms > 0 {
        tokio::time::sleep(Duration::from_millis(ms)).await;
    }
}

pub fn gateway_is_block(rule: &GatewayRule) -> bool {
    rule.action == GatewayAction::Block
}

#[cfg(test)]
#[path = "proxy_rules_tests.rs"]
mod tests;
