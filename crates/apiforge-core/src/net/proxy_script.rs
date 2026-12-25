use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

use crate::models::KeyValueItem;
use crate::net::proxy_rules::{matches_pattern, method_matches};

const SCRIPT_EVAL_TIMEOUT: Duration = Duration::from_secs(5);

pub type ProxyScriptCallback = Arc<dyn Fn(ProxyScriptEvalEvent) + Send + Sync>;

fn default_true() -> bool {
    true
}

fn default_phase() -> String {
    "both".to_string()
}

fn default_language() -> String {
    "javascript".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyScriptRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub url_pattern: String,
    #[serde(default)]
    pub method: String,
    #[serde(default = "default_phase")]
    pub phase: String,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default)]
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyScriptEvalEvent {
    pub id: String,
    pub rule_id: String,
    pub phase: String,
    pub code: String,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub status: Option<u16>,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyScriptEvalResult {
    pub id: String,
    #[serde(default)]
    pub modified: bool,
    #[serde(default)]
    pub abort: bool,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub status: Option<u16>,
    #[serde(default)]
    pub headers: Option<Vec<KeyValueItem>>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Default)]
pub struct ProxyScriptManager {
    pending: Mutex<HashMap<String, oneshot::Sender<ProxyScriptEvalResult>>>,
    callback: Mutex<Option<ProxyScriptCallback>>,
}

impl ProxyScriptManager {
    pub fn set_callback(&self, cb: ProxyScriptCallback) {
        if let Ok(mut guard) = self.callback.lock() {
            *guard = Some(cb);
        }
    }

    pub fn has_listener(&self) -> bool {
        self.callback.lock().is_ok_and(|g| g.is_some())
    }

    pub fn find_matching_rules<'a>(
        rules: &'a [ProxyScriptRule],
        phase: &str,
        method: &str,
        url: &str,
    ) -> Vec<&'a ProxyScriptRule> {
        rules
            .iter()
            .filter(|rule| {
                if !rule.enabled || rule.code.trim().is_empty() {
                    return false;
                }
                if !method_matches(&rule.method, method) {
                    return false;
                }
                let p = rule.phase.trim();
                let phase_ok =
                    p.is_empty() || p.eq_ignore_ascii_case("both") || p.eq_ignore_ascii_case(phase);
                phase_ok && matches_pattern(&rule.url_pattern, url)
            })
            .collect()
    }

    pub async fn eval_and_wait(&self, event: ProxyScriptEvalEvent) -> ProxyScriptEvalResult {
        let id = event.id.clone();
        let cb = self.callback.lock().ok().and_then(|g| g.clone());
        let Some(callback) = cb else {
            return noop_result(id, None);
        };

        let (tx, rx) = oneshot::channel();
        if let Ok(mut guard) = self.pending.lock() {
            guard.insert(id.clone(), tx);
        }
        callback(event);

        let result = match tokio::time::timeout(SCRIPT_EVAL_TIMEOUT, rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => noop_result(id.clone(), Some("script evaluator closed".into())),
            Err(_) => noop_result(id.clone(), Some("script evaluation timed out (5s)".into())),
        };
        if let Ok(mut guard) = self.pending.lock() {
            guard.remove(&id);
        }
        result
    }

    pub fn resolve(&self, result: ProxyScriptEvalResult) -> bool {
        let sender = self
            .pending
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(&result.id));
        if let Some(tx) = sender {
            let _ = tx.send(result);
            true
        } else {
            false
        }
    }

    pub fn release_all(&self) {
        if let Ok(mut guard) = self.pending.lock() {
            for (id, tx) in guard.drain() {
                let _ = tx.send(noop_result(id, None));
            }
        }
    }
}

fn noop_result(id: String, error: Option<String>) -> ProxyScriptEvalResult {
    ProxyScriptEvalResult {
        id,
        modified: false,
        abort: false,
        method: None,
        url: None,
        status: None,
        headers: None,
        body: None,
        error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_enabled_rules_by_phase_method_and_url() {
        let rules = [
            ProxyScriptRule {
                id: "r1".into(),
                name: "Auth header".into(),
                enabled: true,
                url_pattern: "*api.example.com/*".into(),
                method: "POST".into(),
                phase: "request".into(),
                language: "javascript".into(),
                code: "request.headers['X-Test'] = '1';".into(),
            },
            ProxyScriptRule {
                id: "r2".into(),
                name: "Disabled".into(),
                enabled: false,
                url_pattern: "*".into(),
                method: String::new(),
                phase: "both".into(),
                language: "javascript".into(),
                code: "context.abort();".into(),
            },
            ProxyScriptRule {
                id: "r3".into(),
                name: "Both phases".into(),
                enabled: true,
                url_pattern: "*example.com*".into(),
                method: "ALL".into(),
                phase: "both".into(),
                language: "javascript".into(),
                code: "// inspect".into(),
            },
        ];

        let req_hits = ProxyScriptManager::find_matching_rules(
            &rules,
            "request",
            "POST",
            "https://api.example.com/v1/orders",
        );
        assert_eq!(req_hits.len(), 2);
        assert_eq!(req_hits[0].id, "r1");
        assert_eq!(req_hits[1].id, "r3");

        let resp_hits = ProxyScriptManager::find_matching_rules(
            &rules,
            "response",
            "POST",
            "https://api.example.com/v1/orders",
        );
        assert_eq!(resp_hits.len(), 1);
        assert_eq!(resp_hits[0].id, "r3");
    }

    #[tokio::test]
    async fn evaluates_and_resolves_script_mutation() {
        let mgr = Arc::new(ProxyScriptManager::default());
        assert!(!mgr.has_listener());

        let mgr_cb = Arc::clone(&mgr);
        mgr.set_callback(Arc::new(move |evt| {
            let inner = Arc::clone(&mgr_cb);
            tokio::spawn(async move {
                inner.resolve(ProxyScriptEvalResult {
                    id: evt.id,
                    modified: true,
                    abort: false,
                    method: None,
                    url: None,
                    status: None,
                    headers: Some(vec![KeyValueItem {
                        key: "X-Injected".into(),
                        value: "ok".into(),
                        enabled: true,
                    }]),
                    body: Some(r#"{"patched":true}"#.into()),
                    error: None,
                });
            });
        }));
        assert!(mgr.has_listener());

        let res = mgr
            .eval_and_wait(ProxyScriptEvalEvent {
                id: "eval-1".into(),
                rule_id: "r1".into(),
                phase: "request".into(),
                code: "request.headers['X-Injected'] = 'ok';".into(),
                method: "POST".into(),
                url: "https://api.example.com/items".into(),
                status: None,
                headers: vec![],
                body: "{}".into(),
            })
            .await;

        assert!(res.modified);
        assert!(!res.abort);
        assert_eq!(res.body.as_deref(), Some(r#"{"patched":true}"#));
        assert_eq!(res.headers.as_ref().map(Vec::len), Some(1));
    }

    #[tokio::test]
    async fn release_all_unblocks_pending_waiters() {
        let mgr = Arc::new(ProxyScriptManager::default());
        let mgr_release = Arc::clone(&mgr);
        mgr.set_callback(Arc::new(move |_| {
            let inner = Arc::clone(&mgr_release);
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                inner.release_all();
            });
        }));

        let res = mgr
            .eval_and_wait(ProxyScriptEvalEvent {
                id: "eval-2".into(),
                rule_id: "r1".into(),
                phase: "response".into(),
                code: "// pending".into(),
                method: "GET".into(),
                url: "https://api.example.com/health".into(),
                status: Some(200),
                headers: vec![],
                body: String::new(),
            })
            .await;

        assert!(!res.modified);
        assert!(!res.abort);
    }
}
