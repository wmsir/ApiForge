use std::net::IpAddr;

use crate::models::{KeyValueItem, ResponseCookie, StoredCookie};

pub const MAX_COOKIE_VALUE_BYTES: usize = 4096;

fn is_visible_ascii(c: char) -> bool {
    c.is_ascii() && (0x21..=0x7E).contains(&(c as u8))
}

pub(crate) fn sanitize_name(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|&c| is_visible_ascii(c) && !matches!(c, ';' | '='))
        .collect()
}

pub(crate) fn sanitize_value(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|&c| is_visible_ascii(c) && c != ';')
        .collect()
}

pub(crate) fn sanitize_attr(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !matches!(c, '\r' | '\n' | '\0'))
        .collect::<String>()
        .trim()
        .to_string()
}

pub fn normalize_domain(domain: &str) -> String {
    sanitize_attr(domain)
        .trim_start_matches('.')
        .to_ascii_lowercase()
}

pub(crate) fn normalize_path(path: &str) -> String {
    let clean = sanitize_attr(path);
    if clean.starts_with('/') {
        clean
    } else {
        "/".to_string()
    }
}

fn default_cookie_path(request_path: &str) -> String {
    if request_path.is_empty() || !request_path.starts_with('/') {
        return "/".to_string();
    }
    match request_path.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(idx) => request_path[..idx].to_string(),
    }
}

pub(crate) fn cookie_id(domain: &str, path: &str, name: &str) -> String {
    format!("{domain}|{path}|{name}")
}

pub fn domain_matches(cookie_domain: &str, request_host: &str) -> bool {
    let cd = normalize_domain(cookie_domain);
    let rh = request_host.trim().to_ascii_lowercase();
    if cd.is_empty() || rh.is_empty() {
        return false;
    }
    if rh == cd {
        return true;
    }
    if !cd.contains('.') || cd.parse::<IpAddr>().is_ok() || rh.parse::<IpAddr>().is_ok() {
        return false;
    }
    rh.len() > cd.len() && rh.ends_with(&cd) && rh.as_bytes()[rh.len() - cd.len() - 1] == b'.'
}

pub fn path_matches(cookie_path: &str, request_path: &str) -> bool {
    let cp = if cookie_path.is_empty() { "/" } else { cookie_path };
    let rp = if request_path.is_empty() { "/" } else { request_path };
    if rp == cp {
        return true;
    }
    rp.starts_with(cp) && (cp.ends_with('/') || rp.as_bytes().get(cp.len()) == Some(&b'/'))
}

fn parse_month(tok: &str) -> Option<u32> {
    if !tok.is_ascii() {
        return None;
    }
    let prefix = tok.get(..3)?;
    match prefix.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

fn parse_hms(tok: &str) -> Option<(u64, u64, u64)> {
    let mut parts = tok.split(':');
    let h: u64 = parts.next()?.parse().ok()?;
    let m: u64 = parts.next()?.parse().ok()?;
    let s: u64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || h > 23 || m > 59 || s > 60 {
        return None;
    }
    Some((h, m, s.min(59)))
}

pub fn parse_http_date_ms(input: &str) -> Option<u64> {
    let mut day: Option<u32> = None;
    let mut month: Option<u32> = None;
    let mut year: Option<i64> = None;
    let mut hms: Option<(u64, u64, u64)> = None;

    for tok in input.split(|c: char| c.is_ascii_whitespace() || c == ',' || c == '-') {
        if tok.is_empty() {
            continue;
        }
        if hms.is_none() && tok.contains(':') {
            hms = parse_hms(tok);
            continue;
        }
        if month.is_none() {
            if let Some(m) = parse_month(tok) {
                month = Some(m);
                continue;
            }
        }
        if tok.chars().all(|c| c.is_ascii_digit()) {
            if day.is_none() && tok.len() <= 2 {
                if let Ok(d) = tok.parse::<u32>() {
                    if (1..=31).contains(&d) {
                        day = Some(d);
                        continue;
                    }
                }
            }
            if year.is_none() {
                if let Ok(mut y) = tok.parse::<i64>() {
                    if tok.len() == 2 {
                        y += if y < 70 { 2000 } else { 1900 };
                    }
                    if y >= 1601 {
                        year = Some(y);
                    }
                }
            }
        }
    }

    let (d, m, y, (hh, mm, ss)) = (day?, month?, year?, hms?);
    let adj_y = if m <= 2 { y - 1 } else { y };
    let era = adj_y.div_euclid(400);
    let yoe = (adj_y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + u64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe as i64 - 719_468;
    if days < 0 {
        return Some(0);
    }
    let secs = (days as u64)
        .saturating_mul(86_400)
        .saturating_add(hh * 3600 + mm * 60 + ss);
    Some(secs.saturating_mul(1000))
}

pub fn parse_set_cookie_header(
    header_val: &str,
    request_url: &url::Url,
    now_ms: u64,
) -> Option<(StoredCookie, ResponseCookie)> {
    let mut parts = header_val.split(';');
    let first = parts.next()?.trim();
    let (raw_name, raw_val) = first.split_once('=')?;
    let name = sanitize_name(raw_name);
    if name.is_empty() {
        return None;
    }
    let value = sanitize_value(raw_val);
    if value.len() > MAX_COOKIE_VALUE_BYTES {
        return None;
    }

    let req_host = request_url.host_str()?.to_ascii_lowercase();
    let is_https = request_url.scheme().eq_ignore_ascii_case("https");
    let mut domain = req_host.clone();
    let mut path = default_cookie_path(request_url.path());
    let mut max_age_ms: Option<u64> = None;
    let mut expires_ms: Option<u64> = None;
    let mut expires_str = String::new();
    let mut http_only = false;
    let mut secure = false;
    let mut same_site = String::new();

    for attr in parts {
        let trimmed = attr.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let val = sanitize_attr(v);
            match k.trim().to_ascii_lowercase().as_str() {
                "domain" => {
                    let candidate = normalize_domain(&val);
                    if candidate.is_empty()
                        || (!candidate.contains('.') && candidate != req_host)
                        || !domain_matches(&candidate, &req_host)
                    {
                        return None;
                    }
                    domain = candidate;
                }
                "path" if val.starts_with('/') => path = val,
                "max-age" => {
                    if let Ok(secs) = val.parse::<i64>() {
                        max_age_ms = Some(if secs <= 0 {
                            0
                        } else {
                            now_ms.saturating_add((secs as u64).saturating_mul(1000))
                        });
                        if expires_str.is_empty() {
                            expires_str = format!("Max-Age={secs}");
                        }
                    }
                }
                "expires" => {
                    expires_str = val.clone();
                    expires_ms = parse_http_date_ms(&val);
                }
                "samesite" => same_site = val,
                _ => {}
            }
        } else {
            match trimmed.to_ascii_lowercase().as_str() {
                "httponly" => http_only = true,
                "secure" => secure = true,
                _ => {}
            }
        }
    }

    if secure && !is_https {
        return None;
    }

    let expires_at_ms = max_age_ms.or(expires_ms);
    let stored = StoredCookie {
        id: cookie_id(&domain, &path, &name),
        name: name.clone(),
        value: value.clone(),
        domain: domain.clone(),
        path: path.clone(),
        expires_at_ms,
        http_only,
        secure,
        same_site: same_site.clone(),
    };
    let response_cookie = ResponseCookie {
        name,
        value,
        domain,
        path,
        expires: expires_str,
        http_only,
        secure,
        same_site,
    };
    Some((stored, response_cookie))
}

pub fn parse_response_cookies(
    request_url: &url::Url,
    headers: &[KeyValueItem],
    now_ms: u64,
) -> Vec<ResponseCookie> {
    headers
        .iter()
        .filter(|h| h.key.eq_ignore_ascii_case("set-cookie"))
        .filter_map(|h| parse_set_cookie_header(&h.value, request_url, now_ms).map(|(_, rc)| rc))
        .collect()
}
