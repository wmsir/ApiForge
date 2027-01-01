use std::path::{Path, PathBuf};
use std::time::SystemTime;

use rusqlite::{Connection, OpenFlags};

use super::{clean_name, clean_path, clean_value, make_cookie_id, parse_expiry_number};
use crate::error::ApiForgeError;
use crate::models::StoredCookie;
use crate::net::cookie_jar::{normalize_domain, MAX_COOKIE_VALUE_BYTES};

struct TempCopyGuard {
    paths: Vec<PathBuf>,
}

impl Drop for TempCopyGuard {
    fn drop(&mut self) {
        for p in &self.paths {
            let _ = std::fs::remove_file(p);
        }
    }
}

fn find_newest_cookies_sqlite(dir: &Path) -> Option<PathBuf> {
    let direct = dir.join("cookies.sqlite");
    if direct.is_file() {
        return Some(direct);
    }
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let candidate = entry.path().join("cookies.sqlite");
        if !candidate.is_file() {
            continue;
        }
        let mtime = candidate
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let replace = match &best {
            None => true,
            Some((prev, _)) => mtime >= *prev,
        };
        if replace {
            best = Some((mtime, candidate));
        }
    }
    best.map(|(_, p)| p)
}

fn default_firefox_profile_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(windows)]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        roots.push(PathBuf::from(appdata).join("Mozilla").join("Firefox").join("Profiles"));
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(
            PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("Firefox")
                .join("Profiles"),
        );
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(PathBuf::from(home).join(".mozilla").join("firefox"));
    }
    roots
}

fn resolve_firefox_db_path(profile_path: Option<&str>) -> Result<PathBuf, ApiForgeError> {
    if let Some(raw) = profile_path.map(str::trim).filter(|s| !s.is_empty()) {
        if raw.contains('\0') {
            return Err(ApiForgeError::InvalidInput(
                "Firefox profile path contains invalid null byte".into(),
            ));
        }
        let path = PathBuf::from(raw);
        if path.is_file() {
            return Ok(path);
        }
        if path.is_dir() {
            if let Some(found) = find_newest_cookies_sqlite(&path) {
                return Ok(found);
            }
        }
        return Err(ApiForgeError::InvalidInput(format!(
            "Firefox cookies.sqlite not found at: {raw}"
        )));
    }

    for root in default_firefox_profile_roots() {
        if let Some(found) = find_newest_cookies_sqlite(&root) {
            return Ok(found);
        }
    }
    Err(ApiForgeError::InvalidInput(
        "No local Firefox cookies.sqlite profile found; please specify profilePath".into(),
    ))
}

fn copy_to_temp_sqlite(src: &Path) -> Result<(PathBuf, TempCopyGuard), ApiForgeError> {
    let base_name = format!("apiforge_ff_cookies_{}", uuid::Uuid::new_v4());
    let tmp_dir = std::env::temp_dir();
    let dst = tmp_dir.join(format!("{base_name}.sqlite"));
    std::fs::copy(src, &dst).map_err(|e| {
        ApiForgeError::Stream(format!(
            "failed to copy Firefox cookies database to temp file: {e}"
        ))
    })?;
    let mut guard = TempCopyGuard {
        paths: vec![dst.clone()],
    };
    let src_str = src.to_string_lossy();
    let dst_str = dst.to_string_lossy();
    for suffix in ["-wal", "-shm"] {
        let side_src = PathBuf::from(format!("{src_str}{suffix}"));
        if side_src.is_file() {
            let side_dst = PathBuf::from(format!("{dst_str}{suffix}"));
            if std::fs::copy(&side_src, &side_dst).is_ok() {
                guard.paths.push(side_dst);
            }
        }
    }
    Ok((dst, guard))
}

fn map_firefox_same_site(code: i64) -> String {
    match code {
        0 => "None".into(),
        1 => "Lax".into(),
        2 => "Strict".into(),
        _ => String::new(),
    }
}

pub(super) fn read_firefox_sqlite(
    profile_path: Option<&str>,
    warnings: &mut Vec<String>,
) -> Result<(Vec<StoredCookie>, usize), ApiForgeError> {
    let db_src = resolve_firefox_db_path(profile_path)?;
    let (tmp_db, _guard) = copy_to_temp_sqlite(&db_src)?;
    let conn = Connection::open_with_flags(&tmp_db, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| ApiForgeError::Stream(format!("failed to open Firefox cookies DB: {e}")))?;

    let sql_with_ss =
        "SELECT name, value, host, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies";
    let sql_legacy =
        "SELECT name, value, host, path, expiry, isSecure, isHttpOnly, 3 FROM moz_cookies";

    let mut stmt = match conn.prepare(sql_with_ss) {
        Ok(s) => s,
        Err(_) => conn.prepare(sql_legacy).map_err(|e| {
            ApiForgeError::Stream(format!("failed to query Firefox moz_cookies table: {e}"))
        })?,
    };

    let mut rows = stmt
        .query(rusqlite::params![])
        .map_err(|e| ApiForgeError::Stream(format!("Firefox cookies query failed: {e}")))?;

    let mut cookies = Vec::new();
    let mut skipped = 0usize;
    loop {
        match rows.next() {
            Ok(Some(row)) => {
                let raw_name: String = row.get(0).unwrap_or_default();
                let raw_val: String = row.get(1).unwrap_or_default();
                let raw_host: String = row.get(2).unwrap_or_default();
                let raw_path: String = row.get(3).unwrap_or_else(|_| "/".into());
                let raw_exp: i64 = row.get(4).unwrap_or(0);
                let is_secure: i64 = row.get(5).unwrap_or(0);
                let is_http_only: i64 = row.get(6).unwrap_or(0);
                let ss_code: i64 = row.get(7).unwrap_or(3);

                let name = clean_name(&raw_name);
                let value = clean_value(&raw_val);
                let domain = normalize_domain(&raw_host);
                let path = clean_path(&raw_path);
                if name.is_empty() || domain.is_empty() || value.len() > MAX_COOKIE_VALUE_BYTES {
                    skipped += 1;
                    continue;
                }
                let expires_at_ms = parse_expiry_number(raw_exp as f64);
                cookies.push(StoredCookie {
                    id: make_cookie_id(&domain, &path, &name),
                    name,
                    value,
                    domain,
                    path,
                    expires_at_ms,
                    http_only: is_http_only != 0,
                    secure: is_secure != 0,
                    same_site: map_firefox_same_site(ss_code),
                });
            }
            Ok(None) => break,
            Err(e) => {
                skipped += 1;
                if warnings.len() < 10 {
                    warnings.push(format!("skipped unreadable Firefox cookie row: {e}"));
                }
            }
        }
    }
    Ok((cookies, skipped))
}
