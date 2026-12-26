use std::collections::HashMap;
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use apiforge_core::license::write_atomic_path;
use apiforge_core::models::{CollectionFile, CollectionRunStepResult, EnvVariable, EnvironmentsFile};
use apiforge_core::net::db_client::{execute_db_query, DbQueryRequest};
use apiforge_core::net::http_client::execute_http_request;
use apiforge_core::net::http_exec::apply_collection_defaults;
use apiforge_core::net::redact::redact_url_query;
use apiforge_core::net::runner::upsert_env_var;
use apiforge_core::net::runner_report::{format_junit_xml, format_markdown_report, ReportSummary};
use apiforge_core::workspace::env::interpolate_text;
use serde_json::Value;

use crate::cli_script::{eval_post_script_async, eval_pre_script, ScriptEvalContext};
use crate::cli_webhook::{send_smtp_alert_if_configured, send_webhook, SmtpAlertOpts, WebhookSummary};

const MAX_LOOP_ITERS: usize = 100;
const MAX_DELAY_MS: u64 = 60_000;

pub struct FlowRunConfig<'a> {
    pub flow_path: &'a Path,
    pub col_path: &'a Path,
    pub env_path: Option<&'a Path>,
    pub profile: Option<&'a str>,
    pub junit: Option<&'a Path>,
    pub markdown: Option<&'a Path>,
    pub webhook: Option<&'a str>,
    pub webhook_on_fail: bool,
    pub smtp: &'a SmtpAlertOpts,
}

fn parse_csv_records(input: &str) -> Vec<Vec<String>> {
    let mut chars = input.strip_prefix('\u{feff}').unwrap_or(input).chars().peekable();
    let (mut rows, mut row, mut field, mut in_q) = (Vec::new(), Vec::new(), String::new(), false);
    while let Some(ch) = chars.next() {
        if in_q {
            if ch == '"' { if chars.peek() == Some(&'"') { chars.next(); field.push('"'); } else { in_q = false; } } else { field.push(ch); }
        } else {
            match ch {
                '"' if field.is_empty() => in_q = true,
                ',' => row.push(std::mem::take(&mut field)),
                '\r' => { if chars.peek() == Some(&'\n') { chars.next(); } row.push(std::mem::take(&mut field)); rows.push(std::mem::take(&mut row)); }
                '\n' => { row.push(std::mem::take(&mut field)); rows.push(std::mem::take(&mut row)); }
                _ => field.push(ch),
            }
        }
    }
    if !field.is_empty() || !row.is_empty() { row.push(field); rows.push(row); }
    rows
}

/// Loads data-driven iteration rows from an RFC 4180 CSV file or JSON array of objects.
pub fn load_dataset_rows(path: &Path) -> Result<Vec<HashMap<String, String>>, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    let trimmed = raw.trim();
    if trimmed.is_empty() { return Ok(Vec::new()); }
    if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("json")) || trimmed.starts_with('[') {
        let items: Vec<Value> = serde_json::from_str(trimmed).map_err(|e| format!("invalid JSON dataset {}: {e}", path.display()))?;
        return items.into_iter().enumerate().map(|(i, v)| match v {
            Value::Object(m) => Ok(m.into_iter().map(|(k, x)| (k, match x { Value::Null => String::new(), Value::String(s) => s, o => o.to_string() })).collect()),
            _ => Err(format!("JSON dataset row #{i} must be an object")),
        }).collect();
    }
    let records = parse_csv_records(&raw);
    let Some(header) = records.first() else { return Ok(Vec::new()); };
    let cols: Vec<String> = header.iter().map(|h| h.trim().to_string()).collect();
    if cols.iter().all(String::is_empty) { return Err("CSV dataset header row is empty".into()); }
    Ok(records.iter().skip(1).filter(|r| !(r.len() == 1 && r[0].trim().is_empty())).map(|rec| {
        cols.iter().enumerate().filter(|(_, c)| !c.is_empty()).map(|(i, c)| (c.clone(), rec.get(i).cloned().unwrap_or_default())).collect()
    }).collect())
}

#[derive(Clone, Default)]
struct FlowState { vars: Vec<EnvVariable>, last_status: Option<u16>, steps: Vec<CollectionRunStepResult> }
type FlowFuture = Pin<Box<dyn Future<Output = (FlowState, bool)> + Send>>;

fn resolve_operand(token: &str, status: Option<u16>, vars: &[EnvVariable]) -> String {
    let t = token.trim();
    if t.len() >= 2 && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\''))) { return t[1..t.len() - 1].to_string(); }
    if t == "status" || t == "response.status" { return status.map(|s| s.to_string()).unwrap_or_else(|| "0".into()); }
    if let Some(k) = t.strip_prefix("vars.").or_else(|| t.strip_prefix("env.")) {
        return vars.iter().find(|v| v.enabled && v.key.trim() == k.trim()).map(|v| v.value.clone()).unwrap_or_default();
    }
    interpolate_text(t, vars)
}

fn eval_atom(expr: &str, status: Option<u16>, vars: &[EnvVariable]) -> bool {
    let t = expr.trim();
    if t.is_empty() { return false; }
    if let Some(inner) = t.strip_prefix('(').and_then(|s| s.strip_suffix(')')) { return eval_condition(inner, status, vars); }
    if let Some(rest) = t.strip_prefix('!') { return !eval_atom(rest, status, vars); }
    for op in ["===", "!==", "==", "!=", ">=", "<=", ">", "<"] {
        if let Some((lhs, rhs)) = t.split_once(op) {
            let (l, r) = (resolve_operand(lhs, status, vars), resolve_operand(rhs, status, vars));
            let pair = l.parse::<f64>().ok().zip(r.parse::<f64>().ok());
            let eq = l == r || pair.is_some_and(|(a, b)| a.total_cmp(&b).is_eq());
            return match op { "===" | "==" => eq, "!==" | "!=" => !eq, ">=" => pair.is_some_and(|(a, b)| a >= b), "<=" => pair.is_some_and(|(a, b)| a <= b), ">" => pair.is_some_and(|(a, b)| a > b), "<" => pair.is_some_and(|(a, b)| a < b), _ => false };
        }
    }
    let val = resolve_operand(t, status, vars);
    !val.is_empty() && !matches!(val.to_ascii_lowercase().as_str(), "false" | "0" | "null" | "undefined")
}

fn eval_condition(expr: &str, status: Option<u16>, vars: &[EnvVariable]) -> bool {
    expr.split("||").any(|or_part| or_part.split("&&").all(|and_part| eval_atom(and_part, status, vars)))
}

fn push_step(st: &mut FlowState, meta: (&str, &str, &str), status: Option<u16>, ms: u64, detail: &str, outcome: (bool, Option<String>)) {
    let ((id, name, method), (passed, error)) = (meta, outcome);
    st.steps.push(CollectionRunStepResult {
        step_index: st.steps.len(), request_id: id.into(), request_name: name.into(), method: method.into(),
        resolved_url: detail.into(), status, status_text: if passed { "OK".into() } else { "FAIL".into() },
        duration_ms: ms, size_bytes: detail.len(), passed, error, assertions: Vec::new(), extracted_vars: Vec::new(), response_preview: detail.into(),
    });
}

fn exec_nodes(nodes: Vec<Value>, col: Arc<CollectionFile>, mut state: FlowState) -> FlowFuture {
    Box::pin(async move {
        let mut all_ok = true;
        for node in nodes {
            if !node.get("enabled").and_then(Value::as_bool).unwrap_or(true) { continue; }
            let id = node.get("id").and_then(Value::as_str).unwrap_or("node").to_string();
            let kind = node.get("type").and_then(Value::as_str).unwrap_or("request");
            let name = node.get("name").and_then(Value::as_str).unwrap_or(kind).to_string();
            let t0 = Instant::now();
            match kind {
                "delay" => {
                    let ms = node.get("delayMs").and_then(Value::as_u64).unwrap_or(0).min(MAX_DELAY_MS);
                    if ms > 0 { tokio::time::sleep(Duration::from_millis(ms)).await; }
                    push_step(&mut state, (&id, &name, "DELAY"), None, ms, &format!("Waited {ms} ms"), (true, None));
                }
                "request" => {
                    let req_id = node.get("requestId").and_then(Value::as_str).unwrap_or("");
                    let Some(raw) = col.requests.iter().find(|r| r.id == req_id) else {
                        all_ok = false; push_step(&mut state, (&id, &name, "REQ"), None, 0, req_id, (false, Some(format!("Request not found: {req_id}")))); continue;
                    };
                    let spec = apply_collection_defaults(raw, Some(&col.auth), Some(&col.headers));
                    let pre_out = eval_pre_script(&spec.pre_request_script, &mut state.vars);
                    match execute_http_request(&spec, &state.vars).await {
                        Ok(mut resp) => {
                            for ext in &resp.extracted_vars { if let (true, Some(v)) = (ext.matched, &ext.value) { if !ext.target_var.is_empty() { upsert_env_var(&mut state.vars, &ext.target_var, v, ext.secret); } } }
                            if let Some(sv) = node.get("saveVar").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) { upsert_env_var(&mut state.vars, sv, &resp.body, false); }
                            let sctx = ScriptEvalContext { status: Some(resp.status), body: &resp.body, headers: &resp.headers, duration_ms: resp.duration_ms };
                            let post_out = eval_post_script_async(&spec.post_response_script, &sctx, &mut state.vars).await;
                            resp.assertions.extend(pre_out.assertions);
                            resp.assertions.extend(post_out.assertions);
                            state.last_status = Some(resp.status);
                            let passed = if resp.assertions.is_empty() { resp.status < 400 } else { resp.assertions.iter().all(|a| a.passed) };
                            if !passed { all_ok = false; }
                            state.steps.push(CollectionRunStepResult { step_index: state.steps.len(), request_id: spec.id, request_name: name, method: spec.method, resolved_url: resp.final_url, status: Some(resp.status), status_text: resp.status_text, duration_ms: resp.duration_ms, size_bytes: resp.size_bytes, passed, error: None, assertions: resp.assertions, extracted_vars: resp.extracted_vars, response_preview: resp.body.chars().take(200).collect() });
                        }
                        Err(err) => { all_ok = false; push_step(&mut state, (&id, &name, &spec.method), None, t0.elapsed().as_millis() as u64, &spec.url, (false, Some(err.to_string()))); }
                    }
                }
                "condition" => {
                    let expr = node.get("expression").and_then(Value::as_str).unwrap_or("");
                    let last_st = state.last_status;
                    let matched = eval_condition(expr, last_st, &state.vars);
                    push_step(&mut state, (&id, &name, "IF"), last_st, 0, &format!("{expr} -> {matched}"), (true, None));
                    let branch = node.get(if matched { "children" } else { "elseChildren" }).and_then(Value::as_array).cloned().unwrap_or_default();
                    let (next, ok) = exec_nodes(branch, Arc::clone(&col), state).await; state = next; if !ok { all_ok = false; }
                }
                "loop" => {
                    let count = (node.get("loopCount").and_then(Value::as_u64).unwrap_or(1) as usize).min(MAX_LOOP_ITERS);
                    let lvar = node.get("loopVar").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).unwrap_or("loopIndex");
                    let body = node.get("children").and_then(Value::as_array).cloned().unwrap_or_default();
                    for i in 0..count { upsert_env_var(&mut state.vars, lvar, &i.to_string(), false); let (next, ok) = exec_nodes(body.clone(), Arc::clone(&col), state).await; state = next; if !ok { all_ok = false; } }
                }
                "db_query" => {
                    let parsed = node.get("dbConfig").cloned().ok_or_else(|| "missing dbConfig".to_string()).and_then(|v| serde_json::from_value::<DbQueryRequest>(v).map_err(|e| e.to_string()));
                    match parsed {
                        Ok(mut cfg) => {
                            cfg.host = interpolate_text(&cfg.host, &state.vars); cfg.username = interpolate_text(&cfg.username, &state.vars);
                            cfg.password = interpolate_text(&cfg.password, &state.vars); cfg.database = interpolate_text(&cfg.database, &state.vars);
                            cfg.command = interpolate_text(&cfg.command, &state.vars);
                            match execute_db_query(cfg).await {
                                Ok(res) => {
                                    if let Some(sv) = node.get("saveVar").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) { upsert_env_var(&mut state.vars, sv, &res.raw_text, false); }
                                    if !res.ok { all_ok = false; }
                                    push_step(&mut state, (&id, &name, "DB"), None, res.duration_ms, &res.banner, (res.ok, res.error));
                                }
                                Err(e) => { all_ok = false; push_step(&mut state, (&id, &name, "DB"), None, t0.elapsed().as_millis() as u64, "", (false, Some(e.to_string()))); }
                            }
                        }
                        Err(e) => { all_ok = false; push_step(&mut state, (&id, &name, "DB"), None, 0, "", (false, Some(e))); }
                    }
                }
                "parallel" => {
                    let handles: Vec<_> = node.get("children").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().map(|c| {
                        let b = FlowState { vars: state.vars.clone(), last_status: state.last_status, steps: Vec::new() };
                        tokio::spawn(exec_nodes(vec![c], Arc::clone(&col), b))
                    }).collect();
                    for h in handles {
                        match h.await {
                            Ok((bs, ok)) => { if !ok { all_ok = false; } for mut s in bs.steps { s.step_index = state.steps.len(); state.steps.push(s); } for v in bs.vars { upsert_env_var(&mut state.vars, &v.key, &v.value, v.secret); } }
                            Err(e) => { all_ok = false; push_step(&mut state, (&id, &name, "PAR"), None, 0, "", (false, Some(e.to_string()))); }
                        }
                    }
                }
                other => push_step(&mut state, (&id, &name, &other.to_ascii_uppercase()), None, 0, "Skipped in headless CLI", (true, None)),
            }
        }
        (state, all_ok)
    })
}

pub(crate) fn render_reports(name: &str, steps: &[CollectionRunStepResult], duration_ms: u64) -> (String, String) {
    let (total_steps, passed_steps) = (steps.len(), steps.iter().filter(|s| s.passed).count());
    let failed_steps = total_steps.saturating_sub(passed_steps);
    let total_assertions: usize = steps.iter().map(|s| s.assertions.len()).sum();
    let passed_assertions: usize = steps.iter().flat_map(|s| s.assertions.iter()).filter(|a| a.passed).count();
    let md = format_markdown_report(&ReportSummary {
        collection_name: name, cancelled: false, total_steps, passed_steps, failed_steps,
        total_assertions, passed_assertions, total_duration_ms: duration_ms, steps,
    });
    (md, format_junit_xml(name, total_steps, failed_steps, duration_ms, steps))
}

pub(crate) fn load_env_profile(path: &Path, profile_name: Option<&str>) -> Result<Vec<EnvVariable>, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    let envs: EnvironmentsFile = serde_yaml::from_str(&raw).map_err(|e| format!("invalid environments YAML: {e}"))?;
    let mut merged = envs.globals;
    let prof = if let Some(want) = profile_name {
        Some(envs.profiles.iter().find(|p| p.name.eq_ignore_ascii_case(want) || p.id.eq_ignore_ascii_case(want)).ok_or_else(|| format!("environment profile not found: {want}"))?)
    } else { envs.profiles.iter().find(|p| p.id == envs.active_id).or_else(|| envs.profiles.first()) };
    if let Some(p) = prof { for v in &p.variables { upsert_env_var(&mut merged, &v.key, &v.value, v.secret); } }
    Ok(merged)
}

pub(crate) async fn notify_webhook_if_configured(
    webhook: Option<&str>, on_fail: bool, smtp: &SmtpAlertOpts, kind: &str, name: &str, steps: &[CollectionRunStepResult], duration_ms: u64,
) {
    let passed_steps = steps.iter().filter(|s| s.passed).count();
    let failed_names: Vec<String> = steps.iter().filter(|s| !s.passed).map(|s| s.request_name.clone()).collect();
    let summary = WebhookSummary { kind, name, total_steps: steps.len(), passed_steps, failed_steps: failed_names.len(), duration_ms, failed_names: &failed_names };
    if let Some(url) = webhook.map(str::trim).filter(|s| !s.is_empty()) {
        match send_webhook(url, on_fail, &summary).await {
            Ok(true) => eprintln!("Webhook notified ({})", redact_url_query(url)),
            Ok(false) => {}
            Err(e) => eprintln!("Warning: webhook delivery failed: {e}"),
        }
    }
    match send_smtp_alert_if_configured(smtp, on_fail, &summary).await {
        Ok(true) => eprintln!("SMTP alert sent to {}", smtp.to.as_deref().unwrap_or("")),
        Ok(false) => {}
        Err(e) => eprintln!("Warning: SMTP alert delivery failed: {e}"),
    }
}

/// Runs a saved ApiForge flow YAML file headlessly against a collection and optional environment file.
pub async fn run_flow_file(cfg: FlowRunConfig<'_>) -> ExitCode {
    let flow_val: Value = match std::fs::read_to_string(cfg.flow_path).map_err(|e| e.to_string()).and_then(|s| serde_yaml::from_str(&s).map_err(|e| e.to_string())) { Ok(v) => v, Err(e) => { eprintln!("Error loading flow: {e}"); return ExitCode::from(2); } };
    let col: CollectionFile = match std::fs::read_to_string(cfg.col_path).map_err(|e| e.to_string()).and_then(|s| serde_yaml::from_str(&s).map_err(|e| e.to_string())) { Ok(c) => c, Err(e) => { eprintln!("Error loading collection: {e}"); return ExitCode::from(2); } };
    let vars = match cfg.env_path { Some(p) => match load_env_profile(p, cfg.profile) { Ok(v) => v, Err(e) => { eprintln!("Error: {e}"); return ExitCode::from(2); } }, None => Vec::new() };
    let flow_name = flow_val.get("name").and_then(Value::as_str).unwrap_or("Test Flow").to_string();
    let nodes = flow_val.get("nodes").and_then(Value::as_array).cloned().unwrap_or_default();
    let started = Instant::now();
    let (state, ok) = exec_nodes(nodes, Arc::new(col), FlowState { vars, last_status: None, steps: Vec::new() }).await;
    let total_ms = started.elapsed().as_millis() as u64;
    for s in &state.steps { eprintln!("[{}] {} {} ({} ms)", if s.passed { "PASS" } else { "FAIL" }, s.method, s.request_name, s.duration_ms); }
    let (total, passed) = (state.steps.len(), state.steps.iter().filter(|s| s.passed).count());
    let failed = total.saturating_sub(passed);
    let (md, xml) = render_reports(&flow_name, &state.steps, total_ms);
    if let Some(p) = cfg.junit { if let Err(e) = write_atomic_path(p, xml.as_bytes()) { eprintln!("Error writing JUnit: {e}"); return ExitCode::from(2); } }
    if let Some(p) = cfg.markdown { if let Err(e) = write_atomic_path(p, md.as_bytes()) { eprintln!("Error writing Markdown: {e}"); return ExitCode::from(2); } }
    notify_webhook_if_configured(cfg.webhook, cfg.webhook_on_fail, cfg.smtp, "flow", &flow_name, &state.steps, total_ms).await;
    println!("{flow_name} — {passed}/{total} passed ({failed} failed) in {total_ms} ms");
    if ok && failed == 0 { ExitCode::SUCCESS } else { ExitCode::from(1) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn loads_rfc4180_csv_and_json_datasets() {
        let dir = std::env::temp_dir().join(format!("apiforge_ds_{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let (csv_p, json_p) = (dir.join("users.csv"), dir.join("items.json"));
        std::fs::write(&csv_p, "\u{feff}name,note,role\r\n\"Ada, \"\"L\"\"\",\"line1\nline2\",admin\r\nBob,simple,user\r\n\r\n").unwrap();
        let rows = load_dataset_rows(&csv_p).expect("csv");
        assert_eq!((rows.len(), rows[0]["name"].as_str(), rows[0]["note"].as_str(), rows[1]["role"].as_str()), (2, "Ada, \"L\"", "line1\nline2", "user"));
        std::fs::write(&json_p, r#"[{"id":1,"ok":true,"tag":null,"name":"alpha"}]"#).unwrap();
        let jrows = load_dataset_rows(&json_p).expect("json");
        assert_eq!((jrows[0]["id"].as_str(), jrows[0]["ok"].as_str(), jrows[0]["tag"].as_str()), ("1", "true", ""));
    }

    #[tokio::test]
    async fn evaluates_conditions_and_runs_headless_flow() {
        let vars = vec![EnvVariable { key: "token".into(), value: "abc".into(), secret: false, enabled: true }];
        assert!(eval_condition("status == 200 && vars.token", Some(200), &vars) && !eval_condition("status == 200 && !vars.token", Some(200), &vars));
        assert!(eval_condition("status >= 400 || vars.token == 'abc'", Some(201), &vars));
        let dir = std::env::temp_dir().join(format!("apiforge_flow_{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let (col_p, flow_p, junit_p, md_p) = (dir.join("col.yaml"), dir.join("flow.yaml"), dir.join("out.xml"), dir.join("out.md"));
        std::fs::write(&col_p, "id: c1\nname: Demo\nrequests: []\n").unwrap();
        std::fs::write(&flow_p, "id: f1\nname: Smoke Flow\nnodes:\n  - { id: c1, type: condition, name: Check, enabled: true, expression: 'status == 0', children: [{ id: l1, type: loop, name: Repeat, enabled: true, loopCount: 3, loopVar: idx, children: [{ id: d1, type: delay, name: Pause, enabled: true, delayMs: 0 }] }] }\n  - { id: p1, type: parallel, name: Fan, enabled: true, children: [{ id: d2, type: delay, name: P1, enabled: true, delayMs: 0 }, { id: d3, type: delay, name: P2, enabled: true, delayMs: 0 }] }\n").unwrap();
        let smtp = SmtpAlertOpts::default();
        let code = run_flow_file(FlowRunConfig { flow_path: &flow_p, col_path: &col_p, env_path: None, profile: None, junit: Some(&junit_p), markdown: Some(&md_p), webhook: None, webhook_on_fail: false, smtp: &smtp }).await;
        assert_eq!(code, ExitCode::SUCCESS);
        assert!(std::fs::read_to_string(&junit_p).unwrap().contains("Smoke Flow") && std::fs::read_to_string(&md_p).unwrap().contains("6/6 passed"));
    }
}
