mod dispatch;
mod dispatch_mcp;
mod dispatch_pro;
mod dispatch_protocols;
mod dispatch_v029;
mod dispatch_v030;
mod dispatch_v040;
mod dispatch_v050;
mod dispatch_v060;
mod dispatch_v070;
mod dispatch_v080;
mod dispatch_v090;
mod dispatch_v100;
mod dispatch_workspace;

use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::runtime::Runtime;

use crate::error::ApiForgeError;
use crate::state::AppState;

pub const MAX_CONTROL_QUEUE: usize = 4096;
pub const RUNNER_PROGRESS_EVENT: &str = "apiforge://runner-progress";
pub const STREAM_FRAME_EVENT: &str = "apiforge://stream-frame";
pub const SOCKET_FRAME_EVENT: &str = "apiforge://socket-frame";
pub const GRPC_STREAM_FRAME_EVENT: &str = "apiforge://grpc-stream-frame";
pub const GRPC_BIDI_FRAME_EVENT: &str = "apiforge://grpc-bidi-frame";
pub const SOCKETIO_FRAME_EVENT: &str = "apiforge://socketio-frame";
pub const PROXY_ENTRY_EVENT: &str = "apiforge://proxy-entry";
pub const PROXY_BREAKPOINT_EVENT: &str = "apiforge://proxy-breakpoint";
pub const PROXY_SCRIPT_EVAL_EVENT: &str = "apiforge://proxy-script-eval";
pub const MOCK_HIT_EVENT: &str = "apiforge://mock-hit";
pub const BENCHMARK_PROGRESS_EVENT: &str = "apiforge://benchmark-progress";
pub const MCP_AUDIT_EVENT: &str = "apiforge://mcp-audit";
pub const MCP_WORKSPACE_CHANGED_EVENT: &str = "apiforge://mcp-workspace-changed";
pub const MCP_CLIENT_LOG_EVENT: &str = "apiforge://mcp-client-log";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    pub payload: Value,
}

#[derive(Default)]
pub struct ClientQueue {
    pub control: VecDeque<BridgeEvent>,
}

impl ClientQueue {
    pub fn push_control(&mut self, event: BridgeEvent) {
        if self.control.len() >= MAX_CONTROL_QUEUE {
            self.control.pop_front();
        }
        self.control.push_back(event);
    }

    pub fn drain_events(&mut self) -> Vec<BridgeEvent> {
        let mut out = Vec::with_capacity(self.control.len());
        while let Some(ev) = self.control.pop_front() {
            out.push(ev);
        }
        out
    }
}

pub(crate) type ClientMap = Arc<Mutex<HashMap<String, ClientQueue>>>;

pub(crate) fn push_control_to_clients(
    clients: &ClientMap,
    target_client: Option<&str>,
    event_type: &str,
    payload: Value,
) {
    let ev = BridgeEvent {
        event_type: event_type.to_string(),
        payload,
    };
    if let Ok(mut map) = clients.lock() {
        if let Some(cid) = target_client {
            if let Some(q) = map.get_mut(cid) {
                q.push_control(ev);
            } else if let Some(main_q) = map.get_mut("main") {
                main_q.push_control(ev);
            } else {
                let mut q = ClientQueue::default();
                q.push_control(ev);
                map.insert("main".to_string(), q);
            }
        } else {
            if map.is_empty() {
                map.insert("main".to_string(), ClientQueue::default());
            }
            for q in map.values_mut() {
                q.push_control(ev.clone());
            }
        }
    }
}

fn normalize_client_id(client_id: &str) -> String {
    let trimmed = client_id.trim();
    if trimmed.is_empty() {
        "main".to_string()
    } else {
        trimmed.to_string()
    }
}

fn parse_payload_json(payload_json: &str) -> Result<Value, ApiForgeError> {
    let trimmed = payload_json.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return Ok(json!({}));
    }
    serde_json::from_str::<Value>(trimmed)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid payload JSON: {e}")))
}

fn clean_opt_path(raw: Option<String>) -> Option<PathBuf> {
    raw.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

pub struct BridgeRuntime {
    pub rt: Runtime,
    pub state: Arc<AppState>,
    pub locale_hint: String,
    clients: ClientMap,
}

static GLOBAL_BRIDGE_RUNTIME: OnceLock<Result<BridgeRuntime, String>> = OnceLock::new();

impl BridgeRuntime {
    pub fn new(
        config_dir: Option<PathBuf>,
        data_dir: Option<PathBuf>,
        locale: Option<String>,
    ) -> Result<Self, String> {
        let rt = Runtime::new().map_err(|e| format!("failed to start async runtime: {e}"))?;
        if let Some(dir) = config_dir.as_ref() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Some(dir) = data_dir.as_ref() {
            let _ = std::fs::create_dir_all(dir);
        }
        let state = Arc::new(AppState::new_with_paths(config_dir, data_dir, None));
        let clients: ClientMap = Arc::new(Mutex::new(HashMap::new()));
        if let Ok(mut map) = clients.lock() {
            map.insert("main".to_string(), ClientQueue::default());
        }
        let locale_hint = locale
            .as_deref()
            .map(str::trim)
            .unwrap_or("")
            .replace('_', "-");
        Ok(Self {
            rt,
            state,
            locale_hint,
            clients,
        })
    }

    pub fn register_client(&self, client_id: &str) {
        let cid = normalize_client_id(client_id);
        if let Ok(mut map) = self.clients.lock() {
            map.entry(cid).or_default();
        }
    }

    pub fn unregister_client(&self, client_id: &str) {
        let cid = client_id.trim();
        if cid.is_empty() || cid == "main" {
            return;
        }
        if let Ok(mut map) = self.clients.lock() {
            map.remove(cid);
        }
    }

    pub fn emit_event(&self, target_client: Option<&str>, event_type: &str, payload: Value) {
        push_control_to_clients(&self.clients, target_client, event_type, payload);
    }

    pub fn poll_events_for(&self, client_id: &str) -> String {
        let cid = normalize_client_id(client_id);
        let drained = if let Ok(mut map) = self.clients.lock() {
            map.get_mut(&cid)
                .map(ClientQueue::drain_events)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        serde_json::to_string(&drained).unwrap_or_else(|_| "[]".to_string())
    }

    pub fn start_command(&self, client_id: &str, request_id: &str, cmd: &str, payload_json: &str) {
        let cid = normalize_client_id(client_id);
        self.register_client(&cid);

        let req_id = request_id.to_string();
        let cmd_owned = cmd.to_string();
        let parsed = parse_payload_json(payload_json);
        let state = Arc::clone(&self.state);
        let locale_hint = self.locale_hint.clone();
        let clients = Arc::clone(&self.clients);

        self.rt.spawn(async move {
            let res = match parsed {
                Ok(args) => {
                    dispatch::dispatch_command(
                        state,
                        locale_hint,
                        Arc::clone(&clients),
                        &cid,
                        &cmd_owned,
                        args,
                    )
                    .await
                }
                Err(err) => Err(err),
            };
            let payload = match res {
                Ok(data) => json!({ "id": req_id, "ok": true, "data": data }),
                Err(err) => json!({
                    "id": req_id,
                    "ok": false,
                    "error": err.to_string(),
                    "errorCode": err.code(),
                }),
            };
            push_control_to_clients(&clients, Some(&cid), "cmd-result", payload);
        });
    }

    pub fn invoke_command_sync(&self, client_id: &str, cmd: &str, payload_json: &str) -> String {
        let cid = normalize_client_id(client_id);
        self.register_client(&cid);
        let args = match parse_payload_json(payload_json) {
            Ok(val) => val,
            Err(err) => {
                return json!({
                    "ok": false,
                    "error": err.to_string(),
                    "errorCode": err.code(),
                })
                .to_string();
            }
        };
        let state = Arc::clone(&self.state);
        let locale_hint = self.locale_hint.clone();
        let clients = Arc::clone(&self.clients);

        let res = self.rt.block_on(dispatch::dispatch_command(
            state,
            locale_hint,
            clients,
            &cid,
            cmd,
            args,
        ));
        match res {
            Ok(data) => json!({ "ok": true, "data": data }).to_string(),
            Err(err) => json!({
                "ok": false,
                "error": err.to_string(),
                "errorCode": err.code(),
            })
            .to_string(),
        }
    }

    pub fn shutdown(&self) {
        self.state.shutdown_all();
    }
}

pub fn init_global_runtime(
    config_dir: Option<String>,
    data_dir: Option<String>,
    _cache_dir: Option<String>,
    locale: Option<String>,
) -> Result<(), String> {
    let res = GLOBAL_BRIDGE_RUNTIME.get_or_init(|| {
        let resolved_data = clean_opt_path(data_dir);
        let resolved_config =
            clean_opt_path(config_dir).or_else(|| resolved_data.as_ref().map(|d| d.join("config")));
        BridgeRuntime::new(resolved_config, resolved_data, locale)
    });
    match res {
        Ok(_) => Ok(()),
        Err(e) => Err(e.clone()),
    }
}

pub fn get_global_runtime() -> Result<&'static BridgeRuntime, String> {
    init_global_runtime(None, None, None, None)?;
    match GLOBAL_BRIDGE_RUNTIME.get() {
        Some(Ok(rt)) => Ok(rt),
        Some(Err(e)) => Err(e.clone()),
        None => Err("bridge runtime unavailable".to_string()),
    }
}

pub fn shutdown_global_runtime() {
    if let Some(Ok(rt)) = GLOBAL_BRIDGE_RUNTIME.get() {
        rt.shutdown();
    }
}

#[cfg(test)]
#[path = "bridge_tests.rs"]
mod tests;
