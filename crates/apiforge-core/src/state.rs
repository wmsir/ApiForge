use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::license::LicenseManager;
use crate::mcp::client::McpClientManager;
use crate::mcp::server::McpServerService;
use crate::models::HistoryEntry;
use crate::net::benchmark::BenchmarkManager;
use crate::net::cookie_jar::CookieJar;
use crate::net::graphql_sub::GraphqlSubService;
use crate::net::grpc_bidi::GrpcBidiManager;
use crate::net::interactive_docs_server::InteractiveDocsService;
use crate::net::lan_companion_sync::LanCompanionService;
use crate::net::lan_share::LanShareService;
use crate::net::mock_server::MockService;
use crate::net::oauth2_pkce::OAuth2PkceManager;
use crate::net::proxy::ProxyService;
use crate::net::proxy_dns_hosts::DnsHostManager;
use crate::net::proxy_map_rules::ProxyMapManager;
use crate::net::runner::CollectionRunner;
use crate::net::socket_client::SocketManager;
use crate::net::socketio_client::SocketIoManager;
use crate::net::sse::SseManager;
use crate::net::ssh_tunnel::SshTunnelService;
use crate::net::team_hub::TeamHubService;
use crate::net::tun_proxy::TransparentProxyService;
use crate::net::tun_route_guard::TunRouteGuard;
use crate::net::websocket::WebSocketManager;
use crate::settings::SettingsStore;

pub use crate::net::http_exec::{
    apply_collection_defaults, apply_runtime_http_settings, execute_and_record_history,
    execute_and_record_history_cancellable,
};

const MAX_HISTORY: usize = 200;
const HISTORY_FILE: &str = "history.json";
const APP_DATA_FOLDER: &str = "cn.fwpt.apiforge";

/// Resolves a persistent OS user data directory without ever falling back to `std::env::temp_dir()`.
pub fn fallback_user_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    if let Some(dir) = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("APPDATA")) {
        let p = PathBuf::from(dir);
        if !p.as_os_str().is_empty() { return p.join(APP_DATA_FOLDER); }
    }
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        let p = PathBuf::from(home);
        if !p.as_os_str().is_empty() { return p.join("Library").join("Application Support").join(APP_DATA_FOLDER); }
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        if let Some(xdg) = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).filter(|p| !p.as_os_str().is_empty()) {
            return xdg.join(APP_DATA_FOLDER);
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from).filter(|p| !p.as_os_str().is_empty()) {
            return home.join(".local").join("share").join(APP_DATA_FOLDER);
        }
        #[cfg(target_env = "ohos")]
        return PathBuf::from("/data/storage/el2/base/haps/entry/files").join(APP_DATA_FOLDER);
    }
    #[cfg(not(target_env = "ohos"))]
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")).join(".apiforge-data")
}

/// Returns the legacy temp-dir workspace location used by early versions prior to persistent migration.
pub fn legacy_temp_workspace_dir() -> PathBuf {
    std::env::temp_dir().join("apiforge-workspace")
}

/// Computes the persistent default workspace directory (`<app_data_dir>/workspace`).
pub fn default_workspace_dir(data_dir: Option<&Path>) -> PathBuf {
    match data_dir {
        Some(dir) if !dir.as_os_str().is_empty() => dir.join("workspace"),
        _ => fallback_user_data_dir().join("workspace"),
    }
}

fn dir_has_any_entry(dir: &Path) -> bool {
    std::fs::read_dir(dir)
        .map(|mut it| it.next().is_some())
        .unwrap_or(false)
}

fn copy_dir_non_destructive(src: &Path, dst: &Path) -> std::io::Result<usize> {
    let mut copied = 0usize;
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if file_type.is_dir() {
            copied += copy_dir_non_destructive(&from, &to)?;
        } else if file_type.is_file() && !to.exists() {
            std::fs::copy(&from, &to)?;
            copied += 1;
        }
    }
    Ok(copied)
}

/// Safely migrates existing files from the legacy temp workspace into the persistent workspace
/// ONLY when the target workspace is empty and the legacy workspace exists and is non-empty.
pub fn migrate_legacy_workspace_if_needed(target: &Path, legacy: &Path) -> bool {
    if target == legacy || !legacy.is_dir() || !dir_has_any_entry(legacy) {
        return false;
    }
    if target.exists() && dir_has_any_entry(target) {
        return false;
    }
    match copy_dir_non_destructive(legacy, target) {
        Ok(count) if count > 0 => {
            log::info!(
                "migrated {count} file(s) from legacy temp workspace {} to {}",
                legacy.display(),
                target.display()
            );
            true
        }
        Ok(_) => false,
        Err(err) => {
            log::warn!("legacy workspace migration skipped: {err}");
            false
        }
    }
}

fn load_history(config_dir: Option<&Path>) -> VecDeque<HistoryEntry> {
    let Some(dir) = config_dir else {
        return VecDeque::new();
    };
    let Ok(raw) = std::fs::read_to_string(dir.join(HISTORY_FILE)) else {
        return VecDeque::new();
    };
    match serde_json::from_str::<Vec<HistoryEntry>>(&raw) {
        Ok(mut items) => {
            items.truncate(MAX_HISTORY);
            VecDeque::from(items)
        }
        Err(err) => {
            log::warn!("stored history ignored: {err}");
            VecDeque::new()
        }
    }
}

pub struct AppState {
    pub license: LicenseManager,
    pub settings: SettingsStore,
    default_workspace: PathBuf,
    history_dir: Option<PathBuf>,
    pub history: Mutex<VecDeque<HistoryEntry>>,
    http_cancels: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
    pub proxy: ProxyService,
    pub mock: MockService,
    pub ws: Arc<WebSocketManager>,
    pub sse: Arc<SseManager>,
    pub sockets: Arc<SocketManager>,
    pub grpc_bidi: Arc<GrpcBidiManager>,
    pub pkce: Arc<OAuth2PkceManager>,
    pub benchmark: Arc<BenchmarkManager>,
    pub runner: Arc<CollectionRunner>,
    pub cookie_jar: CookieJar,
    pub mcp_server: McpServerService,
    pub mcp_client: McpClientManager,
    pub socketio: Arc<SocketIoManager>,
    pub lan_share: LanShareService,
    pub transparent_proxy: TransparentProxyService,
    pub team_hub: TeamHubService,
    pub graphql_sub: GraphqlSubService,
    pub ssh_tunnel: SshTunnelService,
    pub interactive_docs: InteractiveDocsService,
    pub lan_companion: LanCompanionService,
    pub dns_hosts: Arc<DnsHostManager>,
    pub map_rules: Arc<ProxyMapManager>,
    pub tun_route_guard: Arc<TunRouteGuard>,
}

impl AppState {
    pub fn new(config_dir: Option<PathBuf>) -> Self { Self::new_with_paths(config_dir, None, None) }
    pub fn new_with_data_dir(config_dir: Option<PathBuf>, data_dir: Option<PathBuf>) -> Self { Self::new_with_paths(config_dir, data_dir, Some(legacy_temp_workspace_dir())) }

    pub fn new_with_paths(
        config_dir: Option<PathBuf>,
        data_dir: Option<PathBuf>,
        legacy_workspace: Option<PathBuf>,
    ) -> Self {
        let default_workspace = default_workspace_dir(data_dir.as_deref());
        let settings = SettingsStore::load(config_dir.clone(), default_workspace.clone());
        let effective_ws = PathBuf::from(settings.get().workspace_path);
        if effective_ws == default_workspace {
            if let Some(legacy) = legacy_workspace.as_deref() {
                migrate_legacy_workspace_if_needed(&default_workspace, legacy);
            }
        }
        let proxy = ProxyService::new(config_dir.clone());
        let dns_hosts = proxy.dns_hosts();
        let map_rules = proxy.map_rules();
        let snap = settings.get();
        proxy.set_exclude_hosts(snap.proxy_exclude_hosts);
        proxy.set_client_certs(snap.client_certs);
        let initial_history = load_history(config_dir.as_deref());
        let history_dir = config_dir.clone();
        Self {
            license: LicenseManager::load(config_dir),
            settings,
            default_workspace,
            history_dir,
            history: Mutex::new(initial_history),
            http_cancels: Mutex::new(HashMap::new()),
            proxy,
            mock: MockService::default(),
            ws: Arc::new(WebSocketManager::default()),
            sse: Arc::new(SseManager::default()),
            sockets: Arc::new(SocketManager::default()),
            grpc_bidi: Arc::new(GrpcBidiManager::default()),
            pkce: Arc::new(OAuth2PkceManager::default()),
            benchmark: Arc::new(BenchmarkManager::default()),
            runner: Arc::new(CollectionRunner::default()),
            cookie_jar: CookieJar::default(),
            mcp_server: McpServerService::default(),
            mcp_client: McpClientManager::default(),
            socketio: Arc::new(SocketIoManager::default()),
            lan_share: LanShareService::default(),
            transparent_proxy: TransparentProxyService::default(),
            team_hub: TeamHubService::default(),
            graphql_sub: GraphqlSubService::default(),
            ssh_tunnel: SshTunnelService::default(),
            interactive_docs: InteractiveDocsService::default(),
            lan_companion: LanCompanionService::default(),
            dns_hosts,
            map_rules,
            tun_route_guard: Arc::new(TunRouteGuard::default()),
        }
    }

    pub fn workspace_root(&self) -> PathBuf {
        let configured = self.settings.get().workspace_path;
        let trimmed = configured.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if candidate != legacy_temp_workspace_dir() {
                return candidate;
            }
        }
        self.default_workspace.clone()
    }

    fn persist_history(&self, items: &[HistoryEntry]) {
        let Some(dir) = self.history_dir.as_deref() else {
            return;
        };
        match serde_json::to_vec_pretty(items) {
            Ok(bytes) => {
                if let Err(err) = crate::license::write_atomic(dir, HISTORY_FILE, &bytes) {
                    log::warn!("failed to persist request history: {err}");
                }
            }
            Err(err) => log::warn!("failed to serialize request history: {err}"),
        }
    }

    pub fn push_history(&self, entry: HistoryEntry) {
        let snapshot = {
            let Ok(mut guard) = self.history.lock() else {
                return;
            };
            guard.push_front(entry);
            while guard.len() > MAX_HISTORY {
                guard.pop_back();
            }
            guard.iter().cloned().collect::<Vec<HistoryEntry>>()
        };
        self.persist_history(&snapshot);
    }

    pub fn list_history(&self) -> Vec<HistoryEntry> {
        self.history.lock().map(|q| q.iter().cloned().collect()).unwrap_or_default()
    }

    pub fn clear_history(&self) {
        if let Ok(mut guard) = self.history.lock() { guard.clear(); }
        self.persist_history(&[]);
    }

    pub fn register_http_cancel(&self, request_id: String) -> tokio::sync::oneshot::Receiver<()> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        if let Ok(mut guard) = self.http_cancels.lock() {
            if let Some(prev) = guard.insert(request_id, tx) { let _ = prev.send(()); }
        }
        rx
    }

    pub fn unregister_http_cancel(&self, request_id: &str) {
        if let Ok(mut guard) = self.http_cancels.lock() { guard.remove(request_id); }
    }

    pub fn cancel_http_request(&self, request_id: &str) -> bool {
        if let Some(sender) = self.http_cancels.lock().ok().and_then(|mut g| g.remove(request_id)) {
            let _ = sender.send(());
            true
        } else { false }
    }

    pub async fn start_transparent_proxy(
        &self,
        config: crate::net::tun_proxy::TransparentProxyConfig,
    ) -> Result<crate::net::tun_proxy::TransparentProxyStatus, crate::error::ApiForgeError> {
        let ctx = self.proxy.build_transparent_context(config.mitm_enabled)?;
        self.transparent_proxy.start(config, ctx).await
    }

    pub fn shutdown_all(&self) {
        if let Ok(mut guard) = self.http_cancels.lock() {
            for (_, tx) in guard.drain() { let _ = tx.send(()); }
        }
        self.proxy.stop();
        self.transparent_proxy.stop();
        let _ = self.tun_route_guard.rollback();
        self.mock.stop();
        self.lan_share.stop();
        self.lan_companion.stop();
        self.interactive_docs.stop();
        self.team_hub.stop();
        self.graphql_sub.close_all();
        self.ssh_tunnel.stop_all();
        self.ws.disconnect_all();
        self.sse.disconnect_all();
        self.sockets.disconnect_all();
        self.socketio.disconnect_all();
        self.grpc_bidi.close_all();
        self.benchmark.cancel_all();
        self.runner.cancel_all();
        self.mcp_server.stop();
        self.mcp_client.disconnect_all();
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
