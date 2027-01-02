use std::collections::VecDeque;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};

use crate::error::ApiForgeError;
use crate::models::{ProxyStatus, ProxyTrafficEntry};
use crate::models_proxy::{
    BreakpointDecision, BreakpointPauseEvent, CaCertInfo, ProxyRulesBundle, ProxyScriptEvalEvent,
    ProxyScriptEvalResult, ProxyStartOptions, ReverseProxyRule, ReverseProxyRuntimeStatus,
};
use crate::net::http_client::shared_no_proxy_client;
use crate::net::proxy_breakpoint::BreakpointManager;
use crate::net::proxy_ca::{detect_lan_ip, ProxyCaManager};
use crate::net::proxy_ca_install::install_ca_cert;
use crate::net::proxy_dns_hosts::DnsHostManager;
use crate::net::proxy_http::{read_http_request, ReadHttpOutcome};
use crate::net::proxy_map_rules::ProxyMapManager;
use crate::net::proxy_mitm::{
    handle_connect_with_mitm, handle_socks_connection, try_serve_ca_download,
};
use crate::net::proxy_pipeline::execute_http_pipeline;
use crate::net::proxy_process::lookup_client_process;
use crate::net::proxy_rules::{load_proxy_rules, save_proxy_rules};
use crate::net::proxy_script::ProxyScriptManager;
use crate::net::proxy_socks::SocksAuthConfig;
use crate::net::proxy_tunnel::{write_simple_response, ProxyContext};
use crate::net::redact::sanitize_header_value;
use crate::net::reverse_proxy::ReverseProxyManager;
use crate::net::sys_proxy::SystemProxyGuard;
use crate::net::tls_certs::ClientCertConfig;
use crate::settings::default_proxy_exclude_hosts;

const MAX_PROXY_CONNS: usize = 64;

struct RunningProxy {
    port: u16,
    mitm_enabled: bool,
    lan_enabled: bool,
    shutdown_tx: watch::Sender<bool>,
}

type EntryCallback = Arc<dyn Fn(ProxyTrafficEntry) + Send + Sync>;

pub struct ProxyService {
    config_dir: Option<PathBuf>,
    running: Mutex<Option<RunningProxy>>,
    entries: Arc<Mutex<VecDeque<ProxyTrafficEntry>>>,
    exclude_hosts: Arc<RwLock<Vec<String>>>,
    rules: Arc<RwLock<ProxyRulesBundle>>,
    ca: Arc<ProxyCaManager>,
    breakpoints: Arc<BreakpointManager>,
    scripts: Arc<ProxyScriptManager>,
    client_certs: Arc<RwLock<Vec<ClientCertConfig>>>,
    socks_auth: Arc<RwLock<SocksAuthConfig>>,
    dns_hosts: Arc<DnsHostManager>,
    map_rules: Arc<ProxyMapManager>,
    reverse_proxy: Arc<ReverseProxyManager>,
    sys_proxy: SystemProxyGuard,
    last_entry_cb: Mutex<Option<EntryCallback>>,
}

impl Default for ProxyService {
    fn default() -> Self { Self::new(None) }
}

impl ProxyService {
    pub fn new(config_dir: Option<PathBuf>) -> Self {
        let loaded_rules = load_proxy_rules(config_dir.as_deref());
        Self {
            ca: Arc::new(ProxyCaManager::new(config_dir.clone())),
            config_dir,
            running: Mutex::new(None),
            entries: Arc::new(Mutex::new(VecDeque::new())),
            exclude_hosts: Arc::new(RwLock::new(default_proxy_exclude_hosts())),
            rules: Arc::new(RwLock::new(loaded_rules)),
            breakpoints: Arc::new(BreakpointManager::default()),
            scripts: Arc::new(ProxyScriptManager::default()),
            client_certs: Arc::new(RwLock::new(Vec::new())),
            socks_auth: Arc::new(RwLock::new(SocksAuthConfig::default())),
            dns_hosts: Arc::new(DnsHostManager::default()),
            map_rules: Arc::new(ProxyMapManager::default()),
            reverse_proxy: Arc::new(ReverseProxyManager::default()),
            sys_proxy: SystemProxyGuard::default(),
            last_entry_cb: Mutex::new(None),
        }
    }

    pub fn set_exclude_hosts(&self, hosts: Vec<String>) {
        if let Ok(mut guard) = self.exclude_hosts.write() { *guard = hosts; }
    }

    pub fn set_client_certs(&self, certs: Vec<ClientCertConfig>) {
        if let Ok(mut guard) = self.client_certs.write() { *guard = certs; }
    }

    pub fn set_socks_auth(&self, cfg: SocksAuthConfig) -> Result<bool, ApiForgeError> {
        cfg.validate()?;
        let enabled = cfg.as_pair().is_some();
        if let Ok(mut guard) = self.socks_auth.write() { *guard = cfg; }
        Ok(enabled)
    }

    pub fn ca_manager(&self) -> Arc<ProxyCaManager> { Arc::clone(&self.ca) }
    pub fn dns_hosts(&self) -> Arc<DnsHostManager> { Arc::clone(&self.dns_hosts) }
    pub fn map_rules(&self) -> Arc<ProxyMapManager> { Arc::clone(&self.map_rules) }

    pub fn exclude_hosts(&self) -> Vec<String> {
        self.exclude_hosts.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn get_rules(&self) -> ProxyRulesBundle {
        self.rules.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn save_rules(&self, bundle: ProxyRulesBundle) -> ProxyRulesBundle {
        save_proxy_rules(self.config_dir.as_deref(), &bundle);
        if let Ok(mut guard) = self.rules.write() { *guard = bundle.clone(); }
        bundle
    }

    pub fn ca_info(&self) -> Result<CaCertInfo, ApiForgeError> {
        let port = self.running.lock().ok().and_then(|g| g.as_ref().map(|r| r.port)).unwrap_or(8899);
        self.ca.ca_info(port)
    }

    pub fn regenerate_ca(&self) -> Result<CaCertInfo, ApiForgeError> {
        let port = self.running.lock().ok().and_then(|g| g.as_ref().map(|r| r.port)).unwrap_or(8899);
        self.ca.regenerate(port)
    }

    pub fn install_ca(&self) -> Result<String, ApiForgeError> {
        let info = self.ca_info()?;
        install_ca_cert(&PathBuf::from(info.cert_path))
    }

    pub fn toggle_system_proxy(&self, enabled: bool, port: u16) -> Result<ProxyStatus, ApiForgeError> {
        let active_port = if port > 0 { port } else {
            self.running.lock().ok().and_then(|g| g.as_ref().map(|r| r.port)).unwrap_or(8899)
        };
        self.sys_proxy.set_enabled(enabled, active_port)?;
        Ok(self.status())
    }

    pub fn set_breakpoint_callback<F>(&self, cb: F)
    where
        F: Fn(BreakpointPauseEvent) + Send + Sync + 'static,
    {
        self.breakpoints.set_callback(Arc::new(cb));
    }

    pub fn set_script_callback<F>(&self, cb: F)
    where
        F: Fn(ProxyScriptEvalEvent) + Send + Sync + 'static,
    {
        self.scripts.set_callback(Arc::new(cb));
    }

    pub fn list_breakpoints(&self) -> Vec<BreakpointPauseEvent> { self.breakpoints.list_pending() }
    pub fn resolve_breakpoint(&self, decision: BreakpointDecision) -> bool { self.breakpoints.resolve(decision) }
    pub fn resolve_script(&self, result: ProxyScriptEvalResult) -> bool { self.scripts.resolve(result) }
    pub fn reverse_statuses(&self) -> Vec<ReverseProxyRuntimeStatus> { self.reverse_proxy.statuses() }

    pub async fn sync_reverse_proxies(
        &self,
        rules: Vec<ReverseProxyRule>,
        on_entry: Option<EntryCallback>,
    ) -> Result<Vec<ReverseProxyRuntimeStatus>, ApiForgeError> {
        let mut bundle = self.get_rules();
        bundle.reverse_proxies = rules.clone();
        self.save_rules(bundle);
        let cb = on_entry
            .or_else(|| self.last_entry_cb.lock().ok().and_then(|g| g.clone()))
            .unwrap_or_else(|| Arc::new(|_| {}));
        let ctx = self.make_ctx(false, cb)?;
        Ok(self.reverse_proxy.sync_rules(rules, ctx).await)
    }

    pub(crate) fn build_transparent_context(&self, mitm_enabled: bool) -> Result<Arc<ProxyContext>, ApiForgeError> {
        let cb: EntryCallback = self.last_entry_cb.lock().ok().and_then(|g| g.clone()).unwrap_or_else(|| Arc::new(|_| {}));
        self.make_ctx(mitm_enabled, cb)
    }

    fn make_ctx(&self, mitm_enabled: bool, cb: EntryCallback) -> Result<Arc<ProxyContext>, ApiForgeError> {
        Ok(Arc::new(ProxyContext {
            client: shared_no_proxy_client()?.clone(),
            entries: Arc::clone(&self.entries),
            exclude_hosts: Arc::clone(&self.exclude_hosts),
            rules: Arc::clone(&self.rules),
            ca: Arc::clone(&self.ca),
            breakpoints: Arc::clone(&self.breakpoints),
            scripts: Arc::clone(&self.scripts),
            client_certs: Arc::clone(&self.client_certs),
            socks_auth: Arc::clone(&self.socks_auth),
            dns_hosts: Arc::clone(&self.dns_hosts),
            map_rules: Arc::clone(&self.map_rules),
            mitm_enabled,
            callback: cb,
        }))
    }

    pub fn status(&self) -> ProxyStatus {
        let captured_count = self.entries.lock().map(|q| q.len()).unwrap_or(0);
        let rules_snap = self.get_rules();
        let active_rules_count = rules_snap.active_count();
        let throttle_profile = if rules_snap.throttle.enabled { rules_snap.throttle.profile } else { "off".into() };
        let (running, port, mitm_enabled, lan_enabled) = self
            .running.lock().ok()
            .and_then(|g| g.as_ref().map(|r| (true, r.port, r.mitm_enabled, r.lan_enabled)))
            .unwrap_or((false, 8899, true, false));
        ProxyStatus {
            running, port, captured_count, mitm_enabled, lan_enabled, lan_ip: detect_lan_ip(),
            system_proxy_enabled: self.sys_proxy.is_enabled(), active_rules_count,
            reverse_proxy_count: self.reverse_proxy.active_count(),
            pending_breakpoints: self.breakpoints.pending_count(), throttle_profile,
        }
    }

    pub fn list_entries(&self) -> Vec<ProxyTrafficEntry> {
        self.entries.lock().map(|q| q.iter().cloned().collect()).unwrap_or_default()
    }

    pub fn clear_entries(&self) {
        if let Ok(mut q) = self.entries.lock() { q.clear(); }
    }

    pub fn stop(&self) {
        self.sys_proxy.cleanup_if_active();
        self.breakpoints.release_all();
        self.scripts.release_all();
        self.reverse_proxy.stop_all();
        if let Ok(mut guard) = self.running.lock() {
            if let Some(r) = guard.take() { let _ = r.shutdown_tx.send(true); }
        }
    }

    pub async fn start<F>(&self, port: u16, on_entry: F) -> Result<ProxyStatus, ApiForgeError>
    where
        F: Fn(ProxyTrafficEntry) + Send + Sync + 'static,
    {
        self.start_with_options(
            ProxyStartOptions { port, mitm_enabled: false, lan_enabled: false, system_proxy: false },
            on_entry,
        )
        .await
    }

    pub async fn start_with_options<F>(&self, opts: ProxyStartOptions, on_entry: F) -> Result<ProxyStatus, ApiForgeError>
    where
        F: Fn(ProxyTrafficEntry) + Send + Sync + 'static,
    {
        self.stop();
        let bind_host = if opts.lan_enabled { "0.0.0.0" } else { "127.0.0.1" };
        let listener = TcpListener::bind((bind_host, opts.port))
            .await
            .map_err(|e| ApiForgeError::Server(format!("proxy bind {bind_host}:{} failed: {e}", opts.port)))?;
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(opts.port);
        if opts.mitm_enabled { let _ = self.ca.ca_info(actual_port); }

        let cb: EntryCallback = Arc::new(on_entry);
        if let Ok(mut guard) = self.last_entry_cb.lock() { *guard = Some(Arc::clone(&cb)); }
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let ctx = self.make_ctx(opts.mitm_enabled, cb)?;

        let rev_rules = self.get_rules().reverse_proxies;
        if rev_rules.iter().any(|r| r.enabled) {
            let _ = self.reverse_proxy.sync_rules(rev_rules, Arc::clone(&ctx)).await;
        }

        let conn_limit = Arc::new(Semaphore::new(MAX_PROXY_CONNS));
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => { if *shutdown_rx.borrow() { break; } }
                    accepted = listener.accept() => {
                        match accepted {
                            Ok((stream, peer_addr)) => {
                                let Ok(permit) = Arc::clone(&conn_limit).try_acquire_owned() else { drop(stream); continue; };
                                let conn_ctx = Arc::clone(&ctx);
                                tokio::spawn(async move {
                                    let _permit = permit;
                                    let _ = handle_proxy_conn(stream, peer_addr, conn_ctx).await;
                                });
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        if let Ok(mut guard) = self.running.lock() {
            *guard = Some(RunningProxy { port: actual_port, mitm_enabled: opts.mitm_enabled, lan_enabled: opts.lan_enabled, shutdown_tx });
        }
        if opts.system_proxy { let _ = self.sys_proxy.set_enabled(true, actual_port); }
        Ok(self.status())
    }
}

async fn handle_proxy_conn(mut stream: TcpStream, peer_addr: SocketAddr, ctx: Arc<ProxyContext>) -> Result<(), ApiForgeError> {
    let process_name = if peer_addr.ip().is_loopback() {
        let port = peer_addr.port();
        tokio::task::spawn_blocking(move || lookup_client_process(port)).await.unwrap_or_default()
    } else {
        peer_addr.ip().to_string()
    };

    let mut first = [0u8; 1];
    if matches!(tokio::time::timeout(Duration::from_secs(5), stream.peek(&mut first)).await, Ok(Ok(1)) if first[0] == 0x04 || first[0] == 0x05) {
        handle_socks_connection(stream, process_name, ctx).await;
        return Ok(());
    }

    let req = match read_http_request(&mut stream).await {
        ReadHttpOutcome::Eof => return Ok(()),
        ReadHttpOutcome::PayloadTooLarge => {
            write_simple_response(&mut stream, 413, "Payload Too Large", "Request payload exceeds ApiForge 4 MiB proxy limit.").await;
            return Ok(());
        }
        ReadHttpOutcome::BadRequest(msg) => {
            write_simple_response(&mut stream, 400, "Bad Request", msg).await;
            return Ok(());
        }
        ReadHttpOutcome::Request(req) => req,
    };

    if req.method.eq_ignore_ascii_case("CONNECT") {
        handle_connect_with_mitm(stream, req, process_name, ctx).await;
        return Ok(());
    }
    if try_serve_ca_download(&mut stream, &req, &ctx).await { return Ok(()); }

    let full_url = if req.target.starts_with("http://") || req.target.starts_with("https://") {
        req.target.clone()
    } else {
        let host = req.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("host"))
            .map(|(_, v)| sanitize_header_value(v)).unwrap_or_else(|| "127.0.0.1".into());
        format!("http://{host}{}", req.target)
    };
    execute_http_pipeline(&mut stream, req, full_url, "http", false, process_name, ctx).await;
    Ok(())
}
