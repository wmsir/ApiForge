use std::{collections::HashMap, fmt::Write as _, path::PathBuf, sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex, PoisonError}, time::Duration};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::{io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt}, net::TcpListener, sync::{broadcast, watch, Semaphore}, task::JoinHandle};
use crate::{error::ApiForgeError, models::{CollectionFile, MockRule}};
use crate::net::redact::{now_ms, sanitize_header_name, sanitize_header_value};
use crate::workspace::{assets_store::{list_assets, save_asset}, yaml_store::{list_collections, save_collection}};

#[path = "team_hub_extra.rs"]
mod team_hub_extra;
#[path = "team_hub_enterprise.rs"]
pub mod team_hub_enterprise;
use team_hub_extra::{detect_lan_ipv4, hub_request, sync_err};
pub use team_hub_extra::{team_hub_fetch_history, team_hub_merge_collection, TeamHubRevision, TeamHubStartOptions, TryItRequest, TryItResponse};
pub use team_hub_enterprise::{team_hub_approve_proposal, team_hub_list_audit, team_hub_list_proposals, team_hub_login_user, team_hub_submit_proposal, team_hub_sync_encrypted_env, EncryptedEnvSyncResult, TeamAuditEntry, TeamHubAccessConfig, TeamLoginResult, TeamProposal, TeamUserInfo};

const MAX_HUB_CONNS: usize = 64;
const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const CORS_HDR: &str = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Authorization, Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS\r\n";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamRoleToken { pub id: String, pub label: String, pub role: String, pub token: String, pub created_at_ms: u64 }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamHubStatus { pub running: bool, pub port: u16, pub url: String, pub local_url: String, pub title: String, pub sync_hits: u64, pub tokens: Vec<TeamRoleToken>, pub mock_rules_count: usize, #[serde(default)] pub tls_enabled: bool }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointComment { #[serde(default)] pub id: String, pub collection_id: String, pub request_id: String, pub author: String, #[serde(default)] pub role: String, pub body: String, #[serde(default)] pub resolved: bool, #[serde(default)] pub created_at_ms: u64 }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamHubSyncRequest { pub hub_url: String, pub token: String, #[serde(default)] pub collection_json: String }
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamHubSyncResult { pub ok: bool, pub role: String, pub summary: String, pub collections: Vec<Value>, pub comments: Vec<EndpointComment>, #[serde(default)] pub error: Option<String> }

struct TeamHubState { workspace_root: PathBuf, docs_html: Vec<u8>, mock_rules: Vec<MockRule>, tokens: Arc<Mutex<Vec<TeamRoleToken>>>, access_policy: Arc<Mutex<TeamHubAccessConfig>>, sync_hits: Arc<AtomicU64>, events_tx: broadcast::Sender<String>, shutdown_rx: watch::Receiver<bool> }
struct TeamHubHandle { port: u16, url: String, local_url: String, title: String, sync_hits: Arc<AtomicU64>, mock_rules_count: usize, tls_enabled: bool, shutdown_tx: watch::Sender<bool>, task: JoinHandle<()> }
#[derive(Default)]
pub struct TeamHubService { inner: Mutex<Option<TeamHubHandle>>, tokens: Arc<Mutex<Vec<TeamRoleToken>>>, access_policy: Arc<Mutex<TeamHubAccessConfig>>, workspace_root: Mutex<Option<PathBuf>> }
struct RawReq { method: String, path: String, query: String, headers: HashMap<String, String>, body: Vec<u8> }

fn ct_eq(a: &str, b: &str) -> bool { a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0 }
fn resolve_auth(state: &TeamHubState, headers: &HashMap<String, String>, query_tok: Option<&str>) -> Option<(String, String)> {
    let bearer = headers.get("authorization").map(String::as_str).map(str::trim)
        .and_then(|a| a.get(..7).filter(|p| p.eq_ignore_ascii_case("bearer ")).and_then(|_| a.get(7..)))
        .map(str::trim).filter(|t| !t.is_empty());
    let candidate = bearer.or(query_tok)?;
    state.tokens.lock().unwrap_or_else(PoisonError::into_inner).iter().find(|t| ct_eq(&t.token, candidate)).map(|t| (t.role.clone(), t.label.clone()))
}
fn status_reason(code: u16) -> &'static str { match code { 200 => "OK", 201 => "Created", 204 => "No Content", 400 => "Bad Request", 401 => "Unauthorized", 403 => "Forbidden", 404 => "Not Found", 413 => "Payload Too Large", 500 => "Internal Server Error", 502 => "Bad Gateway", _ => "OK" } }
async fn write_resp<S: AsyncWrite + Unpin>(stream: &mut S, status: &str, ct: &str, extra: &str, body: &[u8]) {
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n{extra}Connection: close\r\n\r\n", body.len());
    if tokio::time::timeout(IO_TIMEOUT, stream.write_all(head.as_bytes())).await.is_err() { return; }
    if !body.is_empty() { let _ = tokio::time::timeout(IO_TIMEOUT, stream.write_all(body)).await; }
    let _ = tokio::time::timeout(IO_TIMEOUT, stream.flush()).await;
    let _ = stream.shutdown().await;
}
async fn write_json<S: AsyncWrite + Unpin>(stream: &mut S, status: &str, val: &Value) {
    let body = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    write_resp(stream, status, "application/json; charset=utf-8", CORS_HDR, &body).await;
}
async fn read_http_req<S: AsyncRead + Unpin>(stream: &mut S) -> Result<Option<RawReq>, &'static str> {
    let (mut buf, mut chunk, mut hdr_end) = (Vec::with_capacity(2048), [0u8; 2048], None);
    while hdr_end.is_none() {
        let Ok(Ok(n)) = tokio::time::timeout(IO_TIMEOUT, stream.read(&mut chunk)).await else { return Ok(None) };
        if n == 0 { return Ok(None); }
        buf.extend_from_slice(&chunk[..n]);
        hdr_end = buf.windows(4).position(|w| w == b"\r\n\r\n");
        if hdr_end.is_none() && buf.len() > MAX_HEADER_BYTES { return Err("431 Request Header Fields Too Large"); }
    }
    let end = hdr_end.unwrap_or(0);
    let head_str = String::from_utf8_lossy(&buf[..end]);
    let mut lines = head_str.lines();
    let mut first = lines.next().unwrap_or("").split_whitespace();
    let (method, target) = (first.next().unwrap_or("").to_ascii_uppercase(), first.next().unwrap_or("/"));
    let (path, query) = target.split_once('?').map_or_else(|| (target.to_string(), String::new()), |(p, q)| (p.into(), q.into()));
    let mut headers: HashMap<String, String> = HashMap::new();
    for line in lines { if let Some((k, v)) = line.split_once(':') { headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string()); } }
    let content_len = headers.get("content-length").and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
    if content_len > MAX_BODY_BYTES { return Err("413 Payload Too Large"); }
    let mut body = buf.get(end + 4..).unwrap_or(&[]).to_vec();
    while body.len() < content_len {
        let want = (content_len - body.len()).min(chunk.len());
        match tokio::time::timeout(IO_TIMEOUT, stream.read(&mut chunk[..want])).await { Ok(Ok(n)) if n > 0 => body.extend_from_slice(&chunk[..n]), _ => break }
    }
    body.truncate(content_len);
    Ok(Some(RawReq { method, path, query, headers, body }))
}
fn norm_path(p: &str) -> &str { let t = p.trim().trim_end_matches('/'); if t.is_empty() && p.trim().starts_with('/') { "/" } else { t } }
async fn handle_mock_route<S: AsyncWrite + Unpin>(stream: &mut S, state: &TeamHubState, method: &str, path: &str) {
    let sub = path.strip_prefix("/mock").unwrap_or("/");
    let mock_path = if sub.is_empty() { "/" } else { sub };
    let nr = norm_path(mock_path);
    let matched = state.mock_rules.iter().find(|r| {
        if !r.enabled || (!r.method.eq_ignore_ascii_case("ANY") && !r.method.eq_ignore_ascii_case(method)) { return false; }
        let rp = norm_path(&r.path);
        if r.match_prefix { rp == "/" || nr == rp || (nr.starts_with(rp) && nr.as_bytes().get(rp.len()) == Some(&b'/')) } else { nr == rp }
    });
    let Some(rule) = matched else { write_json(stream, "404 Not Found", &json!({"error":"no mock route matched","method":method,"path":mock_path})).await; return; };
    if rule.delay_ms > 0 { tokio::time::sleep(Duration::from_millis(rule.delay_ms.min(10_000))).await; }
    let (code, mut ct, mut extra, mut has_acao) = (rule.status.clamp(100, 599), "application/json; charset=utf-8".to_string(), String::new(), false);
    for h in rule.headers.iter().filter(|h| h.enabled) {
        let k = sanitize_header_name(&h.key);
        if k.is_empty() || k.eq_ignore_ascii_case("content-length") { continue; }
        let v = sanitize_header_value(&h.value);
        if k.eq_ignore_ascii_case("content-type") { ct = v; continue; }
        if k.eq_ignore_ascii_case("access-control-allow-origin") { has_acao = true; }
        let _ = write!(extra, "{k}: {v}\r\n");
    }
    if !has_acao { extra.push_str(CORS_HDR); }
    write_resp(stream, &format!("{code} {}", status_reason(code)), &ct, &extra, rule.body.as_bytes()).await;
}
async fn handle_sse<S: AsyncWrite + Unpin>(stream: &mut S, state: &TeamHubState, role: &str) {
    let head = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\n{CORS_HDR}Connection: keep-alive\r\n\r\nevent: connected\ndata: {{\"role\":\"{role}\"}}\n\n");
    if tokio::time::timeout(IO_TIMEOUT, stream.write_all(head.as_bytes())).await.is_err() { return; }
    let (mut rx, mut stop_rx) = (state.events_tx.subscribe(), state.shutdown_rx.clone());
    loop {
        tokio::select! {
            changed = stop_rx.changed() => if changed.is_err() || *stop_rx.borrow() { break; },
            msg = rx.recv() => match msg {
                Ok(ev) => if tokio::time::timeout(IO_TIMEOUT, stream.write_all(ev.as_bytes())).await.is_err() { break; },
                Err(broadcast::error::RecvError::Lagged(_)) => continue, Err(broadcast::error::RecvError::Closed) => break,
            },
            _ = tokio::time::sleep(Duration::from_secs(20)) => if tokio::time::timeout(IO_TIMEOUT, stream.write_all(b": keepalive\n\n")).await.is_err() { break; },
        }
    }
}
async fn handle_conn<S: AsyncRead + AsyncWrite + Unpin>(mut stream: S, state: Arc<TeamHubState>, peer_ip: std::net::IpAddr) {
    let req = match read_http_req(&mut stream).await { Ok(Some(r)) => r, Ok(None) => return, Err(st) => { write_json(&mut stream, st, &json!({"error":st})).await; return; } };
    if req.method == "OPTIONS" { write_resp(&mut stream, "204 No Content", "text/plain; charset=utf-8", CORS_HDR, b"").await; return; }
    if req.path == "/" || req.path == "/index.html" || req.path == "/mock" || req.path.starts_with("/mock/") {
        let pol = state.access_policy.lock().unwrap_or_else(PoisonError::into_inner).clone();
        if let Some((st, val)) = team_hub_enterprise::check_access_policy(&pol, peer_ip, &req.headers, &req.query) { write_json(&mut stream, st, &val).await; return; }
    }
    if req.path == "/mock" || req.path.starts_with("/mock/") { handle_mock_route(&mut stream, &state, &req.method, &req.path).await; return; }
    if let Some((st, val)) = team_hub_enterprise::handle_enterprise_route(&state, &req.method, &req.path, &req.headers, &req.body) { write_json(&mut stream, st, &val).await; return; }
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/" | "/index.html") => write_resp(&mut stream, "200 OK", "text/html; charset=utf-8", "", &state.docs_html).await,
        ("GET", "/health") => write_json(&mut stream, "200 OK", &json!({"ok":true,"service":"apiforge-team-hub"})).await,
        ("GET", "/api/workspace") => {
            let Some((role, _)) = resolve_auth(&state, &req.headers, None) else { write_json(&mut stream, "401 Unauthorized", &json!({"error":"unauthorized"})).await; return; };
            state.sync_hits.fetch_add(1, Ordering::Relaxed);
            match list_collections(&state.workspace_root) {
                Ok(cols) => write_json(&mut stream, "200 OK", &json!({"role":role,"collections":cols,"comments":list_assets(&state.workspace_root, "comments").unwrap_or_default()})).await,
                Err(e) => write_json(&mut stream, "500 Internal Server Error", &json!({"error":e.to_string()})).await,
            }
        }
        ("POST", "/api/collections" | "/api/collections/merge") => {
            let Some((role, author)) = resolve_auth(&state, &req.headers, None) else { write_json(&mut stream, "401 Unauthorized", &json!({"error":"unauthorized"})).await; return; };
            if !matches!(role.as_str(), "admin" | "editor") { write_json(&mut stream, "403 Forbidden", &json!({"error":"forbidden: editor or admin role required","role":role})).await; return; }
            let incoming: CollectionFile = match serde_json::from_slice(&req.body) { Ok(c) => c, Err(e) => { write_json(&mut stream, "400 Bad Request", &json!({"error":format!("invalid collection JSON: {e}")})).await; return; } };
            let is_merge = req.path == "/api/collections/merge";
            let target = if is_merge {
                let existing = list_collections(&state.workspace_root).unwrap_or_default().into_iter().find(|c| (!incoming.id.is_empty() && c.id == incoming.id) || (!incoming.file_name.is_empty() && c.file_name == incoming.file_name));
                team_hub_extra::merge_collection_files(existing, incoming)
            } else { incoming };
            match save_collection(&state.workspace_root, &target) {
                Ok(saved) => { let rev = team_hub_extra::record_revision(&state.workspace_root, &saved, &author, &role); state.sync_hits.fetch_add(1, Ordering::Relaxed); let _ = state.events_tx.send(format!("event: collection_updated\ndata: {}\n\n", json!({"id":saved.id,"name":saved.name,"role":role,"merged":is_merge}))); write_json(&mut stream, "200 OK", &json!({"ok":true,"role":role,"collection":saved,"mergedRequests":saved.requests.len(),"revision":rev})).await; }
                Err(e) => write_json(&mut stream, "500 Internal Server Error", &json!({"error":e.to_string()})).await,
            }
        }
        ("GET", "/api/history") => {
            let Some((role, _)) = resolve_auth(&state, &req.headers, None) else { write_json(&mut stream, "401 Unauthorized", &json!({"error":"unauthorized"})).await; return; };
            let cid = url::form_urlencoded::parse(req.query.as_bytes()).find(|(k, _)| k == "collectionId").map(|(_, v)| v.into_owned());
            write_json(&mut stream, "200 OK", &json!({"role":role,"revisions":team_hub_extra::list_revisions(&state.workspace_root, cid.as_deref())})).await;
        }
        ("POST", "/api/try-it") => {
            if resolve_auth(&state, &req.headers, None).is_none() { write_json(&mut stream, "401 Unauthorized", &json!({"error":"unauthorized"})).await; return; }
            let tr_req: TryItRequest = match serde_json::from_slice(&req.body) { Ok(r) => r, Err(e) => { write_json(&mut stream, "400 Bad Request", &json!({"error":format!("invalid try-it JSON: {e}")})).await; return; } };
            match team_hub_extra::execute_try_it(tr_req).await {
                Ok(res) => write_json(&mut stream, "200 OK", &serde_json::to_value(res).unwrap_or(Value::Null)).await,
                Err((code, msg)) => write_json(&mut stream, &format!("{code} {}", status_reason(code)), &json!({"error":msg})).await,
            }
        }
        ("GET", "/api/comments") => {
            let Some((role, _)) = resolve_auth(&state, &req.headers, None) else { write_json(&mut stream, "401 Unauthorized", &json!({"error":"unauthorized"})).await; return; };
            write_json(&mut stream, "200 OK", &json!({"role":role,"comments":list_assets(&state.workspace_root, "comments").unwrap_or_default()})).await;
        }
        ("POST", "/api/comments") => {
            let Some((role, _)) = resolve_auth(&state, &req.headers, None) else { write_json(&mut stream, "401 Unauthorized", &json!({"error":"unauthorized"})).await; return; };
            if !matches!(role.as_str(), "admin" | "editor") { write_json(&mut stream, "403 Forbidden", &json!({"error":"forbidden: editor or admin role required","role":role})).await; return; }
            let mut cmt: EndpointComment = match serde_json::from_slice(&req.body) { Ok(c) => c, Err(e) => { write_json(&mut stream, "400 Bad Request", &json!({"error":format!("invalid comment JSON: {e}")})).await; return; } };
            if cmt.id.trim().is_empty() { cmt.id = uuid::Uuid::new_v4().to_string(); }
            if cmt.role.trim().is_empty() { cmt.role = role; }
            if cmt.created_at_ms == 0 { cmt.created_at_ms = now_ms(); }
            let val = serde_json::to_value(&cmt).unwrap_or(Value::Null);
            match save_asset(&state.workspace_root, "comments", &cmt.id, &val) {
                Ok(saved) => { state.sync_hits.fetch_add(1, Ordering::Relaxed); let _ = state.events_tx.send(format!("event: comment_added\ndata: {saved}\n\n")); write_json(&mut stream, "200 OK", &saved).await; }
                Err(e) => write_json(&mut stream, "500 Internal Server Error", &json!({"error":e.to_string()})).await,
            }
        }
        ("GET", "/api/events") => {
            let q_tok = url::form_urlencoded::parse(req.query.as_bytes()).find(|(k, _)| k == "token").map(|(_, v)| v.into_owned());
            let Some((role, _)) = resolve_auth(&state, &req.headers, q_tok.as_deref()) else { write_json(&mut stream, "401 Unauthorized", &json!({"error":"unauthorized"})).await; return; };
            handle_sse(&mut stream, &state, &role).await;
        }
        _ => write_json(&mut stream, "404 Not Found", &json!({"error":"not found"})).await,
    }
}

impl TeamHubService {
    fn take_handle(&self) -> Option<TeamHubHandle> { self.inner.lock().unwrap_or_else(PoisonError::into_inner).take() }
    pub async fn start(&self, port: u16, title: String, workspace_root: PathBuf, docs_html: String, mock_rules: Vec<MockRule>) -> Result<TeamHubStatus, ApiForgeError> {
        self.start_with_options(TeamHubStartOptions { port, title, workspace_root, docs_html, mock_rules, tls_enabled: false, ca: None }).await
    }
    pub async fn start_with_options(&self, opts: TeamHubStartOptions) -> Result<TeamHubStatus, ApiForgeError> {
        if let Some(prev) = self.take_handle() { let _ = prev.shutdown_tx.send(true); let _ = tokio::time::timeout(Duration::from_secs(1), prev.task).await; }
        *self.workspace_root.lock().unwrap_or_else(PoisonError::into_inner) = Some(opts.workspace_root.clone());
        {
            let mut g = self.tokens.lock().unwrap_or_else(PoisonError::into_inner);
            for loaded in team_hub_extra::load_persisted_tokens(&opts.workspace_root) { if !g.iter().any(|t| t.id == loaded.id) { g.push(loaded); } }
            if g.is_empty() {
                let admin = TeamRoleToken { id: uuid::Uuid::new_v4().to_string(), label: "Workspace Admin".into(), role: "admin".into(), token: format!("afhub_{}", uuid::Uuid::new_v4().simple()), created_at_ms: now_ms() };
                team_hub_extra::persist_token(&opts.workspace_root, &admin);
                g.push(admin);
            }
        }
        let lan_ip = detect_lan_ipv4();
        let tls_acceptor = if opts.tls_enabled { Some(team_hub_extra::build_hub_tls_acceptor(&opts.workspace_root, opts.ca, &lan_ip)?) } else { None };
        let listener = TcpListener::bind(("0.0.0.0", opts.port)).await.map_err(|e| ApiForgeError::Server(format!("failed to bind team hub port {}: {e}", opts.port)))?;
        let actual_port = listener.local_addr().map_err(|e| ApiForgeError::Server(e.to_string()))?.port();
        let scheme = if opts.tls_enabled { "https" } else { "http" };
        let (url, local_url, sync_hits, mock_rules_count) = (format!("{scheme}://{lan_ip}:{actual_port}"), format!("{scheme}://127.0.0.1:{actual_port}"), Arc::new(AtomicU64::new(0)), opts.mock_rules.len());
        let ((events_tx, _), (shutdown_tx, mut shutdown_rx), sem) = (broadcast::channel(64), watch::channel(false), Arc::new(Semaphore::new(MAX_HUB_CONNS)));
        let state = Arc::new(TeamHubState { workspace_root: opts.workspace_root, docs_html: opts.docs_html.into_bytes(), mock_rules: opts.mock_rules, tokens: Arc::clone(&self.tokens), access_policy: Arc::clone(&self.access_policy), sync_hits: Arc::clone(&sync_hits), events_tx, shutdown_rx: shutdown_rx.clone() });
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    changed = shutdown_rx.changed() => if changed.is_err() || *shutdown_rx.borrow() { break; },
                    accepted = listener.accept() => {
                        let Some((stream, peer, permit)) = accepted.ok().and_then(|(s, a)| Some((s, a.ip(), Arc::clone(&sem).try_acquire_owned().ok()?))) else { continue };
                        let (st, acc) = (Arc::clone(&state), tls_acceptor.clone());
                        tokio::spawn(async move {
                            let _permit = permit;
                            match acc { Some(a) => if let Ok(Ok(tls)) = tokio::time::timeout(IO_TIMEOUT, a.accept(stream)).await { handle_conn(tls, st, peer).await; }, None => handle_conn(stream, st, peer).await }
                        });
                    }
                }
            }
        });
        *self.inner.lock().unwrap_or_else(PoisonError::into_inner) = Some(TeamHubHandle { port: actual_port, url, local_url, title: opts.title, sync_hits, mock_rules_count, tls_enabled: opts.tls_enabled, shutdown_tx, task });
        Ok(self.status())
    }
    pub fn stop(&self) -> TeamHubStatus { if let Some(prev) = self.take_handle() { let _ = prev.shutdown_tx.send(true); } self.status() }
    pub fn status(&self) -> TeamHubStatus {
        let tokens = self.tokens.lock().unwrap_or_else(PoisonError::into_inner).clone();
        match self.inner.lock().unwrap_or_else(PoisonError::into_inner).as_ref() {
            Some(h) => TeamHubStatus { running: true, port: h.port, url: h.url.clone(), local_url: h.local_url.clone(), title: h.title.clone(), sync_hits: h.sync_hits.load(Ordering::Relaxed), tokens, mock_rules_count: h.mock_rules_count, tls_enabled: h.tls_enabled },
            None => TeamHubStatus { running: false, port: 0, url: String::new(), local_url: String::new(), title: String::new(), sync_hits: 0, tokens, mock_rules_count: 0, tls_enabled: false },
        }
    }
    pub fn issue_token(&self, label: String, role: String) -> Result<TeamRoleToken, ApiForgeError> {
        let norm = role.trim().to_ascii_lowercase();
        if !matches!(norm.as_str(), "admin" | "editor" | "viewer") { return Err(ApiForgeError::InvalidInput(format!("unsupported team role: {role}"))); }
        let tok = TeamRoleToken { id: uuid::Uuid::new_v4().to_string(), label: if label.trim().is_empty() { norm.clone() } else { label.trim().into() }, role: norm, token: format!("afhub_{}", uuid::Uuid::new_v4().simple()), created_at_ms: now_ms() };
        self.tokens.lock().unwrap_or_else(PoisonError::into_inner).push(tok.clone());
        if let Some(root) = self.workspace_root.lock().unwrap_or_else(PoisonError::into_inner).clone() { team_hub_extra::persist_token(&root, &tok); }
        Ok(tok)
    }
    pub fn revoke_token(&self, token_id: &str) -> bool {
        let mut g = self.tokens.lock().unwrap_or_else(PoisonError::into_inner);
        let before = g.len(); g.retain(|t| t.id != token_id);
        let removed = g.len() < before; drop(g);
        if removed { if let Some(root) = self.workspace_root.lock().unwrap_or_else(PoisonError::into_inner).clone() { team_hub_extra::remove_persisted_token(&root, token_id); } }
        removed
    }
    pub fn set_access_policy(&self, cfg: TeamHubAccessConfig) -> TeamHubAccessConfig { *self.access_policy.lock().unwrap_or_else(PoisonError::into_inner) = cfg.clone(); cfg }
    pub fn register_user(&self, username: String, password: String, role: String) -> Result<TeamUserInfo, ApiForgeError> {
        let root = self.workspace_root.lock().unwrap_or_else(PoisonError::into_inner).clone().ok_or_else(|| ApiForgeError::InvalidInput("Team Hub workspace is not initialized yet".into()))?;
        team_hub_enterprise::register_user_in_workspace(&root, &username, &password, &role)
    }
}

pub async fn team_hub_pull(req: TeamHubSyncRequest) -> Result<TeamHubSyncResult, ApiForgeError> {
    let (status, text) = hub_request(reqwest::Method::GET, &req.hub_url, "/api/workspace", &req.token, None).await?;
    let val: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !(200..300).contains(&status) { return Ok(sync_err(status, &val, &text, "Pull failed")); }
    let collections = val.get("collections").and_then(Value::as_array).cloned().unwrap_or_default();
    let comments: Vec<EndpointComment> = val.get("comments").cloned().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
    Ok(TeamHubSyncResult { ok: true, role: val.get("role").and_then(Value::as_str).unwrap_or("").into(), summary: format!("Pulled {} collection(s) and {} comment(s)", collections.len(), comments.len()), collections, comments, error: None })
}
pub async fn team_hub_push(req: TeamHubSyncRequest) -> Result<TeamHubSyncResult, ApiForgeError> {
    let payload = req.collection_json.trim();
    if payload.is_empty() || serde_json::from_str::<Value>(payload).is_err() { return Err(ApiForgeError::InvalidInput("collectionJson must be valid JSON".into())); }
    let (status, text) = hub_request(reqwest::Method::POST, &req.hub_url, "/api/collections", &req.token, Some(payload.to_string())).await?;
    let val: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !(200..300).contains(&status) { return Ok(sync_err(status, &val, &text, "Push rejected")); }
    let col = val.get("collection").cloned();
    let name = col.as_ref().and_then(|c| c.get("name")).and_then(Value::as_str).unwrap_or("collection");
    Ok(TeamHubSyncResult { ok: true, role: val.get("role").and_then(Value::as_str).unwrap_or("").into(), summary: format!("Pushed {name}"), collections: col.into_iter().collect(), comments: Vec::new(), error: None })
}
pub async fn team_hub_fetch_comments(hub_url: &str, token: &str) -> Result<Vec<EndpointComment>, ApiForgeError> {
    let (status, text) = hub_request(reqwest::Method::GET, hub_url, "/api/comments", token, None).await?;
    if !(200..300).contains(&status) { return Err(ApiForgeError::Http(format!("HTTP {status}: {}", text.trim()))); }
    let val: Value = serde_json::from_str(&text)?;
    let arr = if val.is_array() { val } else { val.get("comments").cloned().unwrap_or_else(|| Value::Array(Vec::new())) };
    Ok(serde_json::from_value(arr)?)
}
pub async fn team_hub_post_comment(hub_url: &str, token: &str, comment: EndpointComment) -> Result<EndpointComment, ApiForgeError> {
    let (status, text) = hub_request(reqwest::Method::POST, hub_url, "/api/comments", token, Some(serde_json::to_string(&comment)?)).await?;
    if !(200..300).contains(&status) { return Err(ApiForgeError::Http(format!("HTTP {status}: {}", text.trim()))); }
    Ok(serde_json::from_str(&text)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AuthConfig, BodyConfig, HttpRequestSpec, KeyValueItem};
    use crate::net::http_client::shared_client;

    fn mk_req(id: &str, name: &str) -> HttpRequestSpec {
        HttpRequestSpec { id: id.into(), name: name.into(), method: "GET".into(), url: "https://example.com".into(), path_params: vec![], params: vec![], headers: vec![], auth: AuthConfig::None, body: BodyConfig::None, assertions: vec![], extractors: vec![], examples: vec![], timeout_ms: 5000, follow_redirects: true, verify_tls: true, use_cookie_jar: true, description: String::new(), pre_request_script: String::new(), post_response_script: String::new(), status_tag: String::new() }
    }

    #[tokio::test]
    async fn enforces_rbac_persists_tokens_merges_history_blocks_ssrf_and_supports_tls() {
        let (dir, svc) = (tempfile::tempdir().expect("tmp"), TeamHubService::default());
        let mock = MockRule { id: "m1".into(), name: "Users".into(), method: "GET".into(), path: "/users".into(), match_prefix: true, status: 200, delay_ms: 0, headers: vec![KeyValueItem { key: "X-Test".into(), value: "1".into(), enabled: true }], body: r#"{"users":["alice"]}"#.into(), enabled: true, hit_count: 0 };
        let st = svc.start(0, "Team".into(), dir.path().to_path_buf(), "<h1>Live Docs</h1>".into(), vec![mock]).await.expect("start");
        assert!(st.running && !st.tls_enabled && st.tokens.len() == 1 && st.tokens[0].role == "admin");
        let (admin_tok, editor) = (st.tokens[0].token.clone(), svc.issue_token("Bob".into(), "editor".into()).expect("ed"));
        let viewer = svc.issue_token("QA".into(), "viewer".into()).expect("viewer");
        let c1 = CollectionFile { id: "c1".into(), name: "Orders".into(), file_name: "orders.yaml".into(), description: String::new(), auth: AuthConfig::None, headers: vec![], requests: vec![mk_req("r1", "List"), mk_req("r2", "Get")] };
        assert!(team_hub_push(TeamHubSyncRequest { hub_url: st.local_url.clone(), token: admin_tok, collection_json: serde_json::to_string(&c1).unwrap() }).await.expect("push").ok);
        let c_merge = CollectionFile { id: "c1".into(), name: "Orders".into(), file_name: "orders.yaml".into(), description: String::new(), auth: AuthConfig::None, headers: vec![], requests: vec![mk_req("r2", "Get V2"), mk_req("r3", "Create")] };
        let mres = team_hub_merge_collection(TeamHubSyncRequest { hub_url: st.local_url.clone(), token: editor.token.clone(), collection_json: serde_json::to_string(&c_merge).unwrap() }).await.expect("merge");
        assert!(mres.ok && mres.collections[0]["requests"].as_array().unwrap().len() == 3);
        let hist = team_hub_fetch_history(&st.local_url, &viewer.token).await.expect("hist");
        assert_eq!((hist.len(), hist[0].revision, hist[0].request_count), (2, 2, 3));
        let cli = shared_client(false).expect("cli");
        assert_eq!(cli.post(format!("{}/api/try-it", st.local_url)).bearer_auth(&viewer.token).json(&json!({"method":"GET","url":"http://169.254.169.254/latest/meta-data/"})).send().await.expect("ssrf").status().as_u16(), 403);
        assert_eq!(cli.post(format!("{}/api/try-it", st.local_url)).bearer_auth(&viewer.token).json(&json!({"method":"GET","url":"http://127.0.0.1:80/"})).send().await.expect("lo").status().as_u16(), 403);
        assert!(svc.revoke_token(&viewer.id) && !svc.stop().running);

        let svc2 = TeamHubService::default();
        let st2 = svc2.start_with_options(TeamHubStartOptions { port: 0, title: "TLS Hub".into(), workspace_root: dir.path().to_path_buf(), docs_html: "<h1>TLS</h1>".into(), mock_rules: vec![], tls_enabled: true, ca: None }).await.expect("tls start");
        assert!(st2.running && st2.tls_enabled && st2.local_url.starts_with("https://") && st2.tokens.len() == 2);
        let pulled = team_hub_pull(TeamHubSyncRequest { hub_url: st2.local_url.clone(), token: editor.token, collection_json: String::new() }).await.expect("tls pull");
        assert!(pulled.ok && pulled.collections.len() == 1 && !svc2.stop().running);
    }
}
