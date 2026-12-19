use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use tokio::sync::Semaphore;

use crate::error::ApiForgeError;
use crate::models::{BenchmarkConfig, BenchmarkProgress, BenchmarkReport, EnvVariable, HttpRequestSpec};
use crate::net::http_client::{
    build_request, prepare_request, shared_client_with_tls, PreparedHttpRequest,
    MAX_RESPONSE_BODY_BYTES,
};
use crate::workspace::env::{interpolate_request, request_has_dynamic_vars};

struct BenchmarkStats {
    latencies: Vec<f64>,
    histogram: BTreeMap<String, usize>,
}

enum PreparedTarget {
    Static(PreparedHttpRequest),
    Dynamic {
        spec: Box<HttpRequestSpec>,
        env_vars: Vec<EnvVariable>,
    },
}

impl PreparedTarget {
    fn from_config(
        client: &reqwest::Client,
        spec: HttpRequestSpec,
        env_vars: Vec<EnvVariable>,
    ) -> Result<Self, ApiForgeError> {
        if request_has_dynamic_vars(&spec) {
            let _ = build_request(client, &spec, &env_vars)?;
            Ok(Self::Dynamic { spec: Box::new(spec), env_vars })
        } else {
            let resolved = interpolate_request(&spec, &env_vars);
            let prepared = prepare_request(&resolved)?;
            Ok(Self::Static(prepared))
        }
    }

    fn build(&self, client: &reqwest::Client) -> Result<reqwest::RequestBuilder, ApiForgeError> {
        match self {
            Self::Static(prepared) => Ok(prepared.to_builder(client)),
            Self::Dynamic { spec, env_vars } => build_request(client, spec.as_ref(), env_vars),
        }
    }
}

#[derive(Default)]
pub struct BenchmarkManager {
    active_runs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl BenchmarkManager {
    pub fn cancel(&self, run_id: &str) -> bool {
        if let Ok(map) = self.active_runs.lock() {
            if let Some(flag) = map.get(run_id) {
                flag.store(true, Ordering::SeqCst);
                return true;
            }
        }
        false
    }

    pub fn cancel_all(&self) {
        if let Ok(map) = self.active_runs.lock() {
            for flag in map.values() {
                flag.store(true, Ordering::SeqCst);
            }
        }
    }

    pub async fn run<F>(
        self: &Arc<Self>,
        config: BenchmarkConfig,
        on_progress: F,
    ) -> Result<BenchmarkReport, ApiForgeError>
    where
        F: Fn(BenchmarkProgress) + Send + Sync + 'static,
    {
        let concurrency = config.concurrency.clamp(1, 64);
        let total = config.total_requests.clamp(1, 2000);
        let client = shared_client_with_tls(
            config.request.follow_redirects,
            config.request.verify_tls,
        )?
        .clone();
        let target = Arc::new(PreparedTarget::from_config(
            &client,
            config.request,
            config.env_variables,
        )?);

        let run_id = uuid::Uuid::new_v4().to_string();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.active_runs.lock() {
            map.insert(run_id.clone(), Arc::clone(&cancel_flag));
        }

        let semaphore = Arc::new(Semaphore::new(concurrency));
        let completed = Arc::new(AtomicUsize::new(0));
        let succeeded = Arc::new(AtomicUsize::new(0));
        let failed = Arc::new(AtomicUsize::new(0));
        let stats = Arc::new(Mutex::new(BenchmarkStats {
            latencies: Vec::with_capacity(total),
            histogram: BTreeMap::new(),
        }));
        let callback = Arc::new(on_progress);
        let started = Instant::now();
        let emit_every = (total / 25).max(1);

        let mut handles = Vec::with_capacity(total);
        for _ in 0..total {
            if cancel_flag.load(Ordering::SeqCst) {
                break;
            }
            let permit = semaphore
                .clone()
                .acquire_owned()
                .await
                .map_err(|e| ApiForgeError::Server(e.to_string()))?;
            if cancel_flag.load(Ordering::SeqCst) {
                drop(permit);
                break;
            }
            let c = client.clone();
            let tgt = Arc::clone(&target);
            let comp = Arc::clone(&completed);
            let succ = Arc::clone(&succeeded);
            let fail = Arc::clone(&failed);
            let st_lock = Arc::clone(&stats);
            let cb = Arc::clone(&callback);
            let rid = run_id.clone();

            handles.push(tokio::spawn(async move {
                let req_start = Instant::now();
                let outcome = match tgt.build(&c) {
                    Ok(builder) => match builder.send().await {
                        Ok(resp) => {
                            let code = resp.status().as_u16();
                            drain_response_stream(resp).await;
                            Ok(code)
                        }
                        Err(_) => Err("NETWORK_ERR"),
                    },
                    Err(_) => Err("BUILD_ERR"),
                };
                let ms = req_start.elapsed().as_secs_f64() * 1000.0;
                drop(permit);

                let hist_key: Cow<'static, str> = match outcome {
                    Ok(code) => {
                        if (200..400).contains(&code) {
                            succ.fetch_add(1, Ordering::Relaxed);
                        } else {
                            fail.fetch_add(1, Ordering::Relaxed);
                        }
                        status_code_key(code)
                    }
                    Err(tag) => {
                        fail.fetch_add(1, Ordering::Relaxed);
                        Cow::Borrowed(tag)
                    }
                };

                if let Ok(mut guard) = st_lock.lock() {
                    guard.latencies.push(ms);
                    if let Some(count) = guard.histogram.get_mut(hist_key.as_ref()) {
                        *count += 1;
                    } else {
                        guard.histogram.insert(hist_key.into_owned(), 1);
                    }
                }

                let done = comp.fetch_add(1, Ordering::SeqCst) + 1;
                if done == total || done.is_multiple_of(emit_every) {
                    let elapsed_ms = started.elapsed().as_millis() as u64;
                    let secs = (elapsed_ms as f64 / 1000.0).max(0.001);
                    cb(BenchmarkProgress {
                        run_id: rid,
                        completed: done,
                        total,
                        succeeded: succ.load(Ordering::Relaxed),
                        failed: fail.load(Ordering::Relaxed),
                        elapsed_ms,
                        current_qps: round2(done as f64 / secs),
                    });
                }
            }));
        }

        for h in handles {
            let _ = h.await;
        }
        if let Ok(mut map) = self.active_runs.lock() {
            map.remove(&run_id);
        }

        let elapsed_ms = started.elapsed().as_millis() as u64;
        let done = completed.load(Ordering::SeqCst);
        let succ = succeeded.load(Ordering::SeqCst);
        let fail = failed.load(Ordering::SeqCst);
        let secs = (elapsed_ms as f64 / 1000.0).max(0.001);

        let (mut sorted, status_histogram) = match stats.lock() {
            Ok(mut guard) => (
                std::mem::take(&mut guard.latencies),
                std::mem::take(&mut guard.histogram),
            ),
            Err(_) => (Vec::new(), BTreeMap::new()),
        };
        sorted.sort_by(|a, b| a.total_cmp(b));
        let latency_stats = compute_latency_stats(&sorted);

        Ok(BenchmarkReport {
            run_id,
            cancelled: cancel_flag.load(Ordering::SeqCst),
            total_requests: total,
            completed: done,
            succeeded: succ,
            failed: fail,
            elapsed_ms,
            qps: round2(done as f64 / secs),
            min_ms: latency_stats.min,
            avg_ms: latency_stats.avg,
            p50_ms: latency_stats.p50,
            p95_ms: latency_stats.p95,
            p99_ms: latency_stats.p99,
            max_ms: latency_stats.max,
            status_histogram,
        })
    }
}

async fn drain_response_stream(mut resp: reqwest::Response) {
    let mut drained = 0usize;
    while let Ok(Some(chunk)) = resp.chunk().await {
        drained = drained.saturating_add(chunk.len());
        if drained >= MAX_RESPONSE_BODY_BYTES {
            break;
        }
    }
}

fn status_code_key(code: u16) -> Cow<'static, str> {
    match code {
        200 => Cow::Borrowed("200"),
        201 => Cow::Borrowed("201"),
        204 => Cow::Borrowed("204"),
        301 => Cow::Borrowed("301"),
        302 => Cow::Borrowed("302"),
        304 => Cow::Borrowed("304"),
        400 => Cow::Borrowed("400"),
        401 => Cow::Borrowed("401"),
        403 => Cow::Borrowed("403"),
        404 => Cow::Borrowed("404"),
        429 => Cow::Borrowed("429"),
        500 => Cow::Borrowed("500"),
        502 => Cow::Borrowed("502"),
        503 => Cow::Borrowed("503"),
        504 => Cow::Borrowed("504"),
        other => Cow::Owned(other.to_string()),
    }
}

pub struct LatencyStats {
    pub min: f64,
    pub avg: f64,
    pub p50: f64,
    pub p95: f64,
    pub p99: f64,
    pub max: f64,
}

pub fn percentile_sorted(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let clamped = p.clamp(0.0, 100.0);
    let idx = ((clamped / 100.0) * ((sorted.len() - 1) as f64)).round() as usize;
    round2(sorted[idx.min(sorted.len() - 1)])
}

pub fn compute_latency_stats(sorted: &[f64]) -> LatencyStats {
    if sorted.is_empty() {
        return LatencyStats { min: 0.0, avg: 0.0, p50: 0.0, p95: 0.0, p99: 0.0, max: 0.0 };
    }
    let sum: f64 = sorted.iter().sum();
    LatencyStats {
        min: round2(sorted[0]),
        avg: round2(sum / sorted.len() as f64),
        p50: percentile_sorted(sorted, 50.0),
        p95: percentile_sorted(sorted, 95.0),
        p99: percentile_sorted(sorted, 99.0),
        max: round2(*sorted.last().unwrap_or(&0.0)),
    }
}

fn round2(val: f64) -> f64 {
    (val * 100.0).round() / 100.0
}

#[cfg(test)]
#[path = "benchmark_tests.rs"]
mod tests;
