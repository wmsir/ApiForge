//! Guards time-limited licenses against the system clock being turned back.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::license::key::today_day;
use crate::license::store::write_atomic;

const SEEN_FILE: &str = "license.seen";

#[derive(Debug)]
pub struct LicenseClock {
    storage_dir: Option<PathBuf>,
    latest_seen: Mutex<i64>,
}

impl LicenseClock {
    pub fn load(storage_dir: Option<PathBuf>) -> Self {
        let stored = storage_dir
            .as_deref()
            .and_then(|dir| std::fs::read_to_string(dir.join(SEEN_FILE)).ok())
            .and_then(|text| text.trim().parse::<i64>().ok())
            .unwrap_or(i64::MIN);
        Self {
            storage_dir,
            latest_seen: Mutex::new(stored),
        }
    }

    pub fn effective_today(&self) -> i64 {
        self.observe(today_day())
    }

    fn observe(&self, today: i64) -> i64 {
        let Ok(mut latest) = self.latest_seen.lock() else {
            return today;
        };
        if today > *latest {
            *latest = today;
            if let Some(dir) = &self.storage_dir {
                persist(dir, today);
            }
        }
        *latest
    }
}

fn persist(dir: &Path, day: i64) {
    if let Err(err) = write_atomic(dir, SEEN_FILE, day.to_string().as_bytes()) {
        log::warn!("could not record license clock: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_never_goes_backwards() {
        let tmp = tempfile::tempdir().expect("tmp");
        let clock = LicenseClock::load(Some(tmp.path().to_path_buf()));
        assert_eq!(clock.observe(1000), 1000);
        assert_eq!(clock.observe(900), 1000);

        let reloaded = LicenseClock::load(Some(tmp.path().to_path_buf()));
        assert_eq!(reloaded.observe(950), 1000);
        assert_eq!(reloaded.observe(1001), 1001);
    }
}
