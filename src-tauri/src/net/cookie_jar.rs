use std::sync::Mutex;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, ResponseCookie, StoredCookie};
use crate::net::redact::now_ms;

#[path = "cookie_parse.rs"]
mod cookie_parse;
pub use cookie_parse::{
    domain_matches, normalize_domain, parse_http_date_ms, parse_response_cookies,
    parse_set_cookie_header, path_matches, MAX_COOKIE_VALUE_BYTES,
};

use cookie_parse::{cookie_id, normalize_path, sanitize_attr, sanitize_name, sanitize_value};

pub const MAX_COOKIES: usize = 500;

#[derive(Default)]
pub struct CookieJar {
    cookies: Mutex<Vec<StoredCookie>>,
}

fn is_expired(cookie: &StoredCookie, now: u64) -> bool {
    cookie.expires_at_ms.is_some_and(|exp| exp <= now)
}

fn upsert_into_vec(store: &mut Vec<StoredCookie>, cookie: StoredCookie, now: u64) {
    store.retain(|c| {
        c.id != cookie.id
            && !(c.domain == cookie.domain && c.path == cookie.path && c.name == cookie.name)
    });
    if is_expired(&cookie, now) {
        return;
    }
    if store.len() >= MAX_COOKIES {
        store.retain(|c| !is_expired(c, now));
        while store.len() >= MAX_COOKIES {
            store.remove(0);
        }
    }
    store.push(cookie);
}

impl CookieJar {
    pub fn cookie_header_for_url(&self, request_url: &url::Url, now_ms: u64) -> Option<String> {
        let host = request_url.host_str()?;
        let path = request_url.path();
        let is_https = request_url.scheme().eq_ignore_ascii_case("https");
        let mut guard = self.cookies.lock().ok()?;
        guard.retain(|c| !is_expired(c, now_ms));

        let mut matched: Vec<&StoredCookie> = guard
            .iter()
            .filter(|c| {
                (!c.secure || is_https)
                    && domain_matches(&c.domain, host)
                    && path_matches(&c.path, path)
            })
            .collect();
        if matched.is_empty() {
            return None;
        }
        matched.sort_by(|a, b| b.path.len().cmp(&a.path.len()).then_with(|| a.name.cmp(&b.name)));
        let joined = matched
            .into_iter()
            .map(|c| format!("{}={}", c.name, c.value))
            .collect::<Vec<_>>()
            .join("; ");
        Some(joined)
    }

    pub fn capture_from_headers(
        &self,
        request_url: &url::Url,
        headers: &[KeyValueItem],
        now_ms: u64,
    ) -> Vec<ResponseCookie> {
        let mut out = Vec::new();
        let is_https = request_url.scheme().eq_ignore_ascii_case("https");
        let Ok(mut guard) = self.cookies.lock() else {
            return parse_response_cookies(request_url, headers, now_ms);
        };
        for h in headers.iter().filter(|h| h.key.eq_ignore_ascii_case("set-cookie")) {
            if let Some((stored, resp_cookie)) = parse_set_cookie_header(&h.value, request_url, now_ms) {
                let blocks_secure_overwrite = !is_https
                    && guard.iter().any(|c| {
                        c.secure
                            && c.name == stored.name
                            && (c.domain == stored.domain || domain_matches(&c.domain, &stored.domain))
                    });
                if !blocks_secure_overwrite {
                    upsert_into_vec(&mut guard, stored, now_ms);
                }
                out.push(resp_cookie);
            }
        }
        out
    }

    pub fn list(&self) -> Vec<StoredCookie> {
        let now = now_ms();
        let Ok(mut guard) = self.cookies.lock() else {
            return Vec::new();
        };
        guard.retain(|c| !is_expired(c, now));
        let mut items = guard.clone();
        items.sort_by(|a, b| {
            a.domain
                .cmp(&b.domain)
                .then_with(|| a.path.cmp(&b.path))
                .then_with(|| a.name.cmp(&b.name))
        });
        items
    }

    pub fn upsert(&self, mut cookie: StoredCookie) -> Result<StoredCookie, ApiForgeError> {
        cookie.name = sanitize_name(&cookie.name);
        cookie.value = sanitize_value(&cookie.value);
        cookie.domain = normalize_domain(&cookie.domain);
        cookie.path = normalize_path(&cookie.path);
        cookie.same_site = sanitize_attr(&cookie.same_site);
        if cookie.name.is_empty() {
            return Err(ApiForgeError::InvalidInput("cookie name is required".into()));
        }
        if cookie.domain.is_empty() {
            return Err(ApiForgeError::InvalidInput("cookie domain is required".into()));
        }
        if cookie.value.len() > MAX_COOKIE_VALUE_BYTES {
            return Err(ApiForgeError::InvalidInput(format!(
                "cookie value exceeds {MAX_COOKIE_VALUE_BYTES} bytes"
            )));
        }
        let prev_id = cookie.id.trim().to_string();
        cookie.id = cookie_id(&cookie.domain, &cookie.path, &cookie.name);
        let now = now_ms();
        let mut guard = self
            .cookies
            .lock()
            .map_err(|_| ApiForgeError::Server("cookie jar lock poisoned".into()))?;
        if !prev_id.is_empty() {
            guard.retain(|c| c.id != prev_id);
        }
        upsert_into_vec(&mut guard, cookie.clone(), now);
        Ok(cookie)
    }

    pub fn delete(&self, id: &str) -> bool {
        let Ok(mut guard) = self.cookies.lock() else {
            return false;
        };
        let before = guard.len();
        guard.retain(|c| c.id != id);
        guard.len() < before
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.cookies.lock() {
            guard.clear();
        }
    }
}

#[cfg(test)]
#[path = "cookie_jar_tests.rs"]
mod tests;
