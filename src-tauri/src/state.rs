use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::license::LicenseManager;
use crate::models::HistoryEntry;
use crate::net::benchmark::BenchmarkManager;
use crate::net::mock_server::MockService;
use crate::net::proxy::ProxyService;
use crate::net::runner::CollectionRunner;
use crate::net::sse::SseManager;
use crate::net::websocket::WebSocketManager;
use crate::settings::SettingsStore;

const MAX_HISTORY: usize = 200;

pub struct AppState {
    pub license: LicenseManager,
    pub settings: SettingsStore,
    pub history: Mutex<VecDeque<HistoryEntry>>,
    pub proxy: ProxyService,
    pub mock: MockService,
    pub ws: Arc<WebSocketManager>,
    pub sse: Arc<SseManager>,
    pub benchmark: Arc<BenchmarkManager>,
    pub runner: Arc<CollectionRunner>,
}

impl AppState {
    pub fn new(config_dir: Option<PathBuf>) -> Self {
        let settings = SettingsStore::load(config_dir.clone());
        let proxy = ProxyService::default();
        proxy.set_exclude_hosts(settings.get().proxy_exclude_hosts);
        Self {
            license: LicenseManager::load(config_dir),
            settings,
            history: Mutex::new(VecDeque::new()),
            proxy,
            mock: MockService::default(),
            ws: Arc::new(WebSocketManager::default()),
            sse: Arc::new(SseManager::default()),
            benchmark: Arc::new(BenchmarkManager::default()),
            runner: Arc::new(CollectionRunner::default()),
        }
    }

    pub fn workspace_root(&self) -> PathBuf {
        let configured = self.settings.get().workspace_path;
        if !configured.trim().is_empty() {
            return PathBuf::from(configured);
        }
        std::env::temp_dir().join("apiforge-workspace")
    }

    pub fn push_history(&self, entry: HistoryEntry) {
        if let Ok(mut guard) = self.history.lock() {
            guard.push_front(entry);
            while guard.len() > MAX_HISTORY {
                guard.pop_back();
            }
        }
    }

    pub fn list_history(&self) -> Vec<HistoryEntry> {
        self.history
            .lock()
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn clear_history(&self) {
        if let Ok(mut guard) = self.history.lock() {
            guard.clear();
        }
    }

    pub fn shutdown_all(&self) {
        self.proxy.stop();
        self.mock.stop();
        self.ws.disconnect_all();
        self.sse.disconnect_all();
        self.benchmark.cancel_all();
        self.runner.cancel_all();
    }
}
