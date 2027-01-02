use std::fs::File;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::models::KeyValueItem;

const MAX_MAP_LOCAL_BYTES: usize = 8 * 1024 * 1024;
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MapLocalRule {
    #[serde(default)] pub id: String, #[serde(default)] pub name: String,
    #[serde(default = "default_true")] pub enabled: bool,
    pub url_pattern: String, #[serde(default)] pub method: String, pub local_path: String,
    #[serde(default)] pub status_code: Option<u16>, #[serde(default)] pub content_type: Option<String>,
    #[serde(default)] pub headers: Vec<KeyValueItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MapRemoteRule {
    #[serde(default)] pub id: String, #[serde(default)] pub name: String,
    #[serde(default = "default_true")] pub enabled: bool,
    pub source_pattern: String, #[serde(default)] pub method: String,
    #[serde(default)] pub target_scheme: String, pub target_host: String,
    #[serde(default)] pub target_port: Option<u16>, #[serde(default)] pub target_path_prefix: String,
    #[serde(default = "default_true")] pub preserve_query: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProxyMapBundle {
    #[serde(default)] pub map_local: Vec<MapLocalRule>,
    #[serde(default)] pub map_remote: Vec<MapRemoteRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MapLocalMatch {
    pub rule_id: String, pub rule_name: String, pub resolved_path: String,
    pub status: u16, pub content_type: String,
    pub headers: Vec<(String, String)>, pub body: Vec<u8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MapRemoteRewrite {
    pub rule_id: String, pub rule_name: String, pub target_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MapRulePreviewResult {
    pub matched: bool, pub kind: Option<String>, pub rule_id: Option<String>,
    pub rule_name: Option<String>, pub target: Option<String>,
    pub status_code: Option<u16>, pub content_type: Option<String>, pub detail: String,
}

#[derive(Default)]
pub struct ProxyMapManager {
    bundle: Mutex<ProxyMapBundle>,
}

impl ProxyMapManager {
    pub fn get(&self) -> ProxyMapBundle {
        self.bundle.lock().map(|g| g.clone()).unwrap_or_default()
    }
    pub fn replace(&self, bundle: ProxyMapBundle) -> ProxyMapBundle {
        let normalized = normalize_bundle(bundle);
        if let Ok(mut guard) = self.bundle.lock() { *guard = normalized.clone(); }
        normalized
    }
    pub fn match_local(&self, url: &str, method: &str) -> Option<MapLocalMatch> {
        match_local_rules(&self.get().map_local, url, method)
    }
    pub fn rewrite_remote(&self, url: &str, method: &str) -> Option<MapRemoteRewrite> {
        rewrite_remote_rules(&self.get().map_remote, url, method)
    }
    pub fn preview_url(&self, url: &str, method: &str) -> MapRulePreviewResult {
        preview_bundle(&self.get(), url, method)
    }
}

pub fn preview_bundle(bundle: &ProxyMapBundle, url: &str, method: &str) -> MapRulePreviewResult {
    if let Some(m) = match_local_rules(&bundle.map_local, url, method) {
        let detail = format!("Map Local -> {} ({} bytes)", m.resolved_path, m.body.len());
        return MapRulePreviewResult {
            matched: true, kind: Some("map_local".into()), rule_id: Some(m.rule_id),
            rule_name: Some(m.rule_name), target: Some(m.resolved_path),
            status_code: Some(m.status), content_type: Some(m.content_type), detail,
        };
    }
    if let Some(rw) = rewrite_remote_rules(&bundle.map_remote, url, method) {
        let detail = format!("Map Remote -> {}", rw.target_url);
        return MapRulePreviewResult {
            matched: true, kind: Some("map_remote".into()), rule_id: Some(rw.rule_id),
            rule_name: Some(rw.rule_name), target: Some(rw.target_url),
            status_code: None, content_type: None, detail,
        };
    }
    MapRulePreviewResult {
        matched: false, kind: None, rule_id: None, rule_name: None, target: None,
        status_code: None, content_type: None, detail: "No matching Map Local or Map Remote rule".into(),
    }
}

fn sanitize_line(raw: &str) -> String {
    raw.chars().filter(|&c| !matches!(c, '\r' | '\n' | '\0')).collect::<String>().trim().to_string()
}

fn normalize_bundle(bundle: ProxyMapBundle) -> ProxyMapBundle {
    let map_local = bundle.map_local.into_iter().filter_map(|r| {
        let (url_pattern, local_path) = (sanitize_line(&r.url_pattern), sanitize_line(&r.local_path));
        if url_pattern.is_empty() || local_path.is_empty() { return None; }
        let id = sanitize_line(&r.id);
        let headers = r.headers.into_iter().filter_map(|h| {
            let key = sanitize_line(&h.key);
            (!key.is_empty()).then(|| KeyValueItem { key, value: sanitize_line(&h.value), enabled: h.enabled })
        }).collect();
        Some(MapLocalRule {
            id: if id.is_empty() { format!("map-local-{}", Uuid::new_v4()) } else { id },
            name: sanitize_line(&r.name), enabled: r.enabled, url_pattern,
            method: sanitize_line(&r.method).to_ascii_uppercase(), local_path,
            status_code: r.status_code.filter(|c| (100..=599).contains(c)),
            content_type: r.content_type.map(|s| sanitize_line(&s)).filter(|s| !s.is_empty()), headers,
        })
    }).collect();
    let map_remote = bundle.map_remote.into_iter().filter_map(|r| {
        let (source_pattern, target_host) = (sanitize_line(&r.source_pattern), sanitize_line(&r.target_host));
        if source_pattern.is_empty() || target_host.is_empty() { return None; }
        let id = sanitize_line(&r.id);
        let scheme = sanitize_line(&r.target_scheme).trim_end_matches("://").trim_end_matches(':').to_ascii_lowercase();
        Some(MapRemoteRule {
            id: if id.is_empty() { format!("map-remote-{}", Uuid::new_v4()) } else { id },
            name: sanitize_line(&r.name), enabled: r.enabled, source_pattern,
            method: sanitize_line(&r.method).to_ascii_uppercase(), target_scheme: scheme, target_host,
            target_port: r.target_port.filter(|&p| p > 0),
            target_path_prefix: sanitize_line(&r.target_path_prefix), preserve_query: r.preserve_query,
        })
    }).collect();
    ProxyMapBundle { map_local, map_remote }
}

fn method_matches(rule_method: &str, req_method: &str) -> bool {
    let m = rule_method.trim();
    m.is_empty() || m == "*" || m.eq_ignore_ascii_case("ALL") || m.eq_ignore_ascii_case(req_method.trim())
}
fn glob_match(pat: &str, text: &str) -> bool {
    let (p, t): (Vec<char>, Vec<char>) = (pat.chars().collect(), text.chars().collect());
    let (mut pi, mut ti, mut star, mut matched) = (0usize, 0usize, None, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) { pi += 1; ti += 1; }
        else if pi < p.len() && p[pi] == '*' { star = Some(pi); matched = ti; pi += 1; }
        else if let Some(s) = star { pi = s + 1; matched += 1; ti = matched; }
        else { return false; }
    }
    while pi < p.len() && p[pi] == '*' { pi += 1; }
    pi == p.len()
}

fn url_matches_pattern(pattern: &str, url: &str) -> bool {
    let (pat, target) = (pattern.trim().to_ascii_lowercase(), url.trim().to_ascii_lowercase());
    if pat.is_empty() { return false; }
    if pat == "*" { return true; }
    let no_scheme = target.split_once("://").map_or(target.as_str(), |(_, rest)| rest);
    if pat.contains('*') || pat.contains('?') {
        return glob_match(&pat, &target) || (!pat.contains("://") && glob_match(&pat, no_scheme));
    }
    let cmp = if pat.contains("://") { target.as_str() } else { no_scheme };
    let base = cmp.split(['?', '#']).next().unwrap_or(cmp);
    cmp == pat || base == pat || (pat.ends_with('/') && base.starts_with(&pat))
        || base.strip_prefix(&pat).is_some_and(|rest| rest.starts_with('/'))
}

fn extract_raw_url_path(url: &str) -> &str {
    let no_qf = url.trim().split(['?', '#']).next().unwrap_or("");
    let after_scheme = no_qf.split_once("://").map_or(no_qf, |(_, r)| r);
    after_scheme.find('/').map_or("/", |idx| &after_scheme[idx..])
}
fn extract_pattern_path_prefix(pattern: &str) -> String {
    let no_qf = pattern.trim().split(['?', '#']).next().unwrap_or("");
    let after_scheme = no_qf.split_once("://").map_or(no_qf, |(_, r)| r);
    let Some(slash) = after_scheme.find('/') else { return String::new(); };
    let path_part = &after_scheme[slash..];
    path_part.find(['*', '?']).map_or_else(|| path_part.to_string(), |w| path_part[..w].to_string())
}
fn strip_ascii_prefix<'a>(path: &'a str, prefix: &str) -> &'a str {
    if !prefix.is_empty() && path.len() >= prefix.len()
        && path.is_char_boundary(prefix.len()) && path[..prefix.len()].eq_ignore_ascii_case(prefix)
    { &path[prefix.len()..] } else { path }
}
fn percent_decode(input: &str) -> Option<String> {
    let (bytes, mut out, mut i) = (input.as_bytes(), Vec::with_capacity(input.len()), 0usize);
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() { return None; }
            let hi = (bytes[i + 1] as char).to_digit(16)?;
            let lo = (bytes[i + 2] as char).to_digit(16)?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else { out.push(bytes[i]); i += 1; }
    }
    String::from_utf8(out).ok()
}

fn has_unsafe_path_chars(s: &str) -> bool {
    s.contains('\0') || s.contains('\\') || s.split('/').any(|seg| seg == "..")
}

fn resolve_local_file(local_path: &str, url_pattern: &str, url: &str) -> Option<PathBuf> {
    let base = Path::new(local_path);
    let meta = std::fs::metadata(base).ok()?;
    if meta.is_file() { return Some(base.to_path_buf()); }
    if !meta.is_dir() { return None; }
    let raw_path = extract_raw_url_path(url);
    let decoded_full = percent_decode(raw_path)?;
    if has_unsafe_path_chars(raw_path) || has_unsafe_path_chars(&decoded_full) { return None; }
    let prefix = extract_pattern_path_prefix(url_pattern);
    let rel_decoded = percent_decode(strip_ascii_prefix(raw_path, &prefix))?;
    if has_unsafe_path_chars(&rel_decoded) { return None; }
    let mut safe_rel = PathBuf::new();
    for comp in Path::new(rel_decoded.trim_start_matches('/')).components() {
        match comp {
            Component::Normal(seg) => safe_rel.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    let canon_base = std::fs::canonicalize(base).ok()?;
    let candidate = if safe_rel.as_os_str().is_empty() { base.join("index.html") } else {
        let joined = base.join(&safe_rel);
        if joined.is_file() { joined } else if joined.is_dir() { joined.join("index.html") } else { base.join("index.html") }
    };
    let canon_file = std::fs::canonicalize(&candidate).ok()?;
    (canon_file.starts_with(&canon_base) && canon_file.is_file()).then_some(canon_file)
}

fn infer_content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "json" => "application/json; charset=utf-8",
        "js" | "mjs" | "cjs" => "application/javascript; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "svg" => "image/svg+xml", "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif",
        "webp" => "image/webp", "ico" => "image/x-icon",
        "wasm" => "application/wasm", "pdf" => "application/pdf",
        "csv" => "text/csv; charset=utf-8", "txt" | "log" | "md" => "text/plain; charset=utf-8",
        "woff2" => "font/woff2", "woff" => "font/woff",
        _ => "application/octet-stream",
    }
}

fn match_local_rules(rules: &[MapLocalRule], url: &str, method: &str) -> Option<MapLocalMatch> {
    for rule in rules {
        if !rule.enabled || !method_matches(&rule.method, method) || !url_matches_pattern(&rule.url_pattern, url) { continue; }
        let Some(resolved) = resolve_local_file(&rule.local_path, &rule.url_pattern, url) else { continue; };
        let Ok(file) = File::open(&resolved) else { continue; };
        let mut body = Vec::new();
        if file.take(MAX_MAP_LOCAL_BYTES as u64).read_to_end(&mut body).is_err() { continue; }
        let status = rule.status_code.filter(|c| (100..=599).contains(c)).unwrap_or(200);
        let content_type = rule.content_type.as_deref().map(str::trim).filter(|s| !s.is_empty())
            .map(ToString::to_string).unwrap_or_else(|| infer_content_type(&resolved).to_string());
        let mut headers: Vec<(String, String)> = rule.headers.iter().filter(|h| h.enabled).filter_map(|h| {
            let k = sanitize_line(&h.key);
            (!k.is_empty()).then(|| (k, sanitize_line(&h.value)))
        }).collect();
        if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("content-type")) {
            headers.push(("Content-Type".into(), content_type.clone()));
        }
        return Some(MapLocalMatch {
            rule_id: rule.id.clone(), rule_name: rule.name.clone(),
            resolved_path: resolved.display().to_string(), status, content_type, headers, body,
        });
    }
    None
}

fn split_host_and_port(raw: &str) -> (String, Option<u16>) {
    let trimmed = raw.trim();
    if let Some(end) = trimmed.strip_prefix('[').and_then(|s| s.find(']')) {
        let port = trimmed[end + 2..].strip_prefix(':').and_then(|p| p.parse::<u16>().ok()).filter(|&p| p > 0);
        return (trimmed[..=end + 1].to_string(), port);
    }
    if let Some((h, p)) = trimmed.rsplit_once(':') {
        if !h.contains(':') {
            if let Ok(port) = p.parse::<u16>() { return (h.to_string(), (port > 0).then_some(port)); }
        } else { return (format!("[{trimmed}]"), None); }
    }
    (trimmed.to_string(), None)
}

fn rewrite_remote_rules(rules: &[MapRemoteRule], url: &str, method: &str) -> Option<MapRemoteRewrite> {
    for rule in rules {
        if !rule.enabled || !method_matches(&rule.method, method) || !url_matches_pattern(&rule.source_pattern, url) { continue; }
        let Ok(mut parsed) = url::Url::parse(url.trim()) else { continue; };
        let (host, embedded_port) = split_host_and_port(&rule.target_host);
        if host.is_empty() { continue; }
        let scheme = rule.target_scheme.trim().trim_end_matches("://").trim_end_matches(':');
        if !scheme.is_empty() && parsed.set_scheme(scheme).is_err() { continue; }
        if parsed.set_host(Some(&host)).is_err() { continue; }
        let _ = parsed.set_port(rule.target_port.filter(|&p| p > 0).or(embedded_port));
        let prefix = rule.target_path_prefix.trim();
        if !prefix.is_empty() {
            let src_prefix = extract_pattern_path_prefix(&rule.source_pattern);
            let orig_path = parsed.path().to_string();
            let suffix = strip_ascii_prefix(&orig_path, &src_prefix).trim_start_matches('/');
            let clean_pref = prefix.trim_end_matches('/');
            let norm_pref = if clean_pref.starts_with('/') { clean_pref.to_string() } else { format!("/{clean_pref}") };
            let next_path = if suffix.is_empty() { norm_pref } else if norm_pref == "/" { format!("/{suffix}") } else { format!("{norm_pref}/{suffix}") };
            parsed.set_path(&next_path);
        }
        if !rule.preserve_query { parsed.set_query(None); }
        return Some(MapRemoteRewrite { rule_id: rule.id.clone(), rule_name: rule.name.clone(), target_url: parsed.to_string() });
    }
    None
}

#[cfg(test)]
#[path = "proxy_map_rules_tests.rs"]
mod tests;
