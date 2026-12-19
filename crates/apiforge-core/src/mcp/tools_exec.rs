use std::net::SocketAddr;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::mcp::security::{
    scrub_all_env_secrets, truncate_utf8_bytes, validate_execute_target_url_async,
};
use crate::mcp::tools::{
    find_collection, load_workspace_collections, req_str, tool_denied, tool_err, tool_ok_json,
    McpContext, ToolDispatchResult,
};
use crate::mcp::tools_write::{parse_body_config, parse_kv_opt};
use crate::models::{
    AssertionResult, AuthConfig, BodyConfig, CollectionRunRequest, EnvVariable, HttpRequestSpec,
    KeyValueItem,
};
use crate::models_mcp::McpServerConfig;
use crate::net::http_client::{apply_path_params, execute_http_request_with_client};
use crate::net::http_exec::apply_collection_defaults;
use crate::net::redact::{is_sensitive_header, redact_headers, redact_url_query};
use crate::net::runner::StepValidator;
use crate::workspace::env::{interpolate_request, interpolate_text};
use crate::workspace::yaml_store;

pub const MAX_MCP_HTTP_BODY: usize = 512 * 1024;
const MAX_REDIRECT_HOPS: usize = 5;
const MAX_EXEC_BODY_SNIPPET_BYTES: usize = 52 * 1024;

pub(crate) fn has_disallowed_multipart_file(spec: &HttpRequestSpec) -> bool {
    matches!(&spec.body, BodyConfig::Multipart { fields } if fields.iter().any(|f| f.enabled && !f.field_type.trim().eq_ignore_ascii_case("text")))
}

fn build_pinned_client(
    resolved_url: &str,
    pinned_addrs: &[SocketAddr],
    verify_tls: bool,
) -> Result<reqwest::Client, String> {
    let parsed = url::Url::parse(resolved_url).map_err(|e| e.to_string())?;
    let mut b = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .user_agent(concat!("ApiForge/", env!("CARGO_PKG_VERSION")));
    if !verify_tls {
        b = b.danger_accept_invalid_certs(true);
    }
    if let Some(url::Host::Domain(domain)) = parsed.host() {
        b = b.resolve_to_addrs(domain, pinned_addrs);
    }
    b.build().map_err(|e| e.to_string())
}

fn scrub_assertions(items: Vec<AssertionResult>, all_vars: &[EnvVariable]) -> Vec<AssertionResult> {
    items
        .into_iter()
        .map(|mut a| {
            a.target = scrub_all_env_secrets(&a.target, all_vars);
            a.expected = scrub_all_env_secrets(&a.expected, all_vars);
            a.actual = scrub_all_env_secrets(&a.actual, all_vars);
            a
        })
        .collect()
}

pub async fn handle_send_saved_request(
    args: &Value,
    config: &McpServerConfig,
    ctx: &McpContext,
) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let (active_vars, all_vars) = load_env_profile(&root, args.get("env_id").and_then(Value::as_str));
    if !config.allow_execute {
        return tool_denied("send_saved_request", "execute scope is disabled in MCP server settings".into(), &all_vars);
    }
    let col_id = match req_str(args, "collection_id") {
        Ok(v) => v,
        Err(e) => return tool_err("send_saved_request", e, &all_vars),
    };
    let req_id = match req_str(args, "request_id") {
        Ok(v) => v,
        Err(e) => return tool_err("send_saved_request", e, &all_vars),
    };
    let cols = match load_workspace_collections(&root) {
        Ok(c) => c,
        Err(e) => return tool_err("send_saved_request", e, &all_vars),
    };
    let Some(col) = find_collection(&cols, col_id) else {
        return tool_err("send_saved_request", format!("collection not found: {col_id}"), &all_vars);
    };
    let Some(base_spec) = col.requests.iter().find(|r| r.id == req_id) else {
        return tool_err("send_saved_request", format!("request not found: {req_id}"), &all_vars);
    };
    if has_disallowed_multipart_file(base_spec) {
        return tool_denied("send_saved_request", "multipart file upload is forbidden via MCP".into(), &all_vars);
    }

    // Apply collection-level auth & base headers, then interpolate ONCE before AI overrides.
    let merged = apply_collection_defaults(base_spec, Some(&col.auth), Some(&col.headers));
    let mut spec = interpolate_request(&merged, &active_vars);
    if let Some(ov) = parse_kv_opt(args.get("path_params_override")) {
        merge_kv(&mut spec.path_params, ov);
    }
    if let Some(ov) = parse_kv_opt(args.get("params_override")) {
        merge_kv(&mut spec.params, ov);
    }
    if let Some(body_ov) = args.get("body_override").filter(|v| !v.is_null()) {
        match parse_body_config(body_ov) {
            Ok(body) => spec.body = body,
            Err(reason) => return tool_denied("send_saved_request", reason, &all_vars),
        }
    }
    if has_disallowed_multipart_file(&spec) {
        return tool_denied("send_saved_request", "multipart file upload is forbidden via MCP".into(), &all_vars);
    }
    spec.use_cookie_jar = false;
    spec.timeout_ms = spec.timeout_ms.clamp(1000, 30_000);
    let wants_redirects = spec.follow_redirects;
    spec.follow_redirects = false;

    let mut hop = 0usize;
    let resp = loop {
        let resolved_url = apply_path_params(&spec.url, &spec.path_params);
        let blocked_ports = (ctx.blocked_local_ports)();
        let pinned_addrs = match validate_execute_target_url_async(
            &resolved_url,
            &config.allowed_hosts,
            config.block_private_metadata,
            &blocked_ports,
        )
        .await
        {
            Ok(addrs) => addrs,
            Err(reason) => return tool_denied("send_saved_request", format!("target blocked: {reason}"), &all_vars),
        };
        let pinned_client = match build_pinned_client(&resolved_url, &pinned_addrs, spec.verify_tls) {
            Ok(c) => c,
            Err(e) => return tool_err("send_saved_request", e, &all_vars),
        };
        // Empty env_vars ensures caller overrides & redirect Location headers are NEVER interpolated.
        let r = match execute_http_request_with_client(&pinned_client, &spec, &[], None, MAX_MCP_HTTP_BODY).await {
            Ok(ok) => ok,
            Err(e) => return tool_err("send_saved_request", e.to_string(), &all_vars),
        };
        if !wants_redirects || !matches!(r.status, 301..=303 | 307 | 308) || hop >= MAX_REDIRECT_HOPS {
            break r;
        }
        let Some(loc) = r
            .headers
            .iter()
            .find(|h| h.key.eq_ignore_ascii_case("location"))
            .map(|h| h.value.trim())
            .filter(|v| !v.is_empty())
        else {
            break r;
        };
        let (Ok(cur), Ok(next)) = (url::Url::parse(&r.final_url), url::Url::parse(&r.final_url).and_then(|u| u.join(loc))) else {
            break r;
        };
        apply_redirect_hop(&mut spec, r.status, cur.origin() != next.origin(), next.to_string());
        hop += 1;
    };

    let safe_url = redact_url_query(&scrub_all_env_secrets(&resp.final_url, &all_vars));
    let safe_headers: Vec<KeyValueItem> = redact_headers(resp.headers)
        .into_iter()
        .map(|h| KeyValueItem { key: h.key, value: scrub_all_env_secrets(&h.value, &all_vars), enabled: h.enabled })
        .collect();
    let scrubbed_body = scrub_all_env_secrets(&resp.body, &all_vars);
    let (body_slice, body_cut) = truncate_utf8_bytes(&scrubbed_body, MAX_EXEC_BODY_SNIPPET_BYTES);

    tool_ok_json(
        "send_saved_request",
        json!({
            "status": resp.status, "statusText": resp.status_text, "durationMs": resp.duration_ms,
            "sizeBytes": resp.size_bytes, "contentType": resp.content_type, "finalUrl": safe_url,
            "headers": safe_headers, "body": body_slice, "truncated": resp.truncated || body_cut,
            "assertions": scrub_assertions(resp.assertions, &all_vars)
        }),
        &all_vars,
        format!("executed {req_id} -> HTTP {}", resp.status),
    )
}

fn apply_redirect_hop(spec: &mut HttpRequestSpec, status: u16, cross_origin: bool, next_url: String) {
    if cross_origin {
        spec.auth = AuthConfig::None;
        spec.headers.retain(|h| !is_sensitive_header(&h.key));
    }
    let is_write = matches!(spec.method.to_ascii_uppercase().as_str(), "POST" | "PUT" | "PATCH");
    if matches!(status, 301..=303) || cross_origin {
        if status == 303 || is_write {
            spec.method = "GET".into();
        }
        spec.body = BodyConfig::None;
        spec.headers.retain(|h| {
            !h.key.eq_ignore_ascii_case("content-type") && !h.key.eq_ignore_ascii_case("content-length")
        });
    }
    spec.url = next_url;
    spec.params.clear();
    spec.path_params.clear();
}

pub async fn handle_run_collection_tests(
    args: &Value,
    config: &McpServerConfig,
    ctx: &McpContext,
) -> ToolDispatchResult {
    let root = (ctx.workspace_root)();
    let (active_vars, all_vars) = load_env_profile(&root, args.get("env_id").and_then(Value::as_str));
    if !config.allow_execute {
        return tool_denied("run_collection_tests", "execute scope is disabled in MCP server settings".into(), &all_vars);
    }
    let col_id = match req_str(args, "collection_id") {
        Ok(v) => v,
        Err(e) => return tool_err("run_collection_tests", e, &all_vars),
    };
    let stop_on_failure = args.get("stop_on_failure").and_then(Value::as_bool).unwrap_or(false);
    let cols = match load_workspace_collections(&root) {
        Ok(c) => c,
        Err(e) => return tool_err("run_collection_tests", e, &all_vars),
    };
    let Some(col) = find_collection(&cols, col_id) else {
        return tool_err("run_collection_tests", format!("collection not found: {col_id}"), &all_vars);
    };

    let mut steps = Vec::with_capacity(col.requests.len());
    let blocked_ports = (ctx.blocked_local_ports)();
    for req in &col.requests {
        if has_disallowed_multipart_file(req) {
            return tool_denied("run_collection_tests", format!("step '{}' blocked: multipart file upload is forbidden via MCP", req.name), &all_vars);
        }
        let mut s = apply_collection_defaults(req, Some(&col.auth), Some(&col.headers));
        s.use_cookie_jar = false;
        s.follow_redirects = false;
        s.timeout_ms = s.timeout_ms.clamp(1000, 30_000);
        let interp_url = interpolate_text(&s.url, &active_vars);
        if !interp_url.contains("{{") {
            let resolved_url = apply_path_params(&interp_url, &s.path_params);
            if let Err(reason) = validate_execute_target_url_async(&resolved_url, &config.allowed_hosts, config.block_private_metadata, &blocked_ports).await {
                return tool_denied("run_collection_tests", format!("step '{}' blocked: {reason}", s.name), &all_vars);
            }
        }
        steps.push(s);
    }

    let cfg_step = config.clone();
    let ports_fn = Arc::clone(&ctx.blocked_local_ports);
    let step_validator: StepValidator = Arc::new(move |step: &HttpRequestSpec, vars: &[EnvVariable]| {
        let (step_owned, vars_owned, cfg_inner, local_ports) = (step.clone(), vars.to_vec(), cfg_step.clone(), (ports_fn)());
        Box::pin(async move {
            if has_disallowed_multipart_file(&step_owned) {
                return Err("multipart file upload is forbidden via MCP".to_string());
            }
            let resolved = apply_path_params(&interpolate_text(&step_owned.url, &vars_owned), &step_owned.path_params);
            let addrs = validate_execute_target_url_async(&resolved, &cfg_inner.allowed_hosts, cfg_inner.block_private_metadata, &local_ports).await?;
            Ok(Some(build_pinned_client(&resolved, &addrs, step_owned.verify_tls)?))
        })
    });

    let run_req = CollectionRunRequest {
        collection_id: col.id.clone(), collection_name: col.name.clone(), requests: steps,
        selected_request_ids: Vec::new(), env_variables: active_vars, delay_ms: 0,
        stop_on_failure, persist_extracted_vars: false, collection_auth: None, collection_headers: None,
    };
    let report = match ctx.runner.run_with_options(run_req, MAX_MCP_HTTP_BODY, Some(step_validator), |_| {}).await {
        Ok(r) => r,
        Err(e) => return tool_err("run_collection_tests", e.to_string(), &all_vars),
    };
    let safe_steps: Vec<Value> = report
        .steps
        .iter()
        .map(|s| {
            json!({
                "requestId": s.request_id, "requestName": s.request_name, "method": s.method,
                "resolvedUrl": redact_url_query(&scrub_all_env_secrets(&s.resolved_url, &all_vars)),
                "status": s.status, "durationMs": s.duration_ms, "passed": s.passed,
                "error": s.error.as_deref().map(|e| scrub_all_env_secrets(e, &all_vars)),
                "assertions": scrub_assertions(s.assertions.clone(), &all_vars)
            })
        })
        .collect();
    let summary = format!("ran {}: {}/{} passed", col.id, report.passed_steps, report.executed_steps);
    tool_ok_json(
        "run_collection_tests",
        json!({
            "collectionId": report.collection_id, "collectionName": report.collection_name,
            "cancelled": report.cancelled, "totalSteps": report.total_steps,
            "executedSteps": report.executed_steps, "passedSteps": report.passed_steps,
            "failedSteps": report.failed_steps, "totalAssertions": report.total_assertions,
            "passedAssertions": report.passed_assertions, "totalDurationMs": report.total_duration_ms,
            "steps": safe_steps
        }),
        &all_vars,
        summary,
    )
}

fn load_env_profile(root: &std::path::Path, env_id: Option<&str>) -> (Vec<EnvVariable>, Vec<EnvVariable>) {
    let Ok(envs) = yaml_store::load_environments(root) else { return (Vec::new(), Vec::new()) };
    let all_vars: Vec<EnvVariable> = envs.profiles.iter().flat_map(|p| p.variables.clone()).collect();
    let target_id = env_id.map(str::trim).filter(|s| !s.is_empty());
    let active = target_id
        .and_then(|id| envs.profiles.iter().find(|p| p.id == id || p.name.eq_ignore_ascii_case(id)))
        .or_else(|| envs.profiles.iter().find(|p| p.id == envs.active_id))
        .or_else(|| envs.profiles.first())
        .map(|p| p.variables.clone())
        .unwrap_or_default();
    (active, all_vars)
}

fn merge_kv(base: &mut Vec<KeyValueItem>, overrides: Vec<KeyValueItem>) {
    for item in overrides {
        if let Some(existing) = base.iter_mut().find(|x| x.key == item.key) {
            existing.value = item.value;
            existing.enabled = item.enabled;
        } else {
            base.push(item);
        }
    }
}
