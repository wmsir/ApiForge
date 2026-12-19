use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use tokio::net::TcpListener;
use tokio::sync::{watch, Semaphore};

use crate::error::ApiForgeError;
use crate::mcp::http_frame::write_http_response;
use crate::mcp::security::{generate_auth_token, SlidingWindowRateLimiter};
use crate::mcp::server_rpc::handle_mcp_conn;
use crate::mcp::tools::McpContext;
use crate::models_mcp::{McpAuditEntry, McpServerConfig, McpServerStatus};
use crate::net::redact::now_ms;

const MAX_CONCURRENT_CONNS: usize = 16;
const MAX_PENDING_503_TASKS: usize = 16;
const MAX_ACTIVE_SESSIONS: usize = 64;
const MAX_AUDIT_ENTRIES: usize = 200;

struct RunningServer {
    port: u16,
    shutdown_tx: watch::Sender<bool>,
}

pub(crate) struct McpServerInner {
    pub(crate) config: RwLock<McpServerConfig>,
    pub(crate) auth_token: RwLock<String>,
    pub(crate) rate_limiter: SlidingWindowRateLimiter,
    pub(crate) sessions: Mutex<VecDeque<String>>,
    pub(crate) audit: Mutex<VecDeque<McpAuditEntry>>,
    pub(crate) total_requests: AtomicU64,
    pub(crate) rejected_requests: AtomicU64,
    running: Mutex<Option<RunningServer>>,
}

pub struct McpServerService {
    inner: Arc<McpServerInner>,
}

impl Default for McpServerService {
    fn default() -> Self {
        Self::new()
    }
}

impl McpServerService {
    pub fn new() -> Self {
        let cfg = McpServerConfig::default();
        Self {
            inner: Arc::new(McpServerInner {
                rate_limiter: SlidingWindowRateLimiter::new(cfg.max_requests_per_min),
                config: RwLock::new(cfg),
                auth_token: RwLock::new(generate_auth_token()),
                sessions: Mutex::new(VecDeque::new()),
                audit: Mutex::new(VecDeque::new()),
                total_requests: AtomicU64::new(0),
                rejected_requests: AtomicU64::new(0),
                running: Mutex::new(None),
            }),
        }
    }

    pub fn status(&self) -> McpServerStatus {
        let cfg = self.inner.config.read().map(|g| g.clone()).unwrap_or_default();
        let token = self.inner.auth_token.read().map(|g| g.clone()).unwrap_or_default();
        let active_sessions = self.inner.sessions.lock().map(|s| s.len()).unwrap_or(0);
        let (running, port) = self
            .inner
            .running
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|r| (true, r.port)))
            .unwrap_or((false, cfg.port));
        McpServerStatus {
            running,
            port,
            endpoint_url: format!("http://127.0.0.1:{port}/mcp"),
            auth_token: token,
            config: cfg,
            active_sessions,
            total_requests: self.inner.total_requests.load(Ordering::Relaxed),
            rejected_requests: self.inner.rejected_requests.load(Ordering::Relaxed),
        }
    }

    pub async fn start<FA, FW>(
        &self,
        config: McpServerConfig,
        mut ctx: McpContext,
        on_audit: FA,
        on_workspace_changed: FW,
    ) -> Result<McpServerStatus, ApiForgeError>
    where
        FA: Fn(McpAuditEntry) + Send + Sync + 'static,
        FW: Fn() + Send + Sync + 'static,
    {
        self.stop();
        let bind_port = config.port;
        let listener = TcpListener::bind(("127.0.0.1", bind_port))
            .await
            .map_err(|e| ApiForgeError::Server(format!("MCP bind 127.0.0.1:{bind_port} failed: {e}")))?;
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(bind_port);

        let mut stored_cfg = config;
        stored_cfg.port = actual_port;
        self.inner.rate_limiter.set_limit(stored_cfg.max_requests_per_min);
        if let Ok(mut g) = self.inner.config.write() {
            *g = stored_cfg;
        }
        ctx.on_workspace_changed = Arc::new(on_workspace_changed);

        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let inner = Arc::clone(&self.inner);
        let audit_cb: Arc<dyn Fn(McpAuditEntry) + Send + Sync> = Arc::new(on_audit);
        let sem = Arc::new(Semaphore::new(MAX_CONCURRENT_CONNS));
        let reject_sem = Arc::new(Semaphore::new(MAX_PENDING_503_TASKS));

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() { break; }
                    }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((mut stream, _)) => {
                                match Arc::clone(&sem).try_acquire_owned() {
                                    Ok(permit) => {
                                        let st = Arc::clone(&inner);
                                        let c = ctx.clone();
                                        let cb = Arc::clone(&audit_cb);
                                        tokio::spawn(async move {
                                            let _permit = permit;
                                            handle_mcp_conn(stream, actual_port, st, c, cb).await;
                                        });
                                    }
                                    Err(_) => {
                                        inner.rejected_requests.fetch_add(1, Ordering::Relaxed);
                                        if let Ok(rpermit) = Arc::clone(&reject_sem).try_acquire_owned() {
                                            tokio::spawn(async move {
                                                let _rpermit = rpermit;
                                                let body = br#"{"error":"MCP server busy (max concurrent connections reached)"}"#;
                                                write_http_response(&mut stream, 503, &[("Retry-After", "1")], Some("application/json"), body).await;
                                            });
                                        }
                                    }
                                }
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        if let Ok(mut g) = self.inner.running.lock() {
            *g = Some(RunningServer { port: actual_port, shutdown_tx });
        }
        Ok(self.status())
    }

    pub fn stop(&self) {
        if let Ok(mut g) = self.inner.running.lock() {
            if let Some(r) = g.take() {
                let _ = r.shutdown_tx.send(true);
            }
        }
        if let Ok(mut s) = self.inner.sessions.lock() {
            s.clear();
        }
    }

    pub fn rotate_token(&self) -> McpServerStatus {
        if let Ok(mut g) = self.inner.auth_token.write() {
            *g = generate_auth_token();
        }
        if let Ok(mut s) = self.inner.sessions.lock() {
            s.clear();
        }
        self.status()
    }

    pub fn update_config(&self, mut next: McpServerConfig) -> McpServerStatus {
        let running_port = self.inner.running.lock().ok().and_then(|g| g.as_ref().map(|r| r.port));
        if let Some(port) = running_port {
            next.port = port;
        }
        self.inner.rate_limiter.set_limit(next.max_requests_per_min);
        if let Ok(mut g) = self.inner.config.write() {
            *g = next;
        }
        self.status()
    }

    pub fn list_audit(&self) -> Vec<McpAuditEntry> {
        self.inner.audit.lock().map(|q| q.iter().cloned().collect()).unwrap_or_default()
    }

    pub fn clear_audit(&self) {
        if let Ok(mut q) = self.inner.audit.lock() {
            q.clear();
        }
    }
}

pub(crate) fn push_audit(
    inner: &McpServerInner,
    cb: &Arc<dyn Fn(McpAuditEntry) + Send + Sync>,
    method: &str,
    tool_name: Option<String>,
    status: &str,
    duration_ms: u64,
    summary: String,
) {
    let entry = McpAuditEntry {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        method: method.to_string(),
        tool_name,
        status: status.to_string(),
        duration_ms,
        summary,
    };
    if let Ok(mut q) = inner.audit.lock() {
        q.push_front(entry.clone());
        while q.len() > MAX_AUDIT_ENTRIES {
            q.pop_back();
        }
    }
    cb(entry);
}

pub(crate) fn create_session(inner: &McpServerInner) -> String {
    let sid = uuid::Uuid::new_v4().to_string();
    if let Ok(mut s) = inner.sessions.lock() {
        while s.len() >= MAX_ACTIVE_SESSIONS {
            s.pop_front();
        }
        s.push_back(sid.clone());
    }
    sid
}

pub(crate) fn touch_session(inner: &McpServerInner, sid: &str) -> bool {
    let Ok(mut s) = inner.sessions.lock() else { return false };
    let Some(pos) = s.iter().position(|x| x == sid) else { return false };
    if let Some(val) = s.remove(pos) {
        s.push_back(val);
    }
    true
}

pub(crate) fn remove_session(inner: &McpServerInner, sid: &str) -> bool {
    let Ok(mut s) = inner.sessions.lock() else { return false };
    let Some(pos) = s.iter().position(|x| x == sid) else { return false };
    s.remove(pos);
    true
}
