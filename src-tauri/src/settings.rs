use std::path::PathBuf;
use std::sync::RwLock;

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
use crate::license::write_atomic;

const SETTINGS_FILE: &str = "settings.json";

pub fn default_proxy_exclude_hosts() -> Vec<String> {
    vec!["fwpt.cn".to_string(), "*.local".to_string()]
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
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "light".to_string(),
            locale: "zh-CN".to_string(),
            workspace_path: String::new(),
            default_timeout_ms: 15_000,
            follow_redirects: true,
            proxy_port: 8899,
            mock_port: 9099,
            proxy_exclude_hosts: default_proxy_exclude_hosts(),
        }
    }
}

#[derive(Debug)]
pub struct SettingsStore {
    storage_dir: Option<PathBuf>,
    current: RwLock<AppSettings>,
}

impl SettingsStore {
    pub fn load(storage_dir: Option<PathBuf>) -> Self {
        let mut settings = storage_dir
            .as_deref()
            .and_then(|dir| std::fs::read_to_string(dir.join(SETTINGS_FILE)).ok())
            .and_then(|raw| serde_json::from_str::<AppSettings>(&raw).ok())
            .unwrap_or_default();

        if settings.workspace_path.is_empty() {
            if let Some(dir) = &storage_dir {
                settings.workspace_path = dir.join("workspace").to_string_lossy().to_string();
            }
        }
        Self {
            storage_dir,
            current: RwLock::new(settings),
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
