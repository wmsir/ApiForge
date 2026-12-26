use std::collections::HashMap;
use std::net::{IpAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio_rustls::TlsAcceptor;

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, CollectionFile, MockRule};
use crate::net::http_client::{read_response_body_capped, shared_client, shared_client_with_tls};
use crate::net::proxy_ca::ProxyCaManager;
use crate::net::redact::{now_ms, sanitize_header_name, sanitize_header_value};
use crate::workspace::assets_store::{delete_asset, list_assets, save_asset};

use super::{TeamHubSyncRequest, TeamHubSyncResult, TeamRoleToken};

const TRY_IT_TIMEOUT: Duration = Duration::from_secs(15);
const TRY_IT_MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const CLIENT_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamHubRevision {
    pub id: String,
    pub collection_id: String,
    pub collection_name: String,
    pub revision: u64,
    pub author: String,
    pub role: String,
    pub timestamp_ms: u64,
    pub request_count: usize,
}

#[derive(Clone)]
pub struct TeamHubStartOptions {
    pub port: u16,
    pub title: String,
    pub workspace_root: PathBuf,
    pub docs_html: String,
    pub mock_rules: Vec<MockRule>,
    pub tls_enabled: bool,
    pub ca: Option<Arc<ProxyCaManager>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TryItRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Value,
    #[serde(default)]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TryItResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub duration_ms: u64,
}

pub(super) fn detect_lan_ipv4() -> String {
    match UdpSocket::bind("0.0.0.0:0").ok().and_then(|s| s.connect("8.8.8.8:80").ok().and_then(|()| s.local_addr().ok())).map(|a| a.ip()) {
        Some(IpAddr::V4(v4)) if !v4.is_loopback() && !v4.is_unspecified() => v4.to_string(),
        _ => "127.0.0.1".into(),
    }
}

pub(super) async fn hub_request(method: reqwest::Method, hub_url: &str, path: &str, token: &str, json_body: Option<String>) -> Result<(u16, String), ApiForgeError> {
    let base = hub_url.trim().trim_end_matches('/');
    let parsed = url::Url::parse(base).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid hub URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") { return Err(ApiForgeError::InvalidUrl("hub URL must use http:// or https://".into())); }
    let client = if parsed.scheme() == "https" { shared_client_with_tls(false, false)? } else { shared_client(false)? };
    let mut b = client.request(method, format!("{base}{path}")).bearer_auth(token.trim()).timeout(CLIENT_TIMEOUT);
    if let Some(body) = json_body { b = b.header(reqwest::header::CONTENT_TYPE, "application/json").body(body); }
    let resp = b.send().await.map_err(|e| ApiForgeError::Http(e.to_string()))?;
    Ok((resp.status().as_u16(), resp.text().await.map_err(|e| ApiForgeError::Http(e.to_string()))?))
}

pub(super) fn sync_err(status: u16, val: &Value, text: &str, label: &str) -> TeamHubSyncResult {
    let detail = val.get("error").and_then(Value::as_str).unwrap_or(text.trim());
    TeamHubSyncResult { ok: false, role: val.get("role").and_then(Value::as_str).unwrap_or("").into(), summary: format!("{label} (HTTP {status})"), collections: Vec::new(), comments: Vec::new(), error: Some(format!("HTTP {status}: {detail}")) }
}

pub(super) fn load_persisted_tokens(workspace_root: &Path) -> Vec<TeamRoleToken> {
    match list_assets(workspace_root, "team_tokens") {
        Ok(items) => items.into_iter().filter_map(|v| serde_json::from_value::<TeamRoleToken>(v).ok())
            .filter(|t| !t.id.trim().is_empty() && !t.token.trim().is_empty()).collect(),
        Err(err) => { log::warn!("team_tokens load fallback to in-memory: {err}"); Vec::new() }
    }
}

pub(super) fn persist_token(workspace_root: &Path, tok: &TeamRoleToken) {
    if let Ok(val) = serde_json::to_value(tok) {
        if let Err(err) = save_asset(workspace_root, "team_tokens", &tok.id, &val) {
            log::warn!("failed to persist team token {}: {err}", tok.id);
        }
    }
}

pub(super) fn remove_persisted_token(workspace_root: &Path, token_id: &str) {
    if let Err(err) = delete_asset(workspace_root, "team_tokens", token_id) {
        log::warn!("failed to remove persisted team token {token_id}: {err}");
    }
}

pub(super) fn list_revisions(workspace_root: &Path, collection_id: Option<&str>) -> Vec<TeamHubRevision> {
    let mut revs: Vec<TeamHubRevision> = list_assets(workspace_root, "collection_history")
        .unwrap_or_default().into_iter().filter_map(|v| serde_json::from_value::<TeamHubRevision>(v).ok())
        .filter(|r| collection_id.is_none_or(|want| r.collection_id == want)).collect();
    revs.sort_by(|a, b| b.timestamp_ms.cmp(&a.timestamp_ms).then_with(|| b.revision.cmp(&a.revision)));
    revs
}

pub(super) fn record_revision(workspace_root: &Path, col: &CollectionFile, author: &str, role: &str) -> Option<TeamHubRevision> {
    let next_rev = list_revisions(workspace_root, Some(&col.id)).iter().map(|r| r.revision).max().unwrap_or(0).saturating_add(1);
    let rev = TeamHubRevision {
        id: format!("rev-{}-{next_rev}", uuid::Uuid::new_v4().simple()),
        collection_id: col.id.clone(), collection_name: col.name.clone(), revision: next_rev,
        author: if author.trim().is_empty() { role.to_string() } else { author.trim().to_string() },
        role: role.to_string(), timestamp_ms: now_ms(), request_count: col.requests.len(),
    };
    let val = serde_json::to_value(&rev).ok()?;
    if let Err(err) = save_asset(workspace_root, "collection_history", &rev.id, &val) {
        log::warn!("failed to persist collection revision {}: {err}", rev.id);
    }
    Some(rev)
}

/// Merges an incoming collection into an existing one by request `id` so concurrent requests are preserved.
pub(super) fn merge_collection_files(existing: Option<CollectionFile>, incoming: CollectionFile) -> CollectionFile {
    let Some(mut base) = existing else { return incoming; };
    if !incoming.name.trim().is_empty() { base.name = incoming.name; }
    if !incoming.description.trim().is_empty() { base.description = incoming.description; }
    if !matches!(incoming.auth, AuthConfig::None | AuthConfig::Inherit) { base.auth = incoming.auth; }
    if !incoming.headers.is_empty() { base.headers = incoming.headers; }
    if !incoming.file_name.trim().is_empty() && base.file_name.trim().is_empty() { base.file_name = incoming.file_name; }
    for req in incoming.requests {
        if !req.id.trim().is_empty() {
            if let Some(slot) = base.requests.iter_mut().find(|r| r.id == req.id) { *slot = req; continue; }
        }
        base.requests.push(req);
    }
    base
}

pub(super) fn build_hub_tls_acceptor(workspace_root: &Path, ca: Option<Arc<ProxyCaManager>>, host: &str) -> Result<TlsAcceptor, ApiForgeError> {
    let mgr = ca.unwrap_or_else(|| Arc::new(ProxyCaManager::new(Some(workspace_root.to_path_buf()))));
    let mut cfg = (*mgr.server_config_for_host(host)?).clone();
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(TlsAcceptor::from(Arc::new(cfg)))
}

pub(super) fn is_blocked_ssrf_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() || v4.is_multicast() || v4.is_broadcast(),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() { return is_blocked_ssrf_ip(IpAddr::V4(mapped)); }
            v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

pub(super) fn is_blocked_ssrf_host(host: &str) -> bool {
    let h = host.trim().trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_ascii_lowercase();
    if h.is_empty() || h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h == "metadata" || h == "metadata.google.internal" {
        return true;
    }
    h.parse::<IpAddr>().is_ok_and(is_blocked_ssrf_ip)
}

fn parse_try_it_headers(val: &Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    match val {
        Value::Object(map) => for (k, v) in map {
            if let Some(s) = v.as_str() { out.push((k.clone(), s.to_string())); } else if !v.is_null() { out.push((k.clone(), v.to_string())); }
        },
        Value::Array(arr) => for item in arr {
            if !item.get("enabled").and_then(Value::as_bool).unwrap_or(true) { continue; }
            let k = item.get("key").and_then(Value::as_str).unwrap_or("");
            if !k.trim().is_empty() { out.push((k.to_string(), item.get("value").and_then(Value::as_str).unwrap_or("").to_string())); }
        },
        _ => {}
    }
    out
}

pub(super) async fn execute_try_it(req: TryItRequest) -> Result<TryItResponse, (u16, String)> {
    let method = reqwest::Method::from_bytes(req.method.trim().to_ascii_uppercase().as_bytes())
        .map_err(|_| (400u16, format!("unsupported HTTP method: {}", req.method)))?;
    let parsed = url::Url::parse(req.url.trim()).map_err(|e| (400u16, format!("invalid target URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") { return Err((400, "try-it URL must use http:// or https://".into())); }
    let host = parsed.host_str().ok_or_else(|| (400u16, "target URL missing host".to_string()))?;
    if is_blocked_ssrf_host(host) { return Err((403, "blocked target host (loopback/link-local SSRF protection)".into())); }
    let port = parsed.port_or_known_default().unwrap_or(80);
    if let Ok(addrs) = tokio::net::lookup_host((host, port)).await {
        for addr in addrs {
            if is_blocked_ssrf_ip(addr.ip()) { return Err((403, "blocked resolved IP (loopback/link-local SSRF protection)".into())); }
        }
    }
    let client = shared_client(false).map_err(|e| (500u16, e.to_string()))?;
    let mut builder = client.request(method, parsed).timeout(TRY_IT_TIMEOUT);
    for (rk, rv) in parse_try_it_headers(&req.headers) {
        let k = sanitize_header_name(&rk);
        let lower = k.to_ascii_lowercase();
        if k.is_empty() || matches!(lower.as_str(), "host" | "content-length" | "connection") { continue; }
        builder = builder.header(k, sanitize_header_value(&rv));
    }
    if let Some(body) = req.body.filter(|b| !b.is_empty()) { builder = builder.body(body); }
    let started = Instant::now();
    let resp = builder.send().await.map_err(|e| (502u16, format!("upstream try-it failed: {e}")))?;
    let status = resp.status().as_u16();
    let headers: HashMap<String, String> = resp.headers().iter().map(|(k, v)| (k.as_str().to_string(), v.to_str().unwrap_or("").to_string())).collect();
    let (bytes, _) = read_response_body_capped(resp, TRY_IT_MAX_BODY_BYTES).await.map_err(|e| (502u16, e.to_string()))?;
    Ok(TryItResponse { status, headers, body: String::from_utf8_lossy(&bytes).into_owned(), duration_ms: started.elapsed().as_millis() as u64 })
}

/// Pushes a collection to Team Hub using request-ID merge semantics so concurrent changes are preserved.
pub async fn team_hub_merge_collection(req: TeamHubSyncRequest) -> Result<TeamHubSyncResult, ApiForgeError> {
    let payload = req.collection_json.trim();
    if payload.is_empty() || serde_json::from_str::<Value>(payload).is_err() {
        return Err(ApiForgeError::InvalidInput("collectionJson must be valid JSON".into()));
    }
    let (status, text) = hub_request(reqwest::Method::POST, &req.hub_url, "/api/collections/merge", &req.token, Some(payload.to_string())).await?;
    let val: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !(200..300).contains(&status) { return Ok(sync_err(status, &val, &text, "Merge rejected")); }
    let col = val.get("collection").cloned();
    let name = col.as_ref().and_then(|c| c.get("name")).and_then(Value::as_str).unwrap_or("collection");
    let count = val.get("mergedRequests").and_then(Value::as_u64).unwrap_or(0);
    Ok(TeamHubSyncResult { ok: true, role: val.get("role").and_then(Value::as_str).unwrap_or("").into(), summary: format!("Merged {name} ({count} requests)"), collections: col.into_iter().collect(), comments: Vec::new(), error: None })
}

/// Fetches collection revision history snapshots from Team Hub (`GET /api/history`).
pub async fn team_hub_fetch_history(hub_url: &str, token: &str) -> Result<Vec<TeamHubRevision>, ApiForgeError> {
    let (status, text) = hub_request(reqwest::Method::GET, hub_url, "/api/history", token, None).await?;
    if !(200..300).contains(&status) { return Err(ApiForgeError::Http(format!("HTTP {status}: {}", text.trim()))); }
    let val: Value = serde_json::from_str(&text)?;
    let arr = if val.is_array() { val } else { val.get("revisions").cloned().unwrap_or_else(|| Value::Array(Vec::new())) };
    Ok(serde_json::from_value(arr)?)
}

#[cfg(test)]
mod extra_tests {
    use super::*;

    #[test]
    fn blocks_loopback_link_local_and_metadata_ssrf_targets() {
        for bad in ["127.0.0.1", "localhost", "api.localhost", "169.254.169.254", "::1", "[fe80::1]", "::ffff:127.0.0.1", "metadata.google.internal"] {
            assert!(is_blocked_ssrf_host(bad), "expected SSRF block for {bad}");
        }
        for ok in ["api.example.com", "192.168.1.25", "10.0.0.5"] {
            assert!(!is_blocked_ssrf_host(ok), "expected allowed host for {ok}");
        }
    }
}
