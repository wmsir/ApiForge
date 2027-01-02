use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::models::{ProxyTrafficEntry, StoredCookie};
use crate::net::cookie_jar::{
    normalize_domain, parse_set_cookie_header, MAX_COOKIE_VALUE_BYTES,
};
use crate::net::redact::now_ms;

const MAX_EXTRACTED_COOKIES: usize = 2_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyCookieSyncResult {
    pub ok: bool,
    pub scanned_entries: usize,
    pub extracted_count: usize,
    pub cookies: Vec<StoredCookie>,
    pub summary: String,
}

fn is_visible_ascii(c: char) -> bool {
    c.is_ascii() && (0x21..=0x7E).contains(&(c as u8))
}

fn clean_cookie_name(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|&c| is_visible_ascii(c) && !matches!(c, ';' | '='))
        .collect()
}

fn clean_cookie_value(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|&c| is_visible_ascii(c) && c != ';')
        .collect()
}

fn resolve_entry_url(entry: &ProxyTrafficEntry) -> Option<url::Url> {
    let raw_url = entry.url.trim();
    if let Some(parsed) = url::Url::parse(raw_url)
        .ok()
        .filter(|u| u.host_str().is_some())
    {
        return Some(parsed);
    }
    let host = entry.host.trim();
    if host.is_empty() {
        return None;
    }
    let proto_lower = entry.protocol.trim().to_ascii_lowercase();
    let scheme = if proto_lower.contains("https") || proto_lower.contains("h2") {
        "https"
    } else {
        "http"
    };
    let path = if raw_url.starts_with('/') { raw_url } else { "/" };
    url::Url::parse(&format!("{scheme}://{host}{path}")).ok()
}

fn parse_request_cookie_header(header_val: &str, request_url: &url::Url) -> Vec<StoredCookie> {
    let Some(host) = request_url.host_str() else {
        return Vec::new();
    };
    let domain = normalize_domain(host);
    if domain.is_empty() {
        return Vec::new();
    }
    let secure = request_url.scheme().eq_ignore_ascii_case("https");
    let mut out = Vec::new();
    for pair in header_val.split(';') {
        let trimmed = pair.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((raw_name, raw_val)) = trimmed.split_once('=') else {
            continue;
        };
        let name = clean_cookie_name(raw_name);
        let value = clean_cookie_value(raw_val);
        if name.is_empty() || value.len() > MAX_COOKIE_VALUE_BYTES {
            continue;
        }
        out.push(StoredCookie {
            id: format!("{domain}|/|{name}"),
            name,
            value,
            domain: domain.clone(),
            path: "/".to_string(),
            expires_at_ms: None,
            http_only: false,
            secure,
            same_site: String::new(),
        });
    }
    out
}

/// Extracts cookies from response `Set-Cookie` headers and request `Cookie` headers
/// across captured proxy traffic entries, deduplicating by `(domain, path, name)`.
pub fn extract_cookies_from_traffic(entries: &[ProxyTrafficEntry]) -> ProxyCookieSyncResult {
    let mut dedup: BTreeMap<(String, String, String), (StoredCookie, bool)> = BTreeMap::new();
    let fallback_now = now_ms();

    for entry in entries {
        let Some(req_url) = resolve_entry_url(entry) else {
            continue;
        };
        let ref_now = if entry.timestamp_ms > 0 {
            entry.timestamp_ms
        } else {
            fallback_now
        };

        for header in &entry.request_headers {
            if !header.enabled || !header.key.eq_ignore_ascii_case("cookie") {
                continue;
            }
            for cookie in parse_request_cookie_header(&header.value, &req_url) {
                let key = (cookie.domain.clone(), cookie.path.clone(), cookie.name.clone());
                if let Some((existing, from_set_cookie)) = dedup.get_mut(&key) {
                    existing.value = cookie.value;
                    if !*from_set_cookie && cookie.secure {
                        existing.secure = true;
                    }
                } else if dedup.len() < MAX_EXTRACTED_COOKIES {
                    dedup.insert(key, (cookie, false));
                }
            }
        }

        for header in &entry.response_headers {
            if !header.enabled || !header.key.eq_ignore_ascii_case("set-cookie") {
                continue;
            }
            let Some((stored, _)) = parse_set_cookie_header(&header.value, &req_url, ref_now)
            else {
                continue;
            };
            let key = (stored.domain.clone(), stored.path.clone(), stored.name.clone());
            if stored.expires_at_ms.is_some_and(|exp| exp <= ref_now) {
                dedup.remove(&key);
                continue;
            }
            if dedup.contains_key(&key) || dedup.len() < MAX_EXTRACTED_COOKIES {
                dedup.insert(key, (stored, true));
            }
        }
    }

    let cookies: Vec<StoredCookie> = dedup.into_values().map(|(cookie, _)| cookie).collect();
    let extracted_count = cookies.len();
    let scanned_entries = entries.len();
    let entry_word = if scanned_entries == 1 { "entry" } else { "entries" };
    let summary = format!(
        "Extracted {extracted_count} unique cookie(s) from {scanned_entries} captured traffic {entry_word}"
    );

    ProxyCookieSyncResult {
        ok: true,
        scanned_entries,
        extracted_count,
        cookies,
        summary,
    }
}

#[cfg(test)]
#[path = "proxy_cookie_extract_tests.rs"]
mod tests;
