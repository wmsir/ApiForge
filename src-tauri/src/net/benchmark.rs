use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use tokio::sync::Semaphore;

use crate::error::ApiForgeError;
use crate::models::{BenchmarkConfig, BenchmarkProgress, BenchmarkReport};
use crate::net::http_client::{build_client, build_request};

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
        let client = build_client(config.request.timeout_ms, config.request.follow_redirects)?;
        // Validate URL & request syntax upfront before launching workers.
        let _ = build_request(&client, &config.request, &config.env_variables)?;

        let run_id = uuid::Uuid::new_v4().to_string();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.active_runs.lock() {
            map.insert(run_id.clone(), Arc::clone(&cancel_flag));
        }

        let semaphore = Arc::new(Semaphore::new(concurrency));
        let completed = Arc::new(AtomicUsize::new(0));
        let succeeded = Arc::new(AtomicUsize::new(0));
        let failed = Arc::new(AtomicUsize::new(0));
        let latencies = Arc::new(Mutex::new(Vec::<f64>::with_capacity(total)));
        let histogram = Arc::new(Mutex::new(BTreeMap::<String, usize>::new()));
        let spec = Arc::new(config.request);
        let env_vars = Arc::new(config.env_variables);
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
            let s = Arc::clone(&spec);
            let ev = Arc::clone(&env_vars);
            let comp = Arc::clone(&completed);
            let succ = Arc::clone(&succeeded);
            let fail = Arc::clone(&failed);
            let lats = Arc::clone(&latencies);
            let hist = Arc::clone(&histogram);
            let cb = Arc::clone(&callback);
            let rid = run_id.clone();

            handles.push(tokio::spawn(async move {
                let req_start = Instant::now();
                let outcome = match build_request(&c, &s, &ev) {
                    Ok(builder) => match builder.send().await {
                        Ok(resp) => {
                            let code = resp.status().as_u16();
                            let _ = resp.bytes().await;
                            Ok(code)
                        }
                        Err(_) => Err("NETWORK_ERR"),
                    },
                    Err(_) => Err("BUILD_ERR"),
                };
                let ms = req_start.elapsed().as_secs_f64() * 1000.0;
                drop(permit);

                if let Ok(mut l) = lats.lock() {
                    l.push(ms);
                }
                match outcome {
                    Ok(code) => {
                        if (200..400).contains(&code) {
                            succ.fetch_add(1, Ordering::Relaxed);
                        } else {
                            fail.fetch_add(1, Ordering::Relaxed);
                        }
                        if let Ok(mut h) = hist.lock() {
                            *h.entry(code.to_string()).or_insert(0) += 1;
                        }
                    }
                    Err(tag) => {
                        fail.fetch_add(1, Ordering::Relaxed);
                        if let Ok(mut h) = hist.lock() {
                            *h.entry(tag.to_string()).or_insert(0) += 1;
                        }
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

        let mut sorted = latencies.lock().map(|l| l.clone()).unwrap_or_default();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let stats = compute_latency_stats(&sorted);
        let status_histogram = histogram.lock().map(|h| h.clone()).unwrap_or_default();

        Ok(BenchmarkReport {
            run_id,
            cancelled: cancel_flag.load(Ordering::SeqCst),
            total_requests: total,
            completed: done,
            succeeded: succ,
            failed: fail,
            elapsed_ms,
            qps: round2(done as f64 / secs),
            min_ms: stats.min,
            avg_ms: stats.avg,
            p50_ms: stats.p50,
            p95_ms: stats.p95,
            p99_ms: stats.p99,
            max_ms: stats.max,
            status_histogram,
        })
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
mod tests {
    use super::*;

    #[test]
    fn computes_exact_percentiles() {
        let data: Vec<f64> = (1..=100).map(|v| v as f64).collect();
        let stats = compute_latency_stats(&data);
        assert_eq!(stats.min, 1.0);
        assert_eq!(stats.max, 100.0);
        assert_eq!(stats.avg, 50.5);
        assert_eq!(stats.p50, 51.0);
        assert_eq!(stats.p95, 95.0);
        assert_eq!(stats.p99, 99.0);
    }
}
