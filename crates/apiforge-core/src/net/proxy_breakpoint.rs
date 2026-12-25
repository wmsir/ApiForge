use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::oneshot;

use crate::models_proxy::{BreakpointDecision, BreakpointPauseEvent, BreakpointPhase, BreakpointRule};
use crate::net::proxy_rules::{matches_pattern, method_matches};

const BREAKPOINT_TIMEOUT: Duration = Duration::from_secs(120);

type BreakpointCallback = Arc<dyn Fn(BreakpointPauseEvent) + Send + Sync>;

struct PendingEntry {
    event: BreakpointPauseEvent,
    tx: oneshot::Sender<BreakpointDecision>,
}

pub struct BreakpointManager {
    pending: Mutex<HashMap<String, PendingEntry>>,
    callback: Mutex<Option<BreakpointCallback>>,
}

impl Default for BreakpointManager {
    fn default() -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
            callback: Mutex::new(None),
        }
    }
}

impl BreakpointManager {
    pub fn set_callback(&self, cb: BreakpointCallback) {
        if let Ok(mut guard) = self.callback.lock() {
            *guard = Some(cb);
        }
    }

    pub fn clear_callback(&self) {
        if let Ok(mut guard) = self.callback.lock() {
            *guard = None;
        }
    }

    pub fn has_listener(&self) -> bool {
        self.callback.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    pub fn matches_rule(
        rules: &[BreakpointRule],
        phase: &str,
        method: &str,
        url: &str,
    ) -> bool {
        for rule in rules {
            if !rule.enabled || !method_matches(&rule.method, method) {
                continue;
            }
            let phase_ok = match rule.phase {
                BreakpointPhase::Both => true,
                BreakpointPhase::Request => phase == "request",
                BreakpointPhase::Response => phase == "response",
            };
            if phase_ok && matches_pattern(&rule.url_pattern, url) {
                return true;
            }
        }
        false
    }

    pub async fn pause_and_wait(&self, event: BreakpointPauseEvent) -> BreakpointDecision {
        let id = event.id.clone();
        let cb = self.callback.lock().ok().and_then(|g| g.clone());
        let Some(callback) = cb else {
            return skip_decision(id);
        };

        let (tx, rx) = oneshot::channel();
        if let Ok(mut guard) = self.pending.lock() {
            guard.insert(
                id.clone(),
                PendingEntry {
                    event: event.clone(),
                    tx,
                },
            );
        }
        callback(event);

        let decision = match tokio::time::timeout(BREAKPOINT_TIMEOUT, rx).await {
            Ok(Ok(d)) => d,
            _ => skip_decision(id.clone()),
        };
        if let Ok(mut guard) = self.pending.lock() {
            guard.remove(&id);
        }
        decision
    }

    pub fn resolve(&self, decision: BreakpointDecision) -> bool {
        let entry = self
            .pending
            .lock()
            .ok()
            .and_then(|mut g| g.remove(&decision.id));
        if let Some(p) = entry {
            let _ = p.tx.send(decision);
            true
        } else {
            false
        }
    }

    pub fn list_pending(&self) -> Vec<BreakpointPauseEvent> {
        self.pending
            .lock()
            .map(|g| g.values().map(|v| v.event.clone()).collect())
            .unwrap_or_default()
    }

    pub fn pending_count(&self) -> usize {
        self.pending.lock().map(|g| g.len()).unwrap_or(0)
    }

    pub fn release_all(&self) {
        if let Ok(mut guard) = self.pending.lock() {
            for (id, entry) in guard.drain() {
                let _ = entry.tx.send(skip_decision(id));
            }
        }
    }
}

fn skip_decision(id: String) -> BreakpointDecision {
    BreakpointDecision {
        id,
        action: "skip".to_string(),
        method: None,
        url: None,
        status: None,
        headers: None,
        body: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pauses_and_resumes_with_modified_payload() {
        let mgr = Arc::new(BreakpointManager::default());
        let mgr_cb = Arc::clone(&mgr);
        mgr.set_callback(Arc::new(move |evt| {
            let mgr_inner = Arc::clone(&mgr_cb);
            tokio::spawn(async move {
                mgr_inner.resolve(BreakpointDecision {
                    id: evt.id,
                    action: "resume".into(),
                    method: Some("POST".into()),
                    url: None,
                    status: None,
                    headers: None,
                    body: Some(r#"{"tampered":true}"#.into()),
                });
            });
        }));

        let decision = mgr
            .pause_and_wait(BreakpointPauseEvent {
                id: "bp-1".into(),
                phase: "request".into(),
                method: "GET".into(),
                url: "https://api.example.com/v1/items".into(),
                status: None,
                headers: vec![],
                body: String::new(),
                created_at_ms: 1,
            })
            .await;

        assert_eq!(decision.action, "resume");
        assert_eq!(decision.method.as_deref(), Some("POST"));
        assert_eq!(decision.body.as_deref(), Some(r#"{"tampered":true}"#));
        assert_eq!(mgr.pending_count(), 0);
    }
}
