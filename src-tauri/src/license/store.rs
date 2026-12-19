use std::path::{Path, PathBuf};
use std::sync::RwLock;

use serde::Serialize;

use crate::error::ApiForgeError;
use crate::license::clock::LicenseClock;
use crate::license::key::{
    canonical_key, format_day, uses_dev_key, verify_license_key, Edition, LicensePayload,
    EMBEDDED_PUBKEY_HEX,
};

const LICENSE_FILE: &str = "license.key";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LicenseState {
    Free,
    Active,
    Expired,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseStatus {
    pub state: LicenseState,
    pub edition: Option<Edition>,
    pub license_id: Option<String>,
    pub issued_at: Option<String>,
    pub expires_at: Option<String>,
    pub seats: Option<u8>,
    pub dev_key_build: bool,
}

impl LicenseStatus {
    pub fn free() -> Self {
        Self {
            state: LicenseState::Free,
            edition: None,
            license_id: None,
            issued_at: None,
            expires_at: None,
            seats: None,
            dev_key_build: uses_dev_key(),
        }
    }

    fn from_payload(payload: &LicensePayload, today: i64) -> Self {
        Self {
            state: if payload.is_expired(today) {
                LicenseState::Expired
            } else {
                LicenseState::Active
            },
            edition: Some(payload.edition),
            license_id: Some(payload.license_id_hex()),
            issued_at: Some(format_day(payload.issued_day)),
            expires_at: (payload.expires_day != 0).then(|| format_day(payload.expires_day)),
            seats: Some(payload.seats),
            dev_key_build: uses_dev_key(),
        }
    }

    pub fn is_pro(&self) -> bool {
        self.state == LicenseState::Active
    }
}

#[derive(Debug)]
pub struct LicenseManager {
    storage_dir: Option<PathBuf>,
    payload: RwLock<Option<LicensePayload>>,
    clock: LicenseClock,
}

impl LicenseManager {
    pub fn load(storage_dir: Option<PathBuf>) -> Self {
        let payload = storage_dir
            .as_deref()
            .and_then(|dir| std::fs::read_to_string(dir.join(LICENSE_FILE)).ok())
            .and_then(|text| match verify_license_key(&text, EMBEDDED_PUBKEY_HEX) {
                Ok(payload) => Some(payload),
                Err(err) => {
                    log::warn!("stored license ignored: {err}");
                    None
                }
            });
        Self {
            clock: LicenseClock::load(storage_dir.clone()),
            storage_dir,
            payload: RwLock::new(payload),
        }
    }

    pub fn status(&self) -> LicenseStatus {
        let payload = self.payload.read().ok().and_then(|p| p.clone());
        match payload {
            Some(payload) => LicenseStatus::from_payload(&payload, self.clock.effective_today()),
            None => LicenseStatus::free(),
        }
    }

    pub fn activate(&self, key_text: &str) -> Result<LicenseStatus, ApiForgeError> {
        self.activate_with_pubkey(key_text, EMBEDDED_PUBKEY_HEX)
    }

    pub fn activate_with_pubkey(
        &self,
        key_text: &str,
        pubkey: &str,
    ) -> Result<LicenseStatus, ApiForgeError> {
        let payload = verify_license_key(key_text, pubkey)?;
        let status = LicenseStatus::from_payload(&payload, self.clock.effective_today());
        if status.state == LicenseState::Expired {
            return Err(ApiForgeError::LicenseExpired(
                status.expires_at.clone().unwrap_or_default(),
            ));
        }
        if let Some(dir) = &self.storage_dir {
            write_atomic(dir, LICENSE_FILE, canonical_key(key_text).as_bytes())?;
        }
        if let Ok(mut guard) = self.payload.write() {
            *guard = Some(payload);
        }
        Ok(status)
    }

    pub fn deactivate(&self) -> Result<LicenseStatus, ApiForgeError> {
        if let Some(dir) = &self.storage_dir {
            let path = dir.join(LICENSE_FILE);
            if path.exists() {
                std::fs::remove_file(path)?;
            }
        }
        if let Ok(mut guard) = self.payload.write() {
            *guard = None;
        }
        Ok(LicenseStatus::free())
    }

    pub fn require_pro(&self, features: &[&str]) -> Result<(), ApiForgeError> {
        if features.is_empty() || self.status().is_pro() {
            return Ok(());
        }
        Err(ApiForgeError::ProRequired(features.join(", ")))
    }
}

pub fn write_atomic(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), ApiForgeError> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)) {
            let _ = std::fs::remove_file(&tmp);
            return Err(err.into());
        }
    }
    if let Err(err) = std::fs::rename(&tmp, dir.join(name)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

pub fn write_atomic_path(path: &Path, bytes: &[u8]) -> Result<(), ApiForgeError> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .ok_or_else(|| ApiForgeError::InvalidInput("file path has no file name".into()))?;
    write_atomic(parent, file_name, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::license::key::DEV_PUBKEY_HEX;

    const DEV_SEED: &[u8; 32] = b"APIFORGE-DEV-ONLY-SIGNING-SEED01";

    #[test]
    fn activation_persists_reloads_and_gates_pro() {
        let tmp = tempfile::tempdir().expect("tmp");
        let manager = LicenseManager::load(Some(tmp.path().to_path_buf()));
        assert!(manager.require_pro(&["proxy_start"]).is_err());
        assert!(manager.require_pro(&["mock_start"]).is_err());
        assert!(manager.require_pro(&["run_benchmark"]).is_err());
        assert!(manager.require_pro(&[]).is_ok());

        let key = crate::license::key::tests::issue(DEV_SEED, 1, 0);
        let status = manager.activate_with_pubkey(&key, DEV_PUBKEY_HEX).expect("activate");
        assert!(status.is_pro());
        assert!(manager.require_pro(&["proxy_start"]).is_ok());

        if uses_dev_key() {
            let reloaded = LicenseManager::load(Some(tmp.path().to_path_buf()));
            assert!(reloaded.status().is_pro());
        }

        manager.deactivate().expect("deactivate");
        assert!(!manager.status().is_pro());
    }

    #[test]
    fn expired_key_is_refused() {
        let manager = LicenseManager::load(None);
        let key = crate::license::key::tests::issue(DEV_SEED, 1, 1);
        assert!(matches!(
            manager.activate_with_pubkey(&key, DEV_PUBKEY_HEX),
            Err(ApiForgeError::LicenseExpired(_))
        ));
    }
}
