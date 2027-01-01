use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::StoredCookie;
use crate::net::cookie_jar::{
    domain_matches, normalize_domain, parse_http_date_ms, MAX_COOKIE_VALUE_BYTES,
};
use crate::net::redact::now_ms;

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
#[path = "browser_cookies_ff.rs"]
mod firefox;

const MAX_IMPORT_COOKIES: usize = 2_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCookieImportRequest {
    pub source: String,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub domain_filter: Option<String>,
    #[serde(default)]
    pub profile_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCookieImportResult {
    pub ok: bool,
    pub source: String,
    pub imported_count: usize,
    pub skipped_count: usize,
    pub cookies: Vec<StoredCookie>,
    pub warnings: Vec<String>,
    pub summary: String,
}

fn is_visible_ascii(c: char) -> bool {
    c.is_ascii() && (0x21..=0x7E).contains(&(c as u8))
}

fn clean_name(raw: &str) -> String {
    raw.trim().chars().filter(|&c| is_visible_ascii(c) && !matches!(c, ';' | '=')).collect()
}

fn clean_value(raw: &str) -> String {
    raw.trim().chars().filter(|&c| is_visible_ascii(c) && c != ';').collect()
}

fn clean_path(raw: &str) -> String {
    let cleaned: String = raw.chars().filter(|&c| !matches!(c, '\r' | '\n' | '\0')).collect();
    let trimmed = cleaned.trim();
    if trimmed.starts_with('/') { trimmed.to_string() } else { "/".to_string() }
}

fn normalize_same_site(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "strict" => "Strict".into(),
        "lax" => "Lax".into(),
        "none" | "no_restriction" => "None".into(),
        "unspecified" | "" => String::new(),
        other => other.to_string(),
    }
}

fn make_cookie_id(domain: &str, path: &str, name: &str) -> String {
    format!("{domain}|{path}|{name}")
}

fn matches_domain_filter(cookie_domain: &str, filter: Option<&str>) -> bool {
    let Some(raw) = filter.map(str::trim).filter(|s| !s.is_empty()) else { return true; };
    let needle = normalize_domain(raw);
    if needle.is_empty() { return true; }
    cookie_domain == needle
        || domain_matches(&needle, cookie_domain)
        || domain_matches(cookie_domain, &needle)
        || cookie_domain.contains(&needle)
}

fn parse_expiry_number(raw: f64) -> Option<u64> {
    if !raw.is_finite() || raw <= 0.0 { return None; }
    Some(if raw > 1e12 { raw as u64 } else { (raw * 1000.0) as u64 })
}

fn parse_netscape_cookies(content: &str, warnings: &mut Vec<String>) -> (Vec<StoredCookie>, usize) {
    let (mut cookies, mut skipped) = (Vec::new(), 0usize);
    for (idx, raw_line) in content.lines().enumerate() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() { continue; }
        let (http_only, body) = if let Some(rest) = trimmed
            .strip_prefix("#HttpOnly_")
            .or_else(|| trimmed.strip_prefix("#HTTPONLY_"))
        {
            (true, rest)
        } else if trimmed.starts_with('#') {
            continue;
        } else {
            (false, trimmed)
        };
        let cols: Vec<&str> = body.splitn(7, '\t').collect();
        if cols.len() < 7 {
            skipped += 1;
            if warnings.len() < 10 {
                warnings.push(format!("line {}: expected 7 tab-separated columns", idx + 1));
            }
            continue;
        }
        let (domain, path) = (normalize_domain(cols[0]), clean_path(cols[2]));
        let secure = cols[3].trim().eq_ignore_ascii_case("true") || cols[3].trim() == "1";
        let expires_at_ms = cols[4].trim().parse::<f64>().ok().and_then(parse_expiry_number);
        let (name, value) = (clean_name(cols[5]), clean_value(cols[6]));
        if domain.is_empty() || name.is_empty() || value.len() > MAX_COOKIE_VALUE_BYTES {
            skipped += 1;
            continue;
        }
        cookies.push(StoredCookie {
            id: make_cookie_id(&domain, &path, &name),
            name, value, domain, path, expires_at_ms, http_only, secure, same_site: String::new(),
        });
    }
    (cookies, skipped)
}

fn parse_json_cookies(content: &str, warnings: &mut Vec<String>) -> Result<(Vec<StoredCookie>, usize), ApiForgeError> {
    let trimmed = content.trim();
    if trimmed.is_empty() { return Ok((Vec::new(), 0)); }
    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid cookie JSON: {e}")))?;
    let items = match parsed {
        Value::Array(arr) => arr,
        Value::Object(mut map) => map
            .remove("cookies")
            .and_then(|v| v.as_array().cloned())
            .ok_or_else(|| ApiForgeError::InvalidInput("JSON must be an array or { cookies: [...] }".into()))?,
        _ => return Err(ApiForgeError::InvalidInput("JSON cookie payload must be an array".into())),
    };
    let (mut cookies, mut skipped) = (Vec::new(), 0usize);
    for (idx, item) in items.into_iter().enumerate() {
        let Some(obj) = item.as_object() else { skipped += 1; continue; };
        let name = obj.get("name").and_then(Value::as_str).map(clean_name).unwrap_or_default();
        let value = obj.get("value").and_then(Value::as_str).map(clean_value).unwrap_or_default();
        let domain = obj.get("domain").or_else(|| obj.get("host"))
            .and_then(Value::as_str).map(normalize_domain).unwrap_or_default();
        if name.is_empty() || domain.is_empty() || value.len() > MAX_COOKIE_VALUE_BYTES {
            skipped += 1;
            if warnings.len() < 10 {
                warnings.push(format!("entry {}: missing name/domain or value too large", idx + 1));
            }
            continue;
        }
        let path = obj.get("path").and_then(Value::as_str).map(clean_path).unwrap_or_else(|| "/".into());
        let session = obj.get("session").and_then(Value::as_bool).unwrap_or(false);
        let expires_at_ms = if session {
            None
        } else {
            obj.get("expirationDate")
                .or_else(|| obj.get("expiresAtMs"))
                .or_else(|| obj.get("expires"))
                .or_else(|| obj.get("expiry"))
                .and_then(|v| {
                    v.as_f64().and_then(parse_expiry_number)
                        .or_else(|| v.as_str().and_then(parse_http_date_ms))
                })
        };
        let http_only = obj.get("httpOnly").or_else(|| obj.get("http_only")).and_then(Value::as_bool).unwrap_or(false);
        let secure = obj.get("secure").and_then(Value::as_bool).unwrap_or(false);
        let same_site = obj.get("sameSite").or_else(|| obj.get("same_site"))
            .and_then(Value::as_str).map(normalize_same_site).unwrap_or_default();
        cookies.push(StoredCookie {
            id: make_cookie_id(&domain, &path, &name),
            name, value, domain, path, expires_at_ms, http_only, secure, same_site,
        });
    }
    Ok((cookies, skipped))
}

fn parse_header_cookies(content: &str, domain_filter: Option<&str>) -> (Vec<StoredCookie>, usize) {
    let default_domain = domain_filter
        .map(normalize_domain).filter(|d| !d.is_empty())
        .unwrap_or_else(|| "localhost".into());
    let (now, mut cookies, mut skipped) = (now_ms(), Vec::new(), 0usize);

    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() { continue; }
        let lower = line.to_ascii_lowercase();
        let is_set_cookie = lower.starts_with("set-cookie:")
            || ["; domain=", "; path=", "; httponly", "; secure", "; samesite=", "; max-age=", "; expires="]
                .iter().any(|k| lower.contains(k));

        if is_set_cookie {
            let body = if lower.starts_with("set-cookie:") { line.get(11..).unwrap_or("").trim() } else { line };
            let mut parts = body.split(';');
            let Some((rk, rv)) = parts.next().and_then(|p| p.split_once('=')) else { skipped += 1; continue; };
            let (name, value) = (clean_name(rk), clean_value(rv));
            if name.is_empty() || value.len() > MAX_COOKIE_VALUE_BYTES { skipped += 1; continue; }
            let (mut domain, mut path) = (default_domain.clone(), "/".to_string());
            let (mut expires_at_ms, mut max_age_ms) = (None, None);
            let (mut http_only, mut secure, mut same_site) = (false, false, String::new());
            for attr in parts {
                let t = attr.trim();
                if let Some((ak, av)) = t.split_once('=') {
                    match ak.trim().to_ascii_lowercase().as_str() {
                        "domain" => { let nd = normalize_domain(av); if !nd.is_empty() { domain = nd; } }
                        "path" => path = clean_path(av),
                        "expires" => expires_at_ms = parse_http_date_ms(av.trim()),
                        "max-age" => if let Ok(secs) = av.trim().parse::<i64>() {
                            max_age_ms = Some(if secs <= 0 { 0 } else { now.saturating_add((secs as u64).saturating_mul(1000)) });
                        },
                        "samesite" => same_site = normalize_same_site(av),
                        _ => {}
                    }
                } else {
                    match t.to_ascii_lowercase().as_str() {
                        "httponly" => http_only = true,
                        "secure" => secure = true,
                        _ => {}
                    }
                }
            }
            cookies.push(StoredCookie {
                id: make_cookie_id(&domain, &path, &name), name, value, domain, path,
                expires_at_ms: max_age_ms.or(expires_at_ms), http_only, secure, same_site,
            });
        } else {
            let body = if lower.starts_with("cookie:") { line.get(7..).unwrap_or("").trim() } else { line };
            for pair in body.split(';') {
                let trimmed = pair.trim();
                if trimmed.is_empty() { continue; }
                let Some((rk, rv)) = trimmed.split_once('=') else { skipped += 1; continue; };
                let (name, value) = (clean_name(rk), clean_value(rv));
                if name.is_empty() || value.len() > MAX_COOKIE_VALUE_BYTES { skipped += 1; continue; }
                cookies.push(StoredCookie {
                    id: make_cookie_id(&default_domain, "/", &name),
                    name, value, domain: default_domain.clone(), path: "/".into(),
                    expires_at_ms: None, http_only: false, secure: false, same_site: String::new(),
                });
            }
        }
    }
    (cookies, skipped)
}

/// Imports cookies from Netscape `cookies.txt`, Chromium/EditThisCookie JSON,
/// raw `Cookie`/`Set-Cookie` headers, or a local Firefox `cookies.sqlite` profile.
pub fn import_browser_cookies(
    req: BrowserCookieImportRequest,
) -> Result<BrowserCookieImportResult, ApiForgeError> {
    let source = req.source.trim().to_ascii_lowercase();
    let mut warnings = Vec::new();
    let (raw_cookies, mut skipped_count) = match source.as_str() {
        "netscape" => parse_netscape_cookies(&req.content, &mut warnings),
        "json" => parse_json_cookies(&req.content, &mut warnings)?,
        "header" => parse_header_cookies(&req.content, req.domain_filter.as_deref()),
        "firefox_sqlite" => {
            #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
            { firefox::read_firefox_sqlite(req.profile_path.as_deref(), &mut warnings)? }
            #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
            {
                warnings.push("Local Firefox profile import is only supported on desktop platforms.".into());
                return Ok(BrowserCookieImportResult {
                    ok: false, source, imported_count: 0, skipped_count: 0,
                    cookies: Vec::new(), warnings,
                    summary: "Desktop profile reading unavailable on this platform".into(),
                });
            }
        }
        _ => return Err(ApiForgeError::InvalidInput(format!("unsupported cookie import source: {source}"))),
    };

    let (mut dedup, mut order) = (HashMap::<String, StoredCookie>::new(), Vec::new());
    for cookie in raw_cookies {
        if !matches_domain_filter(&cookie.domain, req.domain_filter.as_deref()) {
            skipped_count += 1;
            continue;
        }
        if dedup.len() >= MAX_IMPORT_COOKIES && !dedup.contains_key(&cookie.id) {
            skipped_count += 1;
            continue;
        }
        if !dedup.contains_key(&cookie.id) { order.push(cookie.id.clone()); }
        dedup.insert(cookie.id.clone(), cookie);
    }
    let cookies: Vec<StoredCookie> = order.into_iter().filter_map(|id| dedup.remove(&id)).collect();
    let imported_count = cookies.len();
    let summary = format!("Imported {imported_count} cookie(s) from {source} ({skipped_count} skipped)");
    Ok(BrowserCookieImportResult { ok: true, source, imported_count, skipped_count, cookies, warnings, summary })
}

#[cfg(test)]
#[path = "browser_cookies_tests.rs"]
mod tests;
