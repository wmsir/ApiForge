use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};

use crate::models_proxy::{ReverseProxyRule, ReverseProxyRuntimeStatus};
use crate::net::proxy_http::{read_http_request, ReadHttpOutcome};
use crate::net::proxy_pipeline::execute_http_pipeline;
use crate::net::proxy_tunnel::{write_custom_response, write_simple_response, ProxyContext};

const MAX_REV_CONNS: usize = 64;

struct RunningReverse {
    rule: ReverseProxyRule,
    shutdown_tx: Option<watch::Sender<bool>>,
    request_count: Arc<AtomicU64>,
    running: bool,
    error: Option<String>,
}

#[derive(Default)]
pub struct ReverseProxyManager {
    instances: Mutex<HashMap<String, RunningReverse>>,
}

impl ReverseProxyManager {
    pub fn statuses(&self) -> Vec<ReverseProxyRuntimeStatus> {
        self.instances
            .lock()
            .map(|g| {
                g.values()
                    .map(|inst| ReverseProxyRuntimeStatus {
                        id: inst.rule.id.clone(),
                        listen_port: inst.rule.listen_port,
                        target_url: inst.rule.target_url.clone(),
                        running: inst.running,
                        request_count: inst.request_count.load(Ordering::Relaxed),
                        error: inst.error.clone(),
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn active_count(&self) -> usize {
        self.instances
            .lock()
            .map(|g| g.values().filter(|i| i.running).count())
            .unwrap_or(0)
    }

    pub fn stop_all(&self) {
        if let Ok(mut guard) = self.instances.lock() {
            for (_, inst) in guard.drain() {
                if let Some(tx) = inst.shutdown_tx {
                    let _ = tx.send(true);
                }
            }
        }
    }

    pub(crate) async fn sync_rules(
        &self,
        rules: Vec<ReverseProxyRule>,
        ctx: Arc<ProxyContext>,
    ) -> Vec<ReverseProxyRuntimeStatus> {
        self.stop_all();
        let mut next_map = HashMap::new();

        for rule in rules {
            if !rule.enabled || rule.listen_port == 0 || rule.target_url.trim().is_empty() {
                continue;
            }
            let counter = Arc::new(AtomicU64::new(0));
            match TcpListener::bind(("127.0.0.1", rule.listen_port)).await {
                Ok(listener) => {
                    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
                    let rule_clone = rule.clone();
                    let counter_clone = Arc::clone(&counter);
                    let ctx_clone = Arc::clone(&ctx);
                    let sem = Arc::new(Semaphore::new(MAX_REV_CONNS));

                    tokio::spawn(async move {
                        loop {
                            tokio::select! {
                                _ = shutdown_rx.changed() => {
                                    if *shutdown_rx.borrow() { break; }
                                }
                                accepted = listener.accept() => {
                                    match accepted {
                                        Ok((stream, _)) => {
                                            let Ok(permit) = Arc::clone(&sem).try_acquire_owned() else {
                                                drop(stream);
                                                continue;
                                            };
                                            let r = rule_clone.clone();
                                            let c = Arc::clone(&counter_clone);
                                            let cx = Arc::clone(&ctx_clone);
                                            tokio::spawn(async move {
                                                let _permit = permit;
                                                handle_reverse_conn(stream, r, c, cx).await;
                                            });
                                        }
                                        Err(_) => break,
                                    }
                                }
                            }
                        }
                    });

                    next_map.insert(
                        rule.id.clone(),
                        RunningReverse {
                            rule,
                            shutdown_tx: Some(shutdown_tx),
                            request_count: counter,
                            running: true,
                            error: None,
                        },
                    );
                }
                Err(err) => {
                    next_map.insert(
                        rule.id.clone(),
                        RunningReverse {
                            rule,
                            shutdown_tx: None,
                            request_count: counter,
                            running: false,
                            error: Some(format!("bind failed: {err}")),
                        },
                    );
                }
            }
        }

        if let Ok(mut guard) = self.instances.lock() {
            *guard = next_map;
        }
        self.statuses()
    }
}

async fn handle_reverse_conn(
    mut stream: TcpStream,
    rule: ReverseProxyRule,
    counter: Arc<AtomicU64>,
    ctx: Arc<ProxyContext>,
) {
    let mut req = match read_http_request(&mut stream).await {
        ReadHttpOutcome::Eof => return,
        ReadHttpOutcome::PayloadTooLarge => {
            write_simple_response(&mut stream, 413, "Payload Too Large", "Payload too large.")
                .await;
            return;
        }
        ReadHttpOutcome::BadRequest(msg) => {
            write_simple_response(&mut stream, 400, "Bad Request", msg).await;
            return;
        }
        ReadHttpOutcome::Request(r) => r,
    };

    counter.fetch_add(1, Ordering::Relaxed);

    if rule.enable_cors && req.method.eq_ignore_ascii_case("OPTIONS") {
        let hdrs = vec![
            ("Access-Control-Allow-Origin".into(), "*".into()),
            (
                "Access-Control-Allow-Methods".into(),
                "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD".into(),
            ),
            ("Access-Control-Allow-Headers".into(), "*".into()),
            ("Access-Control-Max-Age".into(), "86400".into()),
        ];
        write_custom_response(&mut stream, 204, &hdrs, &[]).await;
        return;
    }

    let base = rule.target_url.trim().trim_end_matches('/');
    let path = if req.target.starts_with('/') {
        req.target.clone()
    } else {
        format!("/{}", req.target)
    };
    let full_url = format!("{base}{path}");

    if rule.rewrite_host {
        if let Ok(parsed) = url::Url::parse(&full_url) {
            if let Some(host) = parsed.host_str() {
                let host_hdr = match parsed.port() {
                    Some(p) => format!("{host}:{p}"),
                    None => host.to_string(),
                };
                req.headers.retain(|(k, _)| !k.eq_ignore_ascii_case("host"));
                req.headers.push(("Host".into(), host_hdr));
            }
        }
    }

    execute_http_pipeline(&mut stream, req, full_url, "reverse-proxy", rule.enable_cors, "reverse-proxy".into(), ctx).await;
}
