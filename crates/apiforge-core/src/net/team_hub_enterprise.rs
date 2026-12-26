use std::collections::HashMap;
use std::net::IpAddr;
use std::num::NonZeroU32;
use std::path::Path;
use std::sync::PoisonError;

use ring::pbkdf2::{self, PBKDF2_HMAC_SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::models::CollectionFile;
use crate::net::redact::now_ms;
use crate::workspace::assets_store::{list_assets, save_asset};
use crate::workspace::yaml_store::{list_collections, save_collection};

use super::team_hub_extra::{merge_collection_files, persist_token, record_revision};
use super::{ct_eq, resolve_auth, TeamHubState, TeamRoleToken};

#[path = "team_hub_enterprise_client.rs"]
mod client;
pub use client::{
    team_hub_approve_proposal, team_hub_list_audit, team_hub_list_proposals, team_hub_login_user,
    team_hub_submit_proposal, team_hub_sync_encrypted_env,
};
use client::{b64_decode, hex_decode, hex_encode};

pub(super) const PBKDF2_ITERS: u32 = 100_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamUserInfo { pub id: String, pub username: String, pub role: String, pub created_at_ms: u64 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredTeamUser { pub id: String, pub username: String, pub role: String, pub created_at_ms: u64, pub salt_hex: String, pub hash_hex: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamLoginResult { pub ok: bool, pub username: String, pub role: String, pub token: String, #[serde(default)] pub error: Option<String> }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamAuditEntry { pub id: String, pub timestamp_ms: u64, pub actor: String, pub role: String, pub action: String, pub target: String, pub detail: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamProposal {
    #[serde(default)] pub id: String, pub title: String, pub collection_id: String, pub collection_name: String,
    #[serde(default)] pub author: String, #[serde(default)] pub status: String, #[serde(default)] pub created_at_ms: u64,
    pub collection_json: String, #[serde(default)] pub summary: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamHubAccessConfig { #[serde(default)] pub password: String, #[serde(default)] pub allowed_ips: Vec<String> }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncryptedEnvSyncResult {
    pub ok: bool, pub mode: String, #[serde(default)] pub env_json: String,
    #[serde(default)] pub ciphertext_b64: String, pub summary: String, #[serde(default)] pub error: Option<String>,
}

pub fn record_audit(workspace_root: &Path, actor: &str, role: &str, action: &str, target: &str, detail: &str) {
    let entry = TeamAuditEntry {
        id: format!("aud-{}", uuid::Uuid::new_v4().simple()),
        timestamp_ms: now_ms(),
        actor: if actor.trim().is_empty() { role.into() } else { actor.trim().into() },
        role: role.into(), action: action.into(), target: target.into(), detail: detail.into(),
    };
    if let Ok(val) = serde_json::to_value(&entry) { let _ = save_asset(workspace_root, "team_audit", &entry.id, &val); }
}

pub fn register_user_in_workspace(workspace_root: &Path, username: &str, password: &str, role: &str) -> Result<TeamUserInfo, ApiForgeError> {
    let uname = username.trim();
    if uname.is_empty() || password.is_empty() { return Err(ApiForgeError::InvalidInput("username and password are required".into())); }
    let norm_role = role.trim().to_ascii_lowercase();
    if !matches!(norm_role.as_str(), "admin" | "editor" | "viewer") {
        return Err(ApiForgeError::InvalidInput(format!("unsupported team role: {role}")));
    }
    let mut salt = [0u8; 16];
    SystemRandom::new().fill(&mut salt).map_err(|_| ApiForgeError::Server("RNG failure".into()))?;
    let mut hash = [0u8; 32];
    pbkdf2::derive(PBKDF2_HMAC_SHA256, NonZeroU32::new(PBKDF2_ITERS).unwrap(), &salt, password.as_bytes(), &mut hash);
    let existing = list_assets(workspace_root, "team_users").unwrap_or_default().into_iter()
        .filter_map(|v| serde_json::from_value::<StoredTeamUser>(v).ok())
        .find(|u| u.username.eq_ignore_ascii_case(uname));
    let id = existing.map(|u| u.id).unwrap_or_else(|| format!("usr-{}", uuid::Uuid::new_v4().simple()));
    let created_at_ms = now_ms();
    let stored = StoredTeamUser { id: id.clone(), username: uname.into(), role: norm_role.clone(), created_at_ms, salt_hex: hex_encode(&salt), hash_hex: hex_encode(&hash) };
    save_asset(workspace_root, "team_users", &id, &serde_json::to_value(&stored)?)?;
    record_audit(workspace_root, "system", "admin", "register_user", uname, &format!("role={norm_role}"));
    Ok(TeamUserInfo { id, username: uname.into(), role: norm_role, created_at_ms })
}

pub(super) fn check_access_policy(
    cfg: &TeamHubAccessConfig, peer_ip: IpAddr, headers: &HashMap<String, String>, query: &str,
) -> Option<(&'static str, Value)> {
    if !cfg.allowed_ips.is_empty() {
        let peer_s = peer_ip.to_string();
        let allowed = cfg.allowed_ips.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).any(|entry| {
            entry == "*" || entry == peer_s || (entry.eq_ignore_ascii_case("localhost") && peer_ip.is_loopback())
        });
        if !allowed { return Some(("403 Forbidden", json!({"error": "IP not in Team Hub allowlist", "ip": peer_s}))); }
    }
    let want_pwd = cfg.password.trim();
    if want_pwd.is_empty() { return None; }
    let hdr_pwd = headers.get("x-hub-password").map(String::as_str);
    let q_pwd = url::form_urlencoded::parse(query.as_bytes()).find(|(k, _)| k == "password" || k == "pwd").map(|(_, v)| v.into_owned());
    let basic_pwd = headers.get("authorization").and_then(|a| a.trim().strip_prefix("Basic ").or_else(|| a.trim().strip_prefix("basic ")))
        .and_then(b64_decode).and_then(|b| String::from_utf8(b).ok()).and_then(|s| s.split_once(':').map(|(_, p)| p.to_string()));
    let ok = hdr_pwd.is_some_and(|p| ct_eq(p, want_pwd)) || q_pwd.as_deref().is_some_and(|p| ct_eq(p, want_pwd)) || basic_pwd.as_deref().is_some_and(|p| ct_eq(p, want_pwd));
    if ok { None } else { Some(("401 Unauthorized", json!({"error": "Team Hub docs/mock password required"}))) }
}

pub(super) fn handle_enterprise_route(
    state: &TeamHubState, method: &str, path: &str, headers: &HashMap<String, String>, body: &[u8],
) -> Option<(&'static str, Value)> {
    match (method, path) {
        ("POST", "/api/auth/login") => Some(handle_login(state, body)),
        ("GET", "/api/audit") => {
            if resolve_auth(state, headers, None).is_none() { return Some(("401 Unauthorized", json!({"error":"unauthorized"}))); }
            let mut entries: Vec<TeamAuditEntry> = list_assets(&state.workspace_root, "team_audit").unwrap_or_default().into_iter().filter_map(|v| serde_json::from_value(v).ok()).collect();
            entries.sort_by(|a, b| b.timestamp_ms.cmp(&a.timestamp_ms));
            Some(("200 OK", json!({"entries": entries})))
        }
        ("GET", "/api/proposals") => {
            if resolve_auth(state, headers, None).is_none() { return Some(("401 Unauthorized", json!({"error":"unauthorized"}))); }
            let mut list: Vec<TeamProposal> = list_assets(&state.workspace_root, "team_proposals").unwrap_or_default().into_iter().filter_map(|v| serde_json::from_value(v).ok()).collect();
            list.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
            Some(("200 OK", json!({"proposals": list})))
        }
        ("POST", "/api/proposals") => Some(handle_submit_proposal(state, headers, body)),
        ("POST", "/api/proposals/approve") => Some(handle_approve_proposal(state, headers, body)),
        ("GET", "/api/environments/encrypted") => {
            if resolve_auth(state, headers, None).is_none() { return Some(("401 Unauthorized", json!({"error":"unauthorized"}))); }
            let found = list_assets(&state.workspace_root, "team_envs").unwrap_or_default().into_iter().next();
            let ct = found.as_ref().and_then(|v| v.get("ciphertextB64")).and_then(Value::as_str).unwrap_or("");
            Some(("200 OK", json!({"ok": true, "ciphertextB64": ct})))
        }
        ("POST", "/api/environments/encrypted") => {
            let Some((role, actor)) = resolve_auth(state, headers, None) else { return Some(("401 Unauthorized", json!({"error":"unauthorized"}))); };
            if !matches!(role.as_str(), "admin" | "editor") { return Some(("403 Forbidden", json!({"error":"editor or admin role required"}))); }
            let Ok(v) = serde_json::from_slice::<Value>(body) else { return Some(("400 Bad Request", json!({"error":"invalid JSON"}))); };
            let ct = v.get("ciphertextB64").and_then(Value::as_str).unwrap_or("").trim();
            if ct.is_empty() { return Some(("400 Bad Request", json!({"error":"ciphertextB64 required"}))); }
            let payload = json!({"id": "default", "ciphertextB64": ct, "updatedAtMs": now_ms(), "updatedBy": actor});
            match save_asset(&state.workspace_root, "team_envs", "default", &payload) {
                Ok(_) => { record_audit(&state.workspace_root, &actor, &role, "env_encrypted_push", "default", "synced encrypted env"); Some(("200 OK", json!({"ok": true, "ciphertextB64": ct}))) }
                Err(e) => Some(("500 Internal Server Error", json!({"error": e.to_string()}))),
            }
        }
        _ => None,
    }
}

fn handle_login(state: &TeamHubState, body: &[u8]) -> (&'static str, Value) {
    let Ok(v) = serde_json::from_slice::<Value>(body) else { return ("400 Bad Request", json!({"ok":false,"error":"invalid JSON"})); };
    let (uname, pwd) = (v.get("username").and_then(Value::as_str).unwrap_or("").trim(), v.get("password").and_then(Value::as_str).unwrap_or(""));
    let users: Vec<StoredTeamUser> = list_assets(&state.workspace_root, "team_users").unwrap_or_default().into_iter().filter_map(|x| serde_json::from_value(x).ok()).collect();
    let Some(user) = users.into_iter().find(|u| u.username.eq_ignore_ascii_case(uname)) else {
        return ("401 Unauthorized", json!({"ok":false,"username":uname,"role":"","token":"","error":"invalid username or password"}));
    };
    let (Some(salt), Some(hash)) = (hex_decode(&user.salt_hex), hex_decode(&user.hash_hex)) else {
        return ("500 Internal Server Error", json!({"ok":false,"error":"corrupted credential record"}));
    };
    if pbkdf2::verify(PBKDF2_HMAC_SHA256, NonZeroU32::new(PBKDF2_ITERS).unwrap(), &salt, pwd.as_bytes(), &hash).is_err() {
        return ("401 Unauthorized", json!({"ok":false,"username":uname,"role":"","token":"","error":"invalid username or password"}));
    }
    let tok = TeamRoleToken { id: uuid::Uuid::new_v4().to_string(), label: user.username.clone(), role: user.role.clone(), token: format!("afhub_{}", uuid::Uuid::new_v4().simple()), created_at_ms: now_ms() };
    state.tokens.lock().unwrap_or_else(PoisonError::into_inner).push(tok.clone());
    persist_token(&state.workspace_root, &tok);
    record_audit(&state.workspace_root, &user.username, &user.role, "login", &user.username, "issued session token");
    ("200 OK", serde_json::to_value(TeamLoginResult { ok: true, username: user.username, role: user.role, token: tok.token, error: None }).unwrap_or(Value::Null))
}

fn handle_submit_proposal(state: &TeamHubState, headers: &HashMap<String, String>, body: &[u8]) -> (&'static str, Value) {
    let Some((role, actor)) = resolve_auth(state, headers, None) else { return ("401 Unauthorized", json!({"error":"unauthorized"})); };
    if !matches!(role.as_str(), "admin" | "editor") { return ("403 Forbidden", json!({"error":"editor or admin role required"})); }
    let Ok(mut prop) = serde_json::from_slice::<TeamProposal>(body) else { return ("400 Bad Request", json!({"error":"invalid proposal JSON"})); };
    if prop.id.trim().is_empty() { prop.id = format!("pr-{}", uuid::Uuid::new_v4().simple()); }
    if prop.author.trim().is_empty() { prop.author = actor.clone(); }
    prop.status = "open".into();
    if prop.created_at_ms == 0 { prop.created_at_ms = now_ms(); }
    let val = serde_json::to_value(&prop).unwrap_or(Value::Null);
    match save_asset(&state.workspace_root, "team_proposals", &prop.id, &val) {
        Ok(saved) => { record_audit(&state.workspace_root, &actor, &role, "submit_proposal", &prop.id, &prop.title); ("200 OK", saved) }
        Err(e) => ("500 Internal Server Error", json!({"error": e.to_string()})),
    }
}

fn handle_approve_proposal(state: &TeamHubState, headers: &HashMap<String, String>, body: &[u8]) -> (&'static str, Value) {
    let Some((role, actor)) = resolve_auth(state, headers, None) else { return ("401 Unauthorized", json!({"error":"unauthorized"})); };
    if role != "admin" { return ("403 Forbidden", json!({"error":"admin role required to approve proposals"})); }
    let Ok(v) = serde_json::from_slice::<Value>(body) else { return ("400 Bad Request", json!({"error":"invalid JSON"})); };
    let pid = v.get("id").or_else(|| v.get("proposalId")).and_then(Value::as_str).unwrap_or("").trim();
    let Some(mut prop) = list_assets(&state.workspace_root, "team_proposals").unwrap_or_default().into_iter().filter_map(|x| serde_json::from_value::<TeamProposal>(x).ok()).find(|p| p.id == pid) else {
        return ("404 Not Found", json!({"error":"proposal not found"}));
    };
    let incoming: CollectionFile = match serde_json::from_str(&prop.collection_json) {
        Ok(c) => c, Err(e) => return ("400 Bad Request", json!({"error":format!("invalid collectionJson in proposal: {e}")})),
    };
    let existing = list_collections(&state.workspace_root).unwrap_or_default().into_iter()
        .find(|c| (!incoming.id.is_empty() && c.id == incoming.id) || (!incoming.file_name.is_empty() && c.file_name == incoming.file_name));
    let merged = merge_collection_files(existing, incoming);
    let saved_col = match save_collection(&state.workspace_root, &merged) { Ok(c) => c, Err(e) => return ("500 Internal Server Error", json!({"error": e.to_string()})) };
    record_revision(&state.workspace_root, &saved_col, &actor, &role);
    prop.status = "approved".into();
    let _ = save_asset(&state.workspace_root, "team_proposals", &prop.id, &serde_json::to_value(&prop).unwrap_or(Value::Null));
    record_audit(&state.workspace_root, &actor, &role, "approve_proposal", &prop.id, &saved_col.name);
    ("200 OK", json!({"ok": true, "proposal": prop, "collection": saved_col}))
}

#[cfg(test)]
#[path = "team_hub_enterprise_tests.rs"]
mod tests;
