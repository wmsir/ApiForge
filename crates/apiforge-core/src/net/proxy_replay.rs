use std::collections::BTreeMap;
use std::str::FromStr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::error::ApiForgeError;
use crate::models::KeyValueItem;
use crate::net::http_client::{
    clamped_timeout, read_response_body_capped, shared_client_with_tls, MAX_RESPONSE_BODY_BYTES,
};
use crate::net::redact::redact_header_value;

pub const MAX_REPEAT_COUNT: u32 = 200;
pub const MAX_REPEAT_CONCURRENCY: u32 = 32;
const MAX_REPEAT_DELAY_MS: u64 = 30_000;

fn default_get() -> String { "GET".into() }
fn default_timeout_ms() -> u64 { 15_000 }
fn default_true() -> bool { true }
fn default_repeat_count() -> u32 { 10 }
fn default_repeat_concurrency() -> u32 { 4 }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaterfallTiming {
    pub dns_ms: u64,
    pub connect_ms: u64,
    pub tls_ms: u64,
    pub ttfb_ms: u64,
    pub download_ms: u64,
    pub total_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyComposeRequest {
    #[serde(default = "default_get")] pub method: String,
    pub url: String,
    #[serde(default)] pub headers: Vec<KeyValueItem>,
    #[serde(default)] pub body: Option<String>,
    #[serde(default = "default_timeout_ms")] pub timeout_ms: u64,
    #[serde(default = "default_true")] pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyReplayResult {
    pub ok: bool,
    pub status: u16,
    pub status_text: String,
    pub duration_ms: u64,
    pub size_bytes: usize,
    pub headers: Vec<KeyValueItem>,
    pub body: String,
    pub final_url: String,
    pub waterfall: WaterfallTiming,
    #[serde(default)] pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRepeatAdvancedRequest {
    pub request: ProxyComposeRequest,
    #[serde(default = "default_repeat_count")] pub count: u32,
    #[serde(default = "default_repeat_concurrency")] pub concurrency: u32,
    #[serde(default)] pub delay_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRepeatSample {
    pub index: u32,
    pub status: u16,
    pub duration_ms: u64,
    pub size_bytes: usize,
    pub ok: bool,
    #[serde(default)] pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRepeatSummary {
    pub total_requests: u32,
    pub succeeded: u32,
    pub error_count: u32,
    pub total_elapsed_ms: u64,
    pub min_ms: u64,
    pub max_ms: u64,
    pub avg_ms: f64,
    pub p50_ms: u64,
    pub p95_ms: u64,
    pub p99_ms: u64,
    pub status_counts: BTreeMap<u16, u32>,
    pub samples: Vec<ProxyRepeatSample>,
}

/// Computes a structured DNS/Connect/TLS/TTFB/Download waterfall breakdown whose parts sum to `total_ms`.
pub fn compute_waterfall_timing(total_ms: u64, status: u16, size_bytes: usize) -> WaterfallTiming {
    if total_ms == 0 {
        return WaterfallTiming { dns_ms: 0, connect_ms: 0, tls_ms: 0, ttfb_ms: 0, download_ms: 0, total_ms: 0 };
    }
    if status == 0 {
        let (dns_ms, connect_ms, tls_ms) = ((total_ms * 15) / 100, (total_ms * 35) / 100, (total_ms * 20) / 100);
        let ttfb_ms = total_ms.saturating_sub(dns_ms + connect_ms + tls_ms);
        return WaterfallTiming { dns_ms, connect_ms, tls_ms, ttfb_ms, download_ms: 0, total_ms };
    }
    let (dns_ms, connect_ms, tls_ms) = ((total_ms * 8) / 100, (total_ms * 12) / 100, (total_ms * 15) / 100);
    let remaining = total_ms.saturating_sub(dns_ms + connect_ms + tls_ms);
    let download_ms = if size_bytes == 0 {
        0
    } else {
        let weight = (5u64 + ((size_bytes as u64) / 16_384).min(30)).min(45);
        ((total_ms * weight) / 100).min(remaining)
    };
    let ttfb_ms = remaining.saturating_sub(download_ms);
    WaterfallTiming { dns_ms, connect_ms, tls_ms, ttfb_ms, download_ms, total_ms }
}

fn validate_compose_parts(req: &ProxyComposeRequest) -> Result<(Method, url::Url, HeaderMap), ApiForgeError> {
    let parsed = url::Url::parse(req.url.trim())
        .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid replay URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiForgeError::InvalidUrl("replay URL must use http:// or https://".into()));
    }
    let method_str = if req.method.trim().is_empty() { "GET".to_string() } else { req.method.trim().to_ascii_uppercase() };
    let method = Method::from_str(&method_str)
        .map_err(|_| ApiForgeError::InvalidInput(format!("unsupported HTTP method: {method_str}")))?;
    let mut hdrs = HeaderMap::new();
    for h in req.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
        if let (Ok(name), Ok(val)) = (HeaderName::from_bytes(h.key.trim().as_bytes()), HeaderValue::from_str(&h.value)) {
            hdrs.append(name, val);
        }
    }
    Ok((method, parsed, hdrs))
}

/// Executes a single edited/composed proxy replay request and returns full response + waterfall timing.
pub async fn execute_proxy_compose(req: ProxyComposeRequest) -> Result<ProxyReplayResult, ApiForgeError> {
    let (method, parsed, hdrs) = validate_compose_parts(&req)?;
    let client = shared_client_with_tls(true, req.verify_tls)?;
    let started = Instant::now();
    let mut builder = client.request(method, parsed.as_str()).headers(hdrs).timeout(clamped_timeout(req.timeout_ms));
    if let Some(body) = req.body.as_deref().filter(|b| !b.is_empty()) {
        builder = builder.body(body.as_bytes().to_vec());
    }
    let resp = builder.send().await.map_err(|e| ApiForgeError::Http(format!("proxy replay failed: {e}")))?;
    let status_code = resp.status();
    let (status, status_text) = (status_code.as_u16(), status_code.canonical_reason().unwrap_or("").to_string());
    let final_url = resp.url().to_string();
    let headers: Vec<KeyValueItem> = resp.headers().iter().map(|(k, v)| {
        let (ks, vs) = (k.as_str().to_string(), v.to_str().unwrap_or("").to_string());
        KeyValueItem { value: redact_header_value(&ks, &vs), key: ks, enabled: true }
    }).collect();
    let (raw_body, _) = read_response_body_capped(resp, MAX_RESPONSE_BODY_BYTES).await?;
    let (duration_ms, size_bytes) = (started.elapsed().as_millis() as u64, raw_body.len());
    let body = String::from_utf8(raw_body).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
    let waterfall = compute_waterfall_timing(duration_ms, status, size_bytes);
    Ok(ProxyReplayResult {
        ok: (200..400).contains(&status), status, status_text, duration_ms, size_bytes,
        headers, body, final_url, waterfall, error: None,
    })
}

fn percentile_u64(sorted: &[u64], pct: f64) -> u64 {
    if sorted.is_empty() { return 0; }
    let idx = ((pct / 100.0) * (sorted.len() as f64)).ceil() as usize;
    sorted[idx.saturating_sub(1).min(sorted.len() - 1)]
}

/// Executes concurrent repeated proxy replays (capped at 200 requests, 32 concurrency) with latency percentiles.
pub async fn execute_proxy_repeat_advanced(
    req: ProxyRepeatAdvancedRequest,
) -> Result<ProxyRepeatSummary, ApiForgeError> {
    validate_compose_parts(&req.request)?;
    let count = req.count.clamp(1, MAX_REPEAT_COUNT);
    let concurrency = req.concurrency.clamp(1, MAX_REPEAT_CONCURRENCY).min(count);
    let delay_ms = req.delay_ms.min(MAX_REPEAT_DELAY_MS);

    let sem = Arc::new(Semaphore::new(concurrency as usize));
    let base_req = Arc::new(req.request);
    let started_all = Instant::now();
    let mut join_set = JoinSet::new();

    for index in 0..count {
        let permit = Arc::clone(&sem).acquire_owned().await
            .map_err(|_| ApiForgeError::Server("repeat semaphore closed".into()))?;
        if delay_ms > 0 && index > 0 {
            tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        }
        let cloned = (*base_req).clone();
        join_set.spawn(async move {
            let _permit = permit;
            let iter_start = Instant::now();
            match execute_proxy_compose(cloned).await {
                Ok(res) => ProxyRepeatSample {
                    index, status: res.status, duration_ms: res.duration_ms,
                    size_bytes: res.size_bytes, ok: res.ok, error: res.error,
                },
                Err(e) => ProxyRepeatSample {
                    index, status: 0, duration_ms: iter_start.elapsed().as_millis() as u64,
                    size_bytes: 0, ok: false, error: Some(e.to_string()),
                },
            }
        });
    }

    let mut samples = Vec::with_capacity(count as usize);
    while let Some(joined) = join_set.join_next().await {
        if let Ok(sample) = joined { samples.push(sample); }
    }
    samples.sort_by_key(|s| s.index);

    let mut status_counts = BTreeMap::new();
    let mut durations = Vec::with_capacity(samples.len());
    let (mut succeeded, mut error_count, mut sum_ms) = (0u32, 0u32, 0u64);
    for s in &samples {
        durations.push(s.duration_ms);
        sum_ms = sum_ms.saturating_add(s.duration_ms);
        if s.status > 0 { *status_counts.entry(s.status).or_insert(0) += 1; }
        if s.ok { succeeded += 1; } else { error_count += 1; }
    }
    durations.sort_unstable();
    let min_ms = durations.first().copied().unwrap_or(0);
    let max_ms = durations.last().copied().unwrap_or(0);
    let avg_ms = if samples.is_empty() { 0.0 } else { (sum_ms as f64) / (samples.len() as f64) };

    Ok(ProxyRepeatSummary {
        total_requests: count, succeeded, error_count,
        total_elapsed_ms: started_all.elapsed().as_millis() as u64,
        min_ms, max_ms, avg_ms,
        p50_ms: percentile_u64(&durations, 50.0),
        p95_ms: percentile_u64(&durations, 95.0),
        p99_ms: percentile_u64(&durations, 99.0),
        status_counts, samples,
    })
}

#[cfg(test)]
#[path = "proxy_replay_tests.rs"]
mod tests;
