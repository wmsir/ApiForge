use std::collections::HashMap;
use std::net::{IpAddr, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Semaphore};
use tokio::task::JoinHandle;

use crate::error::ApiForgeError;
use crate::models::ProxyTrafficEntry;
use crate::net::redact::now_ms;

const MAX_CONNS: usize = 64;
const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_QUEUED_TRAFFIC: usize = 2000;
const MAX_PEERS: usize = 64;
const IO_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_COMPANION_PORT: u16 = 18988;

fn default_companion_port() -> u16 { DEFAULT_COMPANION_PORT }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanCompanionConfig {
    #[serde(default = "default_companion_port")] pub port: u16,
    #[serde(default)] pub device_name: String,
    #[serde(default)] pub pin: Option<String>,
}

impl Default for LanCompanionConfig {
    fn default() -> Self { Self { port: DEFAULT_COMPANION_PORT, device_name: "ApiForge Desktop".into(), pin: None } }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanCompanionPeer {
    pub device_id: String, pub name: String, pub platform: String,
    pub last_seen_ms: u64, pub pushed_traffic_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanCompanionStatus {
    pub running: bool, pub port: u16, pub url: String, pub lan_ip: String,
    pub pin: String, pub qr_payload: String, pub peers: Vec<LanCompanionPeer>,
    pub synced_traffic_count: u64, pub workspace_version: u64,
}

struct ParsedHttpReq { method: String, path: String, headers: HashMap<String, String>, body: Vec<u8> }

struct CompanionShared {
    device_name: String, port: u16, lan_ip: String, pin: String,
    peers: HashMap<String, LanCompanionPeer>, sessions: HashMap<String, String>,
    traffic_queue: Vec<ProxyTrafficEntry>, synced_traffic_count: u64,
    workspace_snapshot: String, workspace_version: u64,
}

impl Default for CompanionShared {
    fn default() -> Self {
        Self {
            device_name: "ApiForge Desktop".into(), port: 0, lan_ip: "127.0.0.1".into(), pin: String::new(),
            peers: HashMap::new(), sessions: HashMap::new(), traffic_queue: Vec::new(),
            synced_traffic_count: 0, workspace_snapshot: "{}".into(), workspace_version: 0,
        }
    }
}

struct CompanionHandle {
    port: u16, url: String, lan_ip: String, pin: String, qr_payload: String,
    shutdown_tx: Option<oneshot::Sender<()>>, task: JoinHandle<()>,
}

#[derive(Default)]
pub struct LanCompanionService {
    inner: Mutex<Option<CompanionHandle>>,
    shared: Arc<Mutex<CompanionShared>>,
}

fn detect_lan_ipv4() -> String {
    let ip = UdpSocket::bind("0.0.0.0:0").ok().and_then(|s| s.connect("8.8.8.8:80").ok().and_then(|()| s.local_addr().ok())).map(|a| a.ip());
    match ip { Some(IpAddr::V4(v4)) if !v4.is_loopback() && !v4.is_unspecified() => v4.to_string(), _ => "127.0.0.1".into() }
}

fn resolve_pin(pin: Option<&str>) -> Result<String, ApiForgeError> {
    if let Some(raw) = pin.map(str::trim).filter(|s| !s.is_empty()) {
        if raw.len() == 6 && raw.bytes().all(|b| b.is_ascii_digit()) { return Ok(raw.to_string()); }
        return Err(ApiForgeError::InvalidInput("companion PIN must be exactly 6 numeric digits".into()));
    }
    let b = *uuid::Uuid::new_v4().as_bytes();
    Ok(format!("{:06}", u32::from_be_bytes([b[0], b[1], b[2], b[3]]) % 1_000_000))
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let (ab, bb) = (a.as_bytes(), b.as_bytes());
    ab.len() == bb.len() && ab.iter().zip(bb.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn json_resp(status: &'static str, body: Value) -> (&'static str, Vec<u8>) { (status, body.to_string().into_bytes()) }

async fn write_http(stream: &mut TcpStream, status: &str, body: &[u8]) {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nAccess-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
         Access-Control-Allow-Headers: Content-Type, Authorization, X-Companion-Token, X-Companion-Pin, X-Device-Id\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    if tokio::time::timeout(IO_TIMEOUT, stream.write_all(head.as_bytes())).await.is_err() { return; }
    if !body.is_empty() { let _ = tokio::time::timeout(IO_TIMEOUT, stream.write_all(body)).await; }
    let _ = tokio::time::timeout(IO_TIMEOUT, stream.flush()).await;
    let _ = stream.shutdown().await;
}

async fn read_http_request(stream: &mut TcpStream) -> Option<ParsedHttpReq> {
    let (mut buf, mut chunk) = (Vec::with_capacity(2048), [0u8; 2048]);
    let header_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") { break pos + 4; }
        if buf.len() >= MAX_HEADER_BYTES { return None; }
        match tokio::time::timeout(IO_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => return None,
            Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
        }
    };
    let head = String::from_utf8_lossy(&buf[..header_end - 4]);
    let mut lines = head.split("\r\n");
    let mut parts = lines.next()?.split_whitespace();
    let method = parts.next()?.to_ascii_uppercase();
    let path = parts.next()?.split('?').next().unwrap_or("/").to_string();
    let mut headers = HashMap::new();
    for line in lines { if let Some((k, v)) = line.split_once(':') { headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string()); } }
    let content_len = headers.get("content-length").and_then(|s| s.parse::<usize>().ok()).unwrap_or(0);
    if content_len > MAX_BODY_BYTES { return None; }
    let mut body = buf[header_end..].to_vec();
    while body.len() < content_len {
        let want = (content_len - body.len()).min(chunk.len());
        match tokio::time::timeout(IO_TIMEOUT, stream.read(&mut chunk[..want])).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(n)) => body.extend_from_slice(&chunk[..n]),
        }
    }
    body.truncate(content_len);
    Some(ParsedHttpReq { method, path, headers, body })
}

fn check_auth(headers: &HashMap<String, String>, st: &CompanionShared) -> Option<Option<String>> {
    let bearer = headers.get("authorization")
        .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
        .or_else(|| headers.get("x-companion-token").map(String::as_str));
    if let Some(device_id) = bearer.and_then(|tok| st.sessions.get(tok.trim())) {
        return Some(Some(device_id.clone()));
    }
    if headers.get("x-companion-pin").is_some_and(|p| constant_time_eq(p.trim(), &st.pin)) {
        return Some(headers.get("x-device-id").cloned());
    }
    None
}

fn parse_traffic_entries(body: &[u8]) -> Result<Vec<ProxyTrafficEntry>, String> {
    let val: Value = serde_json::from_slice(body).map_err(|e| format!("invalid traffic JSON: {e}"))?;
    if val.is_array() {
        serde_json::from_value(val).map_err(|e| format!("invalid traffic array: {e}"))
    } else if let Some(arr) = val.get("entries").filter(|v| v.is_array()) {
        serde_json::from_value(arr.clone()).map_err(|e| format!("invalid entries array: {e}"))
    } else {
        serde_json::from_value::<ProxyTrafficEntry>(val).map(|e| vec![e]).map_err(|e| format!("invalid traffic entry: {e}"))
    }
}

fn touch_peer(st: &mut CompanionShared, peer_id: Option<String>, delta: u64) {
    if let Some(peer) = peer_id.and_then(|id| st.peers.get_mut(&id)) {
        peer.last_seen_ms = now_ms();
        peer.pushed_traffic_count = peer.pushed_traffic_count.saturating_add(delta);
    }
}

fn handle_pair(body: &[u8], st: &mut CompanionShared) -> (&'static str, Vec<u8>) {
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return json_resp("400 Bad Request", json!({ "ok": false, "error": "invalid JSON body" }));
    };
    if !constant_time_eq(v.get("pin").and_then(Value::as_str).unwrap_or("").trim(), &st.pin) {
        return json_resp("401 Unauthorized", json!({ "ok": false, "error": "invalid pairing PIN" }));
    }
    let str_or = |k: &str, d: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(d).to_string();
    let device_id = v.get("deviceId").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
        .map(str::to_string).unwrap_or_else(|| format!("peer-{}", uuid::Uuid::new_v4().simple()));
    let (name, platform) = (str_or("name", "Mobile Companion"), str_or("platform", "mobile"));
    let prev = st.peers.get(&device_id).map_or(0, |p| p.pushed_traffic_count);
    if st.peers.len() < MAX_PEERS || st.peers.contains_key(&device_id) {
        st.peers.insert(device_id.clone(), LanCompanionPeer { device_id: device_id.clone(), name, platform, last_seen_ms: now_ms(), pushed_traffic_count: prev });
    }
    let token = uuid::Uuid::new_v4().simple().to_string();
    st.sessions.insert(token.clone(), device_id.clone());
    json_resp("200 OK", json!({ "ok": true, "token": token, "deviceId": device_id, "deviceName": st.device_name, "workspaceVersion": st.workspace_version }))
}

fn handle_request(req: &ParsedHttpReq, shared: &Arc<Mutex<CompanionShared>>) -> (&'static str, Vec<u8>) {
    if req.method == "OPTIONS" { return ("204 No Content", Vec::new()); }
    let mut st = shared.lock().unwrap_or_else(|e| e.into_inner());
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/api/companion/ping") => json_resp("200 OK", json!({
            "ok": true, "service": "apiforge-companion", "deviceName": st.device_name,
            "port": st.port, "lanIp": st.lan_ip, "workspaceVersion": st.workspace_version, "peerCount": st.peers.len()
        })),
        ("POST", "/api/companion/pair") => handle_pair(&req.body, &mut st),
        ("POST", "/api/companion/traffic") | ("GET", "/api/companion/workspace") | ("POST", "/api/companion/workspace") => {
            let Some(peer_id) = check_auth(&req.headers, &st) else {
                return json_resp("401 Unauthorized", json!({ "ok": false, "error": "unauthorized companion request" }));
            };
            match (req.method.as_str(), req.path.as_str()) {
                ("POST", "/api/companion/traffic") => match parse_traffic_entries(&req.body) {
                    Ok(entries) => {
                        let count = entries.len() as u64;
                        for entry in entries {
                            if st.traffic_queue.len() >= MAX_QUEUED_TRAFFIC { st.traffic_queue.remove(0); }
                            st.traffic_queue.push(entry);
                        }
                        st.synced_traffic_count = st.synced_traffic_count.saturating_add(count);
                        touch_peer(&mut st, peer_id, count);
                        json_resp("200 OK", json!({ "ok": true, "accepted": count, "queued": st.traffic_queue.len(), "syncedTrafficCount": st.synced_traffic_count }))
                    }
                    Err(msg) => json_resp("400 Bad Request", json!({ "ok": false, "error": msg })),
                },
                ("GET", "/api/companion/workspace") => {
                    touch_peer(&mut st, peer_id, 0);
                    let snap: Value = serde_json::from_str(&st.workspace_snapshot).unwrap_or_else(|_| json!({}));
                    json_resp("200 OK", json!({ "ok": true, "version": st.workspace_version, "snapshot": snap }))
                }
                _ => {
                    let Ok(v) = serde_json::from_slice::<Value>(&req.body) else {
                        return json_resp("400 Bad Request", json!({ "ok": false, "error": "invalid workspace JSON" }));
                    };
                    st.workspace_snapshot = v.get("snapshot").cloned().unwrap_or(v).to_string();
                    st.workspace_version = st.workspace_version.saturating_add(1);
                    touch_peer(&mut st, peer_id, 0);
                    json_resp("200 OK", json!({ "ok": true, "version": st.workspace_version }))
                }
            }
        }
        _ => json_resp("404 Not Found", json!({ "ok": false, "error": "endpoint not found" })),
    }
}

impl LanCompanionService {
    fn take_handle(&self) -> Option<CompanionHandle> { self.inner.lock().unwrap_or_else(|e| e.into_inner()).take() }

    /// Starts the local LAN Companion HTTP sync server on `0.0.0.0:<port>`.
    pub async fn start(&self, config: LanCompanionConfig) -> Result<LanCompanionStatus, ApiForgeError> {
        let pin = resolve_pin(config.pin.as_deref())?;
        let t = config.device_name.trim();
        let device_name = if t.is_empty() { "ApiForge Desktop".to_string() } else { t.to_string() };
        if let Some(mut prev) = self.take_handle() {
            if let Some(tx) = prev.shutdown_tx.take() { let _ = tx.send(()); }
            let _ = tokio::time::timeout(Duration::from_secs(1), prev.task).await;
        }
        let listener = TcpListener::bind(("0.0.0.0", config.port)).await
            .map_err(|e| ApiForgeError::Server(format!("failed to bind LAN companion port {}: {e}", config.port)))?;
        let actual_port = listener.local_addr()?.port();
        let lan_ip = detect_lan_ipv4();
        let url = format!("http://{lan_ip}:{actual_port}");
        let qr_payload = json!({ "service": "apiforge-companion", "url": url, "pin": pin, "deviceName": device_name }).to_string();
        {
            let mut st = self.shared.lock().unwrap_or_else(|e| e.into_inner());
            st.device_name = device_name; st.port = actual_port; st.lan_ip = lan_ip.clone();
            st.pin = pin.clone(); st.peers.clear(); st.sessions.clear();
        }
        let (sem, shared) = (Arc::new(Semaphore::new(MAX_CONNS)), Arc::clone(&self.shared));
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = &mut shutdown_rx => break,
                    accepted = listener.accept() => {
                        let Ok((mut stream, _)) = accepted else { continue; };
                        let Ok(permit) = Arc::clone(&sem).try_acquire_owned() else { continue; };
                        let sh = Arc::clone(&shared);
                        tokio::spawn(async move {
                            let _permit = permit;
                            if let Some(req) = read_http_request(&mut stream).await {
                                let (status, resp) = handle_request(&req, &sh);
                                write_http(&mut stream, status, &resp).await;
                            }
                        });
                    }
                }
            }
        });
        *self.inner.lock().unwrap_or_else(|e| e.into_inner()) = Some(CompanionHandle { port: actual_port, url, lan_ip, pin, qr_payload, shutdown_tx: Some(shutdown_tx), task });
        Ok(self.status())
    }

    /// Stops the LAN Companion sync server immediately and returns stopped status.
    pub fn stop(&self) -> LanCompanionStatus {
        if let Some(tx) = self.take_handle().and_then(|mut h| h.shutdown_tx.take()) { let _ = tx.send(()); }
        self.status()
    }

    /// Returns live LAN Companion status, paired peers, and sync counters.
    pub fn status(&self) -> LanCompanionStatus {
        let h_guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let st = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        let mut peers: Vec<LanCompanionPeer> = st.peers.values().cloned().collect();
        peers.sort_by(|a, b| a.device_id.cmp(&b.device_id));
        let (running, port, url, lan_ip, pin, qr_payload) = match h_guard.as_ref() {
            Some(h) => (true, h.port, h.url.clone(), h.lan_ip.clone(), h.pin.clone(), h.qr_payload.clone()),
            None => (false, 0, String::new(), String::new(), String::new(), String::new()),
        };
        LanCompanionStatus { running, port, url, lan_ip, pin, qr_payload, peers, synced_traffic_count: st.synced_traffic_count, workspace_version: st.workspace_version }
    }

    /// Stores a new canonical JSON workspace snapshot and returns its incremented version.
    pub fn set_workspace_snapshot(&self, snapshot_json: String) -> Result<u64, ApiForgeError> {
        let parsed: Value = serde_json::from_str(&snapshot_json)?;
        let mut st = self.shared.lock().unwrap_or_else(|e| e.into_inner());
        st.workspace_snapshot = parsed.to_string();
        st.workspace_version = st.workspace_version.saturating_add(1);
        Ok(st.workspace_version)
    }

    /// Drains and returns all queued traffic entries pushed by mobile or browser peers.
    pub fn drain_pushed_traffic(&self) -> Vec<ProxyTrafficEntry> {
        std::mem::take(&mut self.shared.lock().unwrap_or_else(|e| e.into_inner()).traffic_queue)
    }
}

#[cfg(test)]
#[path = "lan_companion_sync_tests.rs"]
mod tests;
