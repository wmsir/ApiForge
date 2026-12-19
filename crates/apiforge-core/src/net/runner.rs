use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::error::ApiForgeError;
use crate::models::{
    CollectionRunProgress, CollectionRunReport, CollectionRunRequest, CollectionRunStepResult,
    EnvVariable, ExtractedVarResult, HttpRequestSpec,
};
use crate::net::http_client::{
    execute_http_request_with_client, execute_http_request_with_limit, MAX_RESPONSE_BODY_BYTES,
};
use crate::net::http_exec::apply_collection_defaults;
use crate::net::runner_report::{format_junit_xml, format_markdown_report, ReportSummary};
use crate::workspace::env::{interpolate_text, redact_secrets_in_text, SECRET_MASK};

const MAX_PREVIEW_CHARS: usize = 600;

pub type StepValidator = Arc<
    dyn Fn(
            &HttpRequestSpec,
            &[EnvVariable],
        ) -> Pin<Box<dyn Future<Output = Result<Option<reqwest::Client>, String>> + Send>>
        + Send
        + Sync,
>;

#[derive(Default)]
pub struct CollectionRunner {
    active_runs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl CollectionRunner {
    pub fn cancel(&self, run_id: Option<&str>) -> bool {
        if let Ok(map) = self.active_runs.lock() {
            if let Some(id) = run_id {
                if let Some(flag) = map.get(id) {
                    flag.store(true, Ordering::SeqCst);
                    return true;
                }
                return false;
            }
            let mut any = false;
            for flag in map.values() {
                flag.store(true, Ordering::SeqCst);
                any = true;
            }
            return any;
        }
        false
    }

    pub fn cancel_all(&self) {
        let _ = self.cancel(None);
    }

    pub async fn run<F>(
        &self,
        req: CollectionRunRequest,
        on_progress: F,
    ) -> Result<CollectionRunReport, ApiForgeError>
    where
        F: Fn(CollectionRunProgress) + Send + Sync,
    {
        self.run_with_options(req, MAX_RESPONSE_BODY_BYTES, None, on_progress)
            .await
    }

    pub async fn run_with_options<F>(
        &self,
        req: CollectionRunRequest,
        max_body_bytes: usize,
        step_validator: Option<StepValidator>,
        on_progress: F,
    ) -> Result<CollectionRunReport, ApiForgeError>
    where
        F: Fn(CollectionRunProgress) + Send + Sync,
    {
        let col_auth = req.collection_auth.as_ref();
        let col_headers = req.collection_headers.as_deref();
        let selected: Vec<HttpRequestSpec> = if req.selected_request_ids.is_empty() {
            req.requests
        } else {
            let allowed: HashSet<&str> =
                req.selected_request_ids.iter().map(String::as_str).collect();
            req.requests
                .into_iter()
                .filter(|r| allowed.contains(r.id.as_str()))
                .collect()
        }
        .into_iter()
        .map(|spec| apply_collection_defaults(&spec, col_auth, col_headers))
        .collect();
        if selected.is_empty() {
            return Err(ApiForgeError::InvalidInput(
                "no requests selected to run".into(),
            ));
        }

        let run_id = uuid::Uuid::new_v4().to_string();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.active_runs.lock() {
            map.insert(run_id.clone(), Arc::clone(&cancel_flag));
        }

        let collection_name = if req.collection_name.trim().is_empty() {
            req.collection_id.clone()
        } else {
            req.collection_name.clone()
        };
        let total_steps = selected.len();
        let delay = Duration::from_millis(req.delay_ms.min(30_000));
        let mut run_vars = req.env_variables;
        let mut steps = Vec::with_capacity(total_steps);
        let started = Instant::now();

        for (idx, step_spec) in selected.iter().enumerate() {
            if cancel_flag.load(Ordering::SeqCst) {
                break;
            }
            let step_started = Instant::now();

            let outcome = if let Some(validator) = &step_validator {
                match validator(step_spec, &run_vars).await {
                    Ok(Some(pinned)) => execute_http_request_with_client(
                        &pinned,
                        step_spec,
                        &run_vars,
                        None,
                        max_body_bytes,
                    )
                    .await
                    .map_err(|e| e.to_string()),
                    Ok(None) => execute_http_request_with_limit(step_spec, &run_vars, max_body_bytes)
                        .await
                        .map_err(|e| e.to_string()),
                    Err(msg) => Err(msg),
                }
            } else {
                execute_http_request_with_limit(step_spec, &run_vars, max_body_bytes)
                    .await
                    .map_err(|e| e.to_string())
            };

            let step_result = match outcome {
                Ok(resp) => {
                    for ext in &resp.extracted_vars {
                        if let (true, Some(val)) = (ext.matched, &ext.value) {
                            if !ext.target_var.is_empty() {
                                upsert_env_var(&mut run_vars, &ext.target_var, val, ext.secret);
                            }
                        }
                    }
                    let all_assertions_pass = resp.assertions.iter().all(|a| a.passed);
                    let passed = if resp.assertions.is_empty() {
                        resp.status < 400
                    } else {
                        all_assertions_pass
                    };
                    let masked_extracted: Vec<ExtractedVarResult> = resp
                        .extracted_vars
                        .into_iter()
                        .map(|mut e| {
                            if e.secret && e.value.is_some() {
                                e.value = Some(SECRET_MASK.to_string());
                            }
                            e
                        })
                        .collect();
                    let safe_preview = redact_secrets_in_text(
                        &truncate_chars(&resp.body, MAX_PREVIEW_CHARS),
                        &run_vars,
                    );
                    let safe_url = redact_secrets_in_text(&resp.final_url, &run_vars);
                    CollectionRunStepResult {
                        step_index: idx,
                        request_id: step_spec.id.clone(),
                        request_name: step_spec.name.clone(),
                        method: step_spec.method.clone(),
                        resolved_url: safe_url,
                        status: Some(resp.status),
                        status_text: resp.status_text,
                        duration_ms: resp.duration_ms,
                        size_bytes: resp.size_bytes,
                        passed,
                        error: None,
                        assertions: resp.assertions,
                        extracted_vars: masked_extracted,
                        response_preview: safe_preview,
                    }
                }
                Err(err) => {
                    let resolved_url_preview = redact_secrets_in_text(
                        &interpolate_text(&step_spec.url, &run_vars),
                        &run_vars,
                    );
                    CollectionRunStepResult {
                        step_index: idx,
                        request_id: step_spec.id.clone(),
                        request_name: step_spec.name.clone(),
                        method: step_spec.method.clone(),
                        resolved_url: resolved_url_preview,
                        status: None,
                        status_text: String::new(),
                        duration_ms: step_started.elapsed().as_millis() as u64,
                        size_bytes: 0,
                        passed: false,
                        error: Some(redact_secrets_in_text(&err, &run_vars)),
                        assertions: Vec::new(),
                        extracted_vars: Vec::new(),
                        response_preview: String::new(),
                    }
                }
            };

            on_progress(CollectionRunProgress {
                run_id: run_id.clone(),
                step_index: idx,
                total_steps,
                request_name: step_result.request_name.clone(),
                passed: step_result.passed,
                status: step_result.status,
                duration_ms: step_result.duration_ms,
            });

            let failed_now = !step_result.passed;
            steps.push(step_result);

            if req.stop_on_failure && failed_now {
                break;
            }
            if !delay.is_zero() && idx + 1 < total_steps && !cancel_flag.load(Ordering::SeqCst) {
                tokio::time::sleep(delay).await;
            }
        }

        if let Ok(mut map) = self.active_runs.lock() {
            map.remove(&run_id);
        }

        let cancelled = cancel_flag.load(Ordering::SeqCst);
        let executed_steps = steps.len();
        let passed_steps = steps.iter().filter(|s| s.passed).count();
        let failed_steps = executed_steps.saturating_sub(passed_steps);
        let total_assertions: usize = steps.iter().map(|s| s.assertions.len()).sum();
        let passed_assertions: usize = steps
            .iter()
            .flat_map(|s| s.assertions.iter())
            .filter(|a| a.passed)
            .count();
        let total_duration_ms = started.elapsed().as_millis() as u64;

        let markdown_report = format_markdown_report(&ReportSummary {
            collection_name: &collection_name,
            cancelled,
            total_steps,
            passed_steps,
            failed_steps,
            total_assertions,
            passed_assertions,
            total_duration_ms,
            steps: &steps,
        });
        let junit_xml = format_junit_xml(
            &collection_name,
            total_steps,
            failed_steps,
            total_duration_ms,
            &steps,
        );

        Ok(CollectionRunReport {
            run_id,
            collection_id: req.collection_id,
            collection_name,
            cancelled,
            total_steps,
            executed_steps,
            passed_steps,
            failed_steps,
            total_assertions,
            passed_assertions,
            total_duration_ms,
            steps,
            final_vars: run_vars,
            markdown_report,
            junit_xml,
        })
    }
}

pub fn upsert_env_var(vars: &mut Vec<EnvVariable>, key: &str, value: &str, secret: bool) {
    let trimmed = key.trim();
    if let Some(existing) = vars.iter_mut().find(|v| v.key.trim() == trimmed) {
        existing.value = value.to_string();
        existing.enabled = true;
        if secret {
            existing.secret = true;
        }
    } else {
        vars.push(EnvVariable {
            key: trimmed.to_string(),
            value: value.to_string(),
            secret,
            enabled: true,
        });
    }
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let taken: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{taken}...")
    } else {
        taken
    }
}

#[cfg(test)]
#[path = "runner_tests.rs"]
mod tests;
