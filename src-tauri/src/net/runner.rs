use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::error::ApiForgeError;
use crate::models::{
    CollectionRunProgress, CollectionRunReport, CollectionRunRequest, CollectionRunStepResult,
    EnvVariable, ExtractedVarResult, HttpRequestSpec,
};
use crate::net::http_client::execute_http_request;
use crate::net::runner_report::{format_junit_xml, format_markdown_report};
use crate::workspace::env::{interpolate_text, redact_secrets_in_text, SECRET_MASK};

const MAX_PREVIEW_CHARS: usize = 600;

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
        let selected: Vec<HttpRequestSpec> = if req.selected_request_ids.is_empty() {
            req.requests
        } else {
            req.requests
                .into_iter()
                .filter(|r| req.selected_request_ids.iter().any(|id| id == &r.id))
                .collect()
        };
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
            let resolved_url_preview =
                redact_secrets_in_text(&interpolate_text(&step_spec.url, &run_vars), &run_vars);

            let step_result = match execute_http_request(step_spec, &run_vars).await {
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
                Err(err) => CollectionRunStepResult {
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
                    error: Some(redact_secrets_in_text(&err.to_string(), &run_vars)),
                    assertions: Vec::new(),
                    extracted_vars: Vec::new(),
                    response_preview: String::new(),
                },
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

        let markdown_report = format_markdown_report(
            &collection_name,
            cancelled,
            total_steps,
            passed_steps,
            failed_steps,
            total_assertions,
            passed_assertions,
            total_duration_ms,
            &steps,
        );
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
mod tests {
    use super::*;
    use crate::models::{
        AssertionKind, AssertionRule, AuthConfig, BodyConfig, ExtractorSource, ResponseExtractor,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn chains_extracted_secret_token_across_steps_and_generates_reports() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.expect("accept");
                let mut buf = [0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req_str = String::from_utf8_lossy(&buf[..n]);
                let resp = if req_str.starts_with("POST /login") {
                    let body = r#"{"data":{"token":"super-secret-jwt-777"}}"#;
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else if req_str.starts_with("GET /me")
                    && req_str.contains("Authorization: Bearer super-secret-jwt-777")
                {
                    let body = r#"{"user":"alice","role":"admin"}"#;
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else {
                    "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        .to_string()
                };
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });

        let base = format!("http://{addr}");
        let login_req = HttpRequestSpec {
            id: "step-login".into(),
            name: "Login".into(),
            method: "POST".into(),
            url: "{{baseUrl}}/login?nonce={{$uuid}}".into(),
            params: vec![],
            headers: vec![],
            auth: AuthConfig::None,
            body: BodyConfig::Json { content: r#"{"u":"alice"}"#.into() },
            assertions: vec![AssertionRule {
                id: "a1".into(),
                kind: AssertionKind::StatusEquals,
                target: "".into(),
                expected: "200".into(),
                enabled: true,
            }],
            extractors: vec![ResponseExtractor {
                id: "x1".into(),
                enabled: true,
                name: "Auth Token".into(),
                source: ExtractorSource::JsonPath,
                expression: "$.data.token".into(),
                target_var: "auth_token".into(),
                secret: true,
            }],
            timeout_ms: 5_000,
            follow_redirects: true,
        };

        let profile_req = HttpRequestSpec {
            id: "step-me".into(),
            name: "Get Profile".into(),
            method: "GET".into(),
            url: "{{baseUrl}}/me".into(),
            params: vec![],
            headers: vec![],
            auth: AuthConfig::Bearer { token: "{{auth_token}}".into() },
            body: BodyConfig::None,
            assertions: vec![AssertionRule {
                id: "a2".into(),
                kind: AssertionKind::JsonFieldEquals,
                target: "user".into(),
                expected: "alice".into(),
                enabled: true,
            }],
            extractors: vec![],
            timeout_ms: 5_000,
            follow_redirects: true,
        };

        let runner = CollectionRunner::default();
        let report = runner
            .run(
                CollectionRunRequest {
                    collection_id: "auth-flow".into(),
                    collection_name: "Auth Flow".into(),
                    requests: vec![login_req, profile_req],
                    selected_request_ids: vec![],
                    env_variables: vec![EnvVariable {
                        key: "baseUrl".into(),
                        value: base,
                        secret: false,
                        enabled: true,
                    }],
                    delay_ms: 0,
                    stop_on_failure: true,
                    persist_extracted_vars: true,
                },
                |_| {},
            )
            .await
            .expect("runner ok");

        server.await.expect("server done");
        assert_eq!(report.passed_steps, 2);
        assert_eq!(report.failed_steps, 0);
        assert_eq!(report.passed_assertions, 2);
        // Secret extracted value must be masked in step output & reports, but present in final_vars
        assert_eq!(
            report.steps[0].extracted_vars[0].value.as_deref(),
            Some(SECRET_MASK)
        );
        assert!(!report.steps[0].response_preview.contains("super-secret-jwt-777"));
        assert!(!report.markdown_report.contains("super-secret-jwt-777"));
        assert!(report.junit_xml.contains("<testsuite"));
        assert!(report
            .final_vars
            .iter()
            .any(|v| v.key == "auth_token" && v.value == "super-secret-jwt-777" && v.secret));
    }
}
