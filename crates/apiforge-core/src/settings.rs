use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
use crate::license::write_atomic;
use crate::net::tls_certs::ClientCertConfig;
use crate::state::legacy_temp_workspace_dir;

const SETTINGS_FILE: &str = "settings.json";

pub fn default_proxy_exclude_hosts() -> Vec<String> {
    vec!["fwpt.cn".to_string(), "*.local".to_string()]
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: String,
    pub locale: String,
    pub workspace_path: String,
    pub default_timeout_ms: u64,
    pub follow_redirects: bool,
    pub proxy_port: u16,
    pub mock_port: u16,
    #[serde(default = "default_proxy_exclude_hosts")]
    pub proxy_exclude_hosts: Vec<String>,
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_true")]
    pub telemetry_enabled: bool,
    #[serde(default)]
    pub client_certs: Vec<ClientCertConfig>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "light".to_string(),
            locale: "en".to_string(),
            workspace_path: String::new(),
            default_timeout_ms: 15_000,
            follow_redirects: true,
            proxy_port: 8899,
            mock_port: 9099,
            proxy_exclude_hosts: default_proxy_exclude_hosts(),
            auto_check_updates: true,
            telemetry_enabled: true,
            client_certs: Vec::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct SettingsStore {
    storage_dir: Option<PathBuf>,
    current: Arc<RwLock<AppSettings>>,
}

impl SettingsStore {
    pub fn load(storage_dir: Option<PathBuf>, default_workspace: PathBuf) -> Self {
        let mut settings = storage_dir
            .as_deref()
            .and_then(|dir| std::fs::read_to_string(dir.join(SETTINGS_FILE)).ok())
            .and_then(|raw| serde_json::from_str::<AppSettings>(&raw).ok())
            .unwrap_or_default();

        let legacy_temp = legacy_temp_workspace_dir();
        let trimmed = settings.workspace_path.trim();
        let needs_persistent_default =
            trimmed.is_empty() || std::path::Path::new(trimmed) == legacy_temp;
        if needs_persistent_default {
            settings.workspace_path = default_workspace.to_string_lossy().to_string();
        }
        Self {
            storage_dir,
            current: Arc::new(RwLock::new(settings)),
        }
    }

    pub fn get(&self) -> AppSettings {
        self.current.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn save(&self, next: AppSettings) -> Result<AppSettings, ApiForgeError> {
        if let Some(dir) = &self.storage_dir {
            let bytes = serde_json::to_vec_pretty(&next)?;
            write_atomic(dir, SETTINGS_FILE, &bytes)?;
        }
        if let Ok(mut guard) = self.current.write() {
            *guard = next.clone();
        }
        Ok(next)
    }
}
