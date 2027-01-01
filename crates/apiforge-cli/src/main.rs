mod cli_js_engine;
mod cli_script;
mod cli_webhook;
mod extra_cmds;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use apiforge_core::license::write_atomic_path;
use apiforge_core::models::{CollectionFile, CollectionRunStepResult, ExportFormat, MockRule};
use apiforge_core::net::http_client::execute_http_request;
use apiforge_core::net::http_exec::apply_collection_defaults;
use apiforge_core::net::mock_server::{generate_rules_from_collection, MockService};
use apiforge_core::net::runner::upsert_env_var;
use apiforge_core::workspace::env::{interpolate_text, redact_secrets_in_text};
use apiforge_core::workspace::export::export_collection;
use cli_script::{eval_post_script_async, eval_pre_script, ScriptEvalContext};
use cli_webhook::SmtpAlertOpts;
use extra_cmds::{load_env_profile, notify_webhook_if_configured, render_reports, FlowRunConfig};

const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, PartialEq, Eq)]
struct RunOpts {
    collection: PathBuf, env: Option<PathBuf>, profile: Option<String>, data: Option<PathBuf>,
    iterations: usize, delay_ms: u64, bail: bool, junit: Option<PathBuf>, markdown: Option<PathBuf>,
    webhook: Option<String>, webhook_on_fail: bool, smtp: SmtpAlertOpts,
}

#[derive(Debug, PartialEq, Eq)]
struct FlowOpts {
    flow: PathBuf, collection: PathBuf, env: Option<PathBuf>, profile: Option<String>,
    junit: Option<PathBuf>, markdown: Option<PathBuf>, webhook: Option<String>, webhook_on_fail: bool,
    smtp: SmtpAlertOpts,
}

#[derive(Debug, PartialEq, Eq)]
struct ExportOpts { collection: PathBuf, format: ExportFormat, output: Option<PathBuf>, no_mask: bool }

#[derive(Debug, PartialEq, Eq)]
enum Command { Help, Version, Run(RunOpts), Flow(FlowOpts), Validate(PathBuf), Export(ExportOpts), Mock { rules: PathBuf, port: u16 } }

fn usage_text() -> &'static str {
    "ApiForge CLI — Headless API collection & flow runner, validator, exporter & mock server\n\n\
Usage:\n\
  apiforge-cli run <collection.yaml> [--env <env.yaml>] [--profile <name>] [--data <csv|json>]\n\
                   [--iterations N] [--delay-ms N] [--bail] [--junit <path>] [--markdown <path>]\n\
                   [--webhook <url>] [--webhook-on-fail] [--smtp-host <h> --smtp-port <p> --smtp-to <addr>]\n\
  apiforge-cli flow <flow.yaml> --collection <collection.yaml> [--env <env.yaml>] [--profile <name>]\n\
                    [--junit <path>] [--markdown <path>] [--webhook <url>] [--webhook-on-fail] [--smtp-host <h> ...]\n\
  apiforge-cli validate <collection.yaml>\n\
  apiforge-cli export <collection.yaml> --format <markdown|postman|openapi|http> [-o <path>] [--no-mask]\n\
  apiforge-cli mock <rules.yaml> [--port 9099]\n\
  apiforge-cli --help | --version\n"
}

fn next_arg(args: &[String], idx: &mut usize, flag: &str) -> Result<String, String> {
    *idx += 1;
    args.get(*idx).cloned().ok_or_else(|| format!("missing value for {flag}"))
}

fn parse_smtp_flag(args: &[String], i: &mut usize, smtp: &mut SmtpAlertOpts) -> Result<bool, String> {
    match args[*i].as_str() {
        "--smtp-host" => smtp.host = Some(next_arg(args, i, "--smtp-host")?),
        "--smtp-port" => { let v = next_arg(args, i, "--smtp-port")?; smtp.port = Some(v.parse::<u16>().map_err(|_| format!("invalid --smtp-port: {v}"))?); }
        "--smtp-user" => smtp.user = Some(next_arg(args, i, "--smtp-user")?),
        "--smtp-pass" => smtp.pass = Some(next_arg(args, i, "--smtp-pass")?),
        "--smtp-from" => smtp.from = Some(next_arg(args, i, "--smtp-from")?),
        "--smtp-to" => smtp.to = Some(next_arg(args, i, "--smtp-to")?),
        _ => return Ok(false),
    }
    Ok(true)
}

fn parse_export_format(raw: &str) -> Result<ExportFormat, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "markdown" | "md" => Ok(ExportFormat::Markdown),
        "postman" | "postman_v21" => Ok(ExportFormat::PostmanV21),
        "openapi" | "openapi_30" => Ok(ExportFormat::OpenApi30),
        "http" | "http_file" => Ok(ExportFormat::HttpFile),
        other => Err(format!("unsupported export format: {other} (expected markdown|postman|openapi|http)")),
    }
}

fn parse_args(args: &[String]) -> Result<Command, String> {
    let Some(cmd) = args.first().map(String::as_str) else { return Ok(Command::Help); };
    match cmd {
        "-h" | "--help" | "help" => Ok(Command::Help),
        "-V" | "--version" | "version" => Ok(Command::Version),
        "validate" => {
            let file = args.get(1).ok_or_else(|| "validate requires <collection.yaml>".to_string())?;
            if args.len() > 2 { return Err(format!("unexpected argument: {}", args[2])); }
            Ok(Command::Validate(PathBuf::from(file)))
        }
        "run" => {
            let mut o = RunOpts { collection: PathBuf::new(), env: None, profile: None, data: None, iterations: 1, delay_ms: 0, bail: false, junit: None, markdown: None, webhook: None, webhook_on_fail: false, smtp: SmtpAlertOpts::default() };
            let mut i = 1usize;
            while i < args.len() {
                if parse_smtp_flag(args, &mut i, &mut o.smtp)? { i += 1; continue; }
                match args[i].as_str() {
                    "--env" => o.env = Some(PathBuf::from(next_arg(args, &mut i, "--env")?)),
                    "--profile" => o.profile = Some(next_arg(args, &mut i, "--profile")?),
                    "--data" | "-d" => o.data = Some(PathBuf::from(next_arg(args, &mut i, "--data")?)),
                    "--iterations" => { let v = next_arg(args, &mut i, "--iterations")?; o.iterations = v.parse::<usize>().map_err(|_| format!("invalid --iterations: {v}"))?.clamp(1, 1000); }
                    "--delay-ms" => { let v = next_arg(args, &mut i, "--delay-ms")?; o.delay_ms = v.parse::<u64>().map_err(|_| format!("invalid --delay-ms: {v}"))?; }
                    "--bail" => o.bail = true,
                    "--junit" => o.junit = Some(PathBuf::from(next_arg(args, &mut i, "--junit")?)),
                    "--markdown" => o.markdown = Some(PathBuf::from(next_arg(args, &mut i, "--markdown")?)),
                    "--webhook" => o.webhook = Some(next_arg(args, &mut i, "--webhook")?),
                    "--webhook-on-fail" => o.webhook_on_fail = true,
                    f if f.starts_with('-') => return Err(format!("unknown flag for run: {f}")),
                    pos if o.collection.as_os_str().is_empty() => o.collection = PathBuf::from(pos),
                    extra => return Err(format!("unexpected argument: {extra}")),
                }
                i += 1;
            }
            if o.collection.as_os_str().is_empty() { return Err("run requires <collection.yaml>".into()); }
            Ok(Command::Run(o))
        }
        "flow" => {
            let mut o = FlowOpts { flow: PathBuf::new(), collection: PathBuf::new(), env: None, profile: None, junit: None, markdown: None, webhook: None, webhook_on_fail: false, smtp: SmtpAlertOpts::default() };
            let mut i = 1usize;
            while i < args.len() {
                if parse_smtp_flag(args, &mut i, &mut o.smtp)? { i += 1; continue; }
                match args[i].as_str() {
                    "--collection" | "-c" => o.collection = PathBuf::from(next_arg(args, &mut i, "--collection")?),
                    "--env" => o.env = Some(PathBuf::from(next_arg(args, &mut i, "--env")?)),
                    "--profile" => o.profile = Some(next_arg(args, &mut i, "--profile")?),
                    "--junit" => o.junit = Some(PathBuf::from(next_arg(args, &mut i, "--junit")?)),
                    "--markdown" => o.markdown = Some(PathBuf::from(next_arg(args, &mut i, "--markdown")?)),
                    "--webhook" => o.webhook = Some(next_arg(args, &mut i, "--webhook")?),
                    "--webhook-on-fail" => o.webhook_on_fail = true,
                    f if f.starts_with('-') => return Err(format!("unknown flag for flow: {f}")),
                    pos if o.flow.as_os_str().is_empty() => o.flow = PathBuf::from(pos),
                    extra => return Err(format!("unexpected argument: {extra}")),
                }
                i += 1;
            }
            if o.flow.as_os_str().is_empty() || o.collection.as_os_str().is_empty() { return Err("flow requires <flow.yaml> and --collection <collection.yaml>".into()); }
            Ok(Command::Flow(o))
        }
        "export" => {
            let (mut col, mut fmt, mut out, mut no_mask, mut i) = (PathBuf::new(), None, None, false, 1usize);
            while i < args.len() {
                match args[i].as_str() {
                    "--format" | "-f" => fmt = Some(parse_export_format(&next_arg(args, &mut i, "--format")?)?),
                    "-o" | "--output" => out = Some(PathBuf::from(next_arg(args, &mut i, "-o")?)),
                    "--no-mask" => no_mask = true,
                    f if f.starts_with('-') => return Err(format!("unknown flag for export: {f}")),
                    pos if col.as_os_str().is_empty() => col = PathBuf::from(pos),
                    extra => return Err(format!("unexpected argument: {extra}")),
                }
                i += 1;
            }
            if col.as_os_str().is_empty() { return Err("export requires <collection.yaml>".into()); }
            let format = fmt.ok_or_else(|| "export requires --format <markdown|postman|openapi|http>".to_string())?;
            Ok(Command::Export(ExportOpts { collection: col, format, output: out, no_mask }))
        }
        "mock" => {
            let (mut rules, mut port, mut i) = (PathBuf::new(), 9099u16, 1usize);
            while i < args.len() {
                match args[i].as_str() {
                    "--port" | "-p" => { let v = next_arg(args, &mut i, "--port")?; port = v.parse::<u16>().map_err(|_| format!("invalid --port: {v}"))?; }
                    f if f.starts_with('-') => return Err(format!("unknown flag for mock: {f}")),
                    pos if rules.as_os_str().is_empty() => rules = PathBuf::from(pos),
                    extra => return Err(format!("unexpected argument: {extra}")),
                }
                i += 1;
            }
            if rules.as_os_str().is_empty() { return Err("mock requires <rules.yaml>".into()); }
            Ok(Command::Mock { rules, port })
        }
        other => Err(format!("unknown subcommand: {other}")),
    }
}

fn load_collection(path: &Path) -> Result<CollectionFile, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    serde_yaml::from_str(&raw).map_err(|e| format!("invalid collection YAML {}: {e}", path.display()))
}

fn validate_collection(col: &CollectionFile) -> Vec<String> {
    const METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
    let (mut issues, mut seen) = (Vec::new(), HashSet::new());
    if col.name.trim().is_empty() { issues.push("collection name is empty".into()); }
    for (idx, req) in col.requests.iter().enumerate() {
        let lbl = format!("request #{} ({})", idx + 1, req.name);
        if req.id.trim().is_empty() { issues.push(format!("{lbl}: missing id")); }
        else if !seen.insert(req.id.trim().to_string()) { issues.push(format!("{lbl}: duplicate id '{}'", req.id)); }
        if !METHODS.contains(&req.method.trim().to_ascii_uppercase().as_str()) { issues.push(format!("{lbl}: unsupported method '{}'", req.method)); }
        if req.url.trim().is_empty() { issues.push(format!("{lbl}: empty URL")); }
        if req.url.matches("{{").count() != req.url.matches("}}").count() { issues.push(format!("{lbl}: unbalanced template braces in URL")); }
    }
    issues
}

fn load_mock_rules(path: &Path) -> Result<Vec<MockRule>, String> {
    let raw = std::fs::read_to_string(path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
    if let Ok(rules) = serde_yaml::from_str::<Vec<MockRule>>(&raw) { return Ok(rules); }
    if let Ok(val) = serde_yaml::from_str::<serde_json::Value>(&raw) {
        if let Some(arr) = val.get("rules") {
            if let Ok(rules) = serde_json::from_value::<Vec<MockRule>>(arr.clone()) { return Ok(rules); }
        }
    }
    if let Ok(col) = serde_yaml::from_str::<CollectionFile>(&raw) { return Ok(generate_rules_from_collection(&col)); }
    Err(format!("could not parse mock rules from {}", path.display()))
}

fn fail_usage(msg: impl std::fmt::Display) -> ExitCode { eprintln!("Error: {msg}"); ExitCode::from(2) }

async fn run_command(opts: RunOpts) -> ExitCode {
    let col = match load_collection(&opts.collection) { Ok(c) => c, Err(e) => return fail_usage(e) };
    if col.requests.is_empty() { return fail_usage("collection has no requests to run"); }
    let env_vars = match &opts.env { Some(p) => match load_env_profile(p, opts.profile.as_deref()) { Ok(v) => v, Err(e) => return fail_usage(e) }, None => Vec::new() };
    let data_rows: Vec<HashMap<String, String>> = match &opts.data {
        Some(p) => match extra_cmds::load_dataset_rows(p) { Ok(r) if !r.is_empty() => r, Ok(_) => vec![HashMap::new()], Err(e) => return fail_usage(e) },
        None => vec![HashMap::new()],
    };
    let (mut all_steps, mut failed_any, delay, started) = (Vec::new(), false, Duration::from_millis(opts.delay_ms.min(30_000)), Instant::now());
    'outer: for iter in 1..=opts.iterations {
        for (row_idx, row) in data_rows.iter().enumerate() {
            let mut vars = env_vars.clone();
            for (k, v) in row { upsert_env_var(&mut vars, k, v, false); }
            let (mut idx, mut steps_in_row, max_steps) = (0usize, 0usize, col.requests.len().saturating_mul(10).max(1));
            while idx < col.requests.len() && steps_in_row < max_steps {
                steps_in_row += 1;
                let raw = &col.requests[idx];
                let spec = apply_collection_defaults(raw, Some(&col.auth), Some(&col.headers));
                let pre_out = eval_pre_script(&spec.pre_request_script, &mut vars);
                let step_t0 = Instant::now();
                let mut next_req_directive = pre_out.next_request;
                let step = match execute_http_request(&spec, &vars).await {
                    Ok(mut resp) => {
                        for ext in &mut resp.extracted_vars {
                            if let (true, Some(v)) = (ext.matched, &ext.value) { if !ext.target_var.is_empty() { upsert_env_var(&mut vars, &ext.target_var, v, ext.secret); } }
                            if ext.secret && ext.value.is_some() { ext.value = Some("••••••••".into()); }
                        }
                        let sctx = ScriptEvalContext { status: Some(resp.status), body: &resp.body, headers: &resp.headers, duration_ms: resp.duration_ms };
                        resp.assertions.extend(pre_out.assertions);
                        let post_out = eval_post_script_async(&spec.post_response_script, &sctx, &mut vars).await;
                        if post_out.next_request.is_some() { next_req_directive = post_out.next_request; }
                        resp.assertions.extend(post_out.assertions);
                        let passed = if resp.assertions.is_empty() { resp.status < 400 } else { resp.assertions.iter().all(|a| a.passed) };
                        CollectionRunStepResult { step_index: all_steps.len(), request_id: spec.id, request_name: spec.name, method: spec.method, resolved_url: redact_secrets_in_text(&resp.final_url, &vars), status: Some(resp.status), status_text: resp.status_text, duration_ms: resp.duration_ms, size_bytes: resp.size_bytes, passed, error: None, assertions: resp.assertions, extracted_vars: resp.extracted_vars, response_preview: redact_secrets_in_text(&resp.body.chars().take(600).collect::<String>(), &vars) }
                    }
                    Err(e) => CollectionRunStepResult { step_index: all_steps.len(), request_id: spec.id, request_name: spec.name, method: spec.method, resolved_url: redact_secrets_in_text(&interpolate_text(&spec.url, &vars), &vars), status: None, status_text: String::new(), duration_ms: step_t0.elapsed().as_millis() as u64, size_bytes: 0, passed: false, error: Some(redact_secrets_in_text(&e.to_string(), &vars)), assertions: pre_out.assertions, extracted_vars: Vec::new(), response_preview: String::new() },
                };
                let (tag, st) = (if step.passed { "PASS" } else { "FAIL" }, step.status.map(|c| c.to_string()).unwrap_or_else(|| "ERR".into()));
                eprintln!("[iter {iter}/{} row {}/{}] [{}/{}] {tag} {} ({st}, {} ms)", opts.iterations, row_idx + 1, data_rows.len(), idx + 1, col.requests.len(), step.request_name, step.duration_ms);
                if !step.passed { failed_any = true; }
                all_steps.push(step);
                if opts.bail && failed_any { break 'outer; }
                match next_req_directive {
                    Some(None) => break,
                    Some(Some(target)) => match col.requests.iter().position(|r| r.id == target || r.name == target) { Some(next_i) => idx = next_i, None => break },
                    None => idx += 1,
                }
                if !delay.is_zero() && idx < col.requests.len() { tokio::time::sleep(delay).await; }
            }
        }
    }
    let total_ms = started.elapsed().as_millis() as u64;
    let (md, xml) = render_reports(&col.name, &all_steps, total_ms);
    if let Some(p) = &opts.junit { if let Err(e) = write_atomic_path(p, xml.as_bytes()) { return fail_usage(e); } }
    if let Some(p) = &opts.markdown { if let Err(e) = write_atomic_path(p, md.as_bytes()) { return fail_usage(e); } }
    notify_webhook_if_configured(opts.webhook.as_deref(), opts.webhook_on_fail, &opts.smtp, "run", &col.name, &all_steps, total_ms).await;
    let passed = all_steps.iter().filter(|s| s.passed).count();
    println!("{} — {passed}/{} passed ({} failed) in {total_ms} ms", col.name, all_steps.len(), all_steps.len().saturating_sub(passed));
    if failed_any { ExitCode::from(1) } else { ExitCode::SUCCESS }
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = match parse_args(&args) { Ok(c) => c, Err(msg) => { eprintln!("Error: {msg}\n\n{}", usage_text()); return ExitCode::from(2); } };
    match cmd {
        Command::Help => { print!("{}", usage_text()); ExitCode::SUCCESS }
        Command::Version => { println!("apiforge-cli {VERSION}"); ExitCode::SUCCESS }
        Command::Run(opts) => run_command(opts).await,
        Command::Flow(o) => extra_cmds::run_flow_file(FlowRunConfig { flow_path: &o.flow, col_path: &o.collection, env_path: o.env.as_deref(), profile: o.profile.as_deref(), junit: o.junit.as_deref(), markdown: o.markdown.as_deref(), webhook: o.webhook.as_deref(), webhook_on_fail: o.webhook_on_fail, smtp: &o.smtp }).await,
        Command::Validate(path) => match load_collection(&path) {
            Ok(col) => { let issues = validate_collection(&col); println!("Collection '{}' — {} endpoint(s), {} issue(s)", col.name, col.requests.len(), issues.len()); for issue in &issues { eprintln!("  - {issue}"); } if issues.is_empty() { ExitCode::SUCCESS } else { ExitCode::from(1) } }
            Err(e) => fail_usage(e),
        },
        Command::Export(opts) => match load_collection(&opts.collection) {
            Ok(col) => match export_collection(&col, &[], opts.format, !opts.no_mask) {
                Ok(res) => match opts.output {
                    Some(p) => match write_atomic_path(&p, res.content.as_bytes()) { Ok(()) => { println!("Exported {} -> {}", res.suggested_filename, p.display()); ExitCode::SUCCESS } Err(e) => fail_usage(e) },
                    None => { print!("{}", res.content); ExitCode::SUCCESS }
                },
                Err(e) => fail_usage(e),
            },
            Err(e) => fail_usage(e),
        },
        Command::Mock { rules, port } => match load_mock_rules(&rules) {
            Ok(list) => {
                let svc = MockService::default(); svc.update_rules(list);
                match svc.start(port, |id, hits| eprintln!("[mock] matched '{id}' (hits={hits})")).await {
                    Ok(st) => { println!("ApiForge mock server listening on http://127.0.0.1:{} ({} rules) — Ctrl+C to stop", st.port, st.rules.len()); let _ = tokio::signal::ctrl_c().await; svc.stop(); ExitCode::SUCCESS }
                    Err(e) => fail_usage(e),
                }
            }
            Err(e) => fail_usage(e),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use apiforge_core::models::{AuthConfig, BodyConfig, HttpRequestSpec};

    fn sv(items: &[&str]) -> Vec<String> { items.iter().map(|s| (*s).to_string()).collect() }

    #[test]
    fn parses_all_subcommands_including_webhooks_and_rejects_bad_usage() {
        assert_eq!(parse_args(&sv(&["--help"])), Ok(Command::Help));
        assert_eq!(parse_args(&sv(&["--version"])), Ok(Command::Version));
        assert_eq!(
            parse_args(&sv(&["run", "c.yaml", "--env", "e.yaml", "--profile", "staging", "--data", "d.csv", "--iterations", "3", "--delay-ms", "50", "--bail", "--junit", "out.xml", "--markdown", "out.md", "--webhook", "https://hooks.slack.com/x", "--webhook-on-fail", "--smtp-host", "smtp.ex.com", "--smtp-port", "587", "--smtp-user", "u", "--smtp-pass", "p", "--smtp-from", "a@b.c", "--smtp-to", "x@y.z"])),
            Ok(Command::Run(RunOpts { collection: PathBuf::from("c.yaml"), env: Some(PathBuf::from("e.yaml")), profile: Some("staging".into()), data: Some(PathBuf::from("d.csv")), iterations: 3, delay_ms: 50, bail: true, junit: Some(PathBuf::from("out.xml")), markdown: Some(PathBuf::from("out.md")), webhook: Some("https://hooks.slack.com/x".into()), webhook_on_fail: true, smtp: SmtpAlertOpts { host: Some("smtp.ex.com".into()), port: Some(587), user: Some("u".into()), pass: Some("p".into()), from: Some("a@b.c".into()), to: Some("x@y.z".into()) } }))
        );
        assert_eq!(
            parse_args(&sv(&["flow", "f.yaml", "--collection", "c.yaml", "--junit", "f.xml", "--webhook", "https://open.feishu.cn/hook", "--webhook-on-fail"])),
            Ok(Command::Flow(FlowOpts { flow: PathBuf::from("f.yaml"), collection: PathBuf::from("c.yaml"), env: None, profile: None, junit: Some(PathBuf::from("f.xml")), markdown: None, webhook: Some("https://open.feishu.cn/hook".into()), webhook_on_fail: true, smtp: SmtpAlertOpts::default() }))
        );
        assert_eq!(parse_args(&sv(&["validate", "api.yaml"])), Ok(Command::Validate(PathBuf::from("api.yaml"))));
        assert_eq!(parse_args(&sv(&["export", "api.yaml", "--format", "openapi", "-o", "o.yaml", "--no-mask"])), Ok(Command::Export(ExportOpts { collection: PathBuf::from("api.yaml"), format: ExportFormat::OpenApi30, output: Some(PathBuf::from("o.yaml")), no_mask: true })));
        assert_eq!(parse_args(&sv(&["mock", "rules.yaml", "--port", "8081"])), Ok(Command::Mock { rules: PathBuf::from("rules.yaml"), port: 8081 }));
        assert!(parse_args(&sv(&["run"])).is_err() && parse_args(&sv(&["export", "a.yaml"])).is_err() && parse_args(&sv(&["bad"])).is_err());
    }

    #[test]
    fn generates_junit_and_markdown_and_validates_collection() {
        let steps = vec![CollectionRunStepResult { step_index: 0, request_id: "r1".into(), request_name: "Ping".into(), method: "GET".into(), resolved_url: "http://127.0.0.1/ping".into(), status: Some(200), status_text: "OK".into(), duration_ms: 15, size_bytes: 2, passed: true, error: None, assertions: vec![], extracted_vars: vec![], response_preview: "ok".into() }];
        let (md, xml) = render_reports("CI Suite", &steps, 15);
        assert!(md.contains("CI Suite") && md.contains("`PASS`") && xml.contains("<testsuites") && xml.contains("failures=\"0\""));
        let col = CollectionFile { id: "c1".into(), name: "Demo".into(), file_name: String::new(), description: String::new(), auth: AuthConfig::None, headers: vec![], requests: vec![HttpRequestSpec { id: "r1".into(), name: "Bad".into(), method: "BREW".into(), url: "http://{{unclosed".into(), path_params: vec![], params: vec![], headers: vec![], auth: AuthConfig::None, body: BodyConfig::None, assertions: vec![], extractors: vec![], examples: vec![], timeout_ms: 5000, follow_redirects: true, verify_tls: true, use_cookie_jar: true, description: String::new(), pre_request_script: String::new(), post_response_script: String::new(), status_tag: String::new() }] };
        assert_eq!(validate_collection(&col).len(), 2);
    }
}
