use std::collections::{HashMap, HashSet};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem};
use crate::net::http_client::{
    clamped_timeout, read_response_body_capped, shared_client_with_tls, MAX_RESPONSE_BODY_BYTES,
};
use crate::workspace::import::import_api_spec;

fn default_strategy() -> String {
    "keep_custom".into()
}
fn default_timeout_ms() -> u64 {
    15_000
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpecSyncStrategy {
    Overwrite,
    KeepCustom,
    AddOnly,
}

impl SpecSyncStrategy {
    pub fn parse_str(raw: &str) -> Result<Self, ApiForgeError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "overwrite" => Ok(Self::Overwrite),
            "keep_custom" | "keepcustom" | "" => Ok(Self::KeepCustom),
            "add_only" | "addonly" => Ok(Self::AddOnly),
            other => Err(ApiForgeError::InvalidInput(format!(
                "unsupported spec sync strategy '{other}' (expected 'overwrite', 'keep_custom', or 'add_only')"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Overwrite => "overwrite",
            Self::KeepCustom => "keep_custom",
            Self::AddOnly => "add_only",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecSyncRequest {
    pub url: String,
    #[serde(default = "default_strategy")]
    pub strategy: String,
    #[serde(default)]
    pub existing_collection_json: Option<String>,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecSyncResult {
    pub strategy: String,
    pub added: usize,
    pub updated: usize,
    pub preserved: usize,
    pub removed: usize,
    pub merged_collection: CollectionFile,
    pub diff_lines: Vec<String>,
}

fn normalize_endpoint_path(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    let without_query = trimmed.split('?').next().unwrap_or(trimmed);
    let path_part = if let Ok(parsed) = url::Url::parse(without_query) {
        parsed.path().to_string()
    } else if let Some(idx) = without_query.find("}}") {
        without_query[idx + 2..].to_string()
    } else {
        without_query.to_string()
    };
    let mut normalized = String::new();
    for seg in path_part.split('/').filter(|s| !s.is_empty()) {
        normalized.push('/');
        let low = seg.to_ascii_lowercase();
        let is_param = (low.starts_with('{') && low.ends_with('}'))
            || (low.starts_with("%7b") && low.ends_with("%7d"))
            || low.starts_with(':');
        if is_param {
            normalized.push_str("{param}");
        } else {
            normalized.push_str(&low);
        }
    }
    if normalized.is_empty() {
        "/".into()
    } else {
        normalized
    }
}

fn endpoint_key(req: &HttpRequestSpec) -> (String, String) {
    (
        req.method.trim().to_ascii_uppercase(),
        normalize_endpoint_path(&req.url),
    )
}

fn merge_headers_keep_custom(existing: &[KeyValueItem], remote: &[KeyValueItem]) -> Vec<KeyValueItem> {
    let mut out = existing.to_vec();
    let existing_keys: HashSet<String> = existing
        .iter()
        .map(|h| h.key.trim().to_ascii_lowercase())
        .collect();
    for h in remote {
        if !existing_keys.contains(&h.key.trim().to_ascii_lowercase()) {
            out.push(h.clone());
        }
    }
    out
}

fn merge_request_keep_custom(existing: &HttpRequestSpec, remote: &HttpRequestSpec) -> (HttpRequestSpec, bool) {
    let mut merged = existing.clone();
    let mut changed = false;
    if merged.url != remote.url {
        merged.url = remote.url.clone();
        changed = true;
    }
    if !remote.description.is_empty() && merged.description != remote.description {
        merged.description = remote.description.clone();
        changed = true;
    }
    if !remote.path_params.is_empty() && merged.path_params != remote.path_params {
        merged.path_params = remote.path_params.clone();
        changed = true;
    }
    if !remote.params.is_empty() && merged.params != remote.params {
        merged.params = remote.params.clone();
        changed = true;
    }
    if !matches!(remote.body, BodyConfig::None) && merged.body != remote.body {
        merged.body = remote.body.clone();
        changed = true;
    }
    let next_headers = merge_headers_keep_custom(&existing.headers, &remote.headers);
    if next_headers != merged.headers {
        merged.headers = next_headers;
        changed = true;
    }
    if matches!(merged.auth, AuthConfig::None) && !matches!(remote.auth, AuthConfig::None) {
        merged.auth = remote.auth.clone();
        changed = true;
    }
    (merged, changed)
}

/// Performs a 3-way merge between an optional existing collection and a parsed remote spec collection.
pub fn merge_collections(
    existing: Option<&CollectionFile>,
    remote: &CollectionFile,
    strategy: SpecSyncStrategy,
) -> SpecSyncResult {
    let mut diff_lines = Vec::new();
    let Some(curr) = existing else {
        for r in &remote.requests {
            let (m, p) = endpoint_key(r);
            diff_lines.push(format!("+ {m} {p}"));
        }
        return SpecSyncResult {
            strategy: strategy.as_str().into(),
            added: remote.requests.len(),
            updated: 0,
            preserved: 0,
            removed: 0,
            merged_collection: remote.clone(),
            diff_lines,
        };
    };

    let existing_map: HashMap<(String, String), &HttpRequestSpec> =
        curr.requests.iter().map(|r| (endpoint_key(r), r)).collect();
    let remote_keys: HashSet<(String, String)> = remote.requests.iter().map(endpoint_key).collect();

    let (mut added, mut updated, mut preserved, mut removed) = (0usize, 0usize, 0usize, 0usize);
    let mut merged_requests = Vec::new();

    match strategy {
        SpecSyncStrategy::Overwrite => {
            for r in &remote.requests {
                let key = endpoint_key(r);
                let mut item = r.clone();
                if let Some(prev) = existing_map.get(&key) {
                    item.id = prev.id.clone();
                    updated += 1;
                    diff_lines.push(format!("~ {} {} (overwritten)", key.0, key.1));
                } else {
                    added += 1;
                    diff_lines.push(format!("+ {} {}", key.0, key.1));
                }
                merged_requests.push(item);
            }
            for prev in &curr.requests {
                let key = endpoint_key(prev);
                if !remote_keys.contains(&key) {
                    removed += 1;
                    diff_lines.push(format!("- {} {}", key.0, key.1));
                }
            }
        }
        SpecSyncStrategy::KeepCustom => {
            for r in &remote.requests {
                let key = endpoint_key(r);
                if let Some(prev) = existing_map.get(&key) {
                    let (merged, changed) = merge_request_keep_custom(prev, r);
                    if changed {
                        updated += 1;
                        diff_lines.push(format!("~ {} {} (merged custom)", key.0, key.1));
                    } else {
                        preserved += 1;
                    }
                    merged_requests.push(merged);
                } else {
                    added += 1;
                    diff_lines.push(format!("+ {} {}", key.0, key.1));
                    merged_requests.push(r.clone());
                }
            }
            for prev in &curr.requests {
                let key = endpoint_key(prev);
                if !remote_keys.contains(&key) {
                    preserved += 1;
                    diff_lines.push(format!("= {} {} (custom preserved)", key.0, key.1));
                    merged_requests.push(prev.clone());
                }
            }
        }
        SpecSyncStrategy::AddOnly => {
            for prev in &curr.requests {
                preserved += 1;
                merged_requests.push(prev.clone());
            }
            for r in &remote.requests {
                let key = endpoint_key(r);
                if !existing_map.contains_key(&key) {
                    added += 1;
                    diff_lines.push(format!("+ {} {}", key.0, key.1));
                    merged_requests.push(r.clone());
                }
            }
        }
    }

    let merged_collection = CollectionFile {
        id: curr.id.clone(),
        name: if curr.name.is_empty() { remote.name.clone() } else { curr.name.clone() },
        file_name: if curr.file_name.is_empty() { remote.file_name.clone() } else { curr.file_name.clone() },
        description: if remote.description.is_empty() { curr.description.clone() } else { remote.description.clone() },
        auth: if matches!(curr.auth, AuthConfig::None) { remote.auth.clone() } else { curr.auth.clone() },
        headers: merge_headers_keep_custom(&curr.headers, &remote.headers),
        requests: merged_requests,
    };

    SpecSyncResult {
        strategy: strategy.as_str().into(),
        added,
        updated,
        preserved,
        removed,
        merged_collection,
        diff_lines,
    }
}

/// Fetches a remote OpenAPI 3 / Swagger 2 JSON or YAML spec and merges it into an existing collection.
pub async fn sync_remote_spec(req: SpecSyncRequest) -> Result<SpecSyncResult, ApiForgeError> {
    let strategy = SpecSyncStrategy::parse_str(&req.strategy)?;
    let parsed_url = url::Url::parse(req.url.trim())
        .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid spec sync URL: {e}")))?;
    if !matches!(parsed_url.scheme(), "http" | "https") {
        return Err(ApiForgeError::InvalidUrl(
            "spec sync URL must use http:// or https://".into(),
        ));
    }

    let existing = match req.existing_collection_json.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => Some(serde_json::from_str::<CollectionFile>(raw)?),
        _ => None,
    };

    let mut hdrs = HeaderMap::new();
    for h in req.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(h.key.trim().as_bytes()),
            HeaderValue::from_str(&h.value),
        ) {
            hdrs.append(name, val);
        }
    }

    let client = shared_client_with_tls(true, req.verify_tls)?;
    let resp = client
        .get(parsed_url.as_str())
        .headers(hdrs)
        .timeout(clamped_timeout(req.timeout_ms))
        .send()
        .await
        .map_err(|e| ApiForgeError::Http(format!("failed to fetch remote spec: {e}")))?;
    if !resp.status().is_success() {
        return Err(ApiForgeError::Http(format!(
            "remote spec returned HTTP {}",
            resp.status().as_u16()
        )));
    }
    let (raw_bytes, _) = read_response_body_capped(resp, MAX_RESPONSE_BODY_BYTES).await?;
    let raw_text = String::from_utf8(raw_bytes)
        .map_err(|e| ApiForgeError::InvalidInput(format!("remote spec is not valid UTF-8: {e}")))?;
    let remote = import_api_spec(&raw_text)?;

    Ok(merge_collections(existing.as_ref(), &remote, strategy))
}

#[cfg(test)]
#[path = "spec_sync_tests.rs"]
mod tests;
