use std::collections::HashSet;

use crate::error::ApiForgeError;
use crate::models::{
    AuthConfig, CollectionRunProgress, CollectionRunReport, CollectionRunRequest, EnvVariable,
    HistoryEntry, HttpRequestSpec, HttpResponseData, KeyValueItem,
};
use crate::net::http_client::{
    execute_http_request_with_client, execute_http_request_with_cookies, MAX_RESPONSE_BODY_BYTES,
};
use crate::net::redact::{now_ms, redact_request_for_history, redact_url_query};
use crate::net::tls_certs::{build_mtls_client, match_client_cert};
use crate::workspace::env::interpolate_template;
use crate::settings::AppSettings;
use crate::state::AppState;
use crate::workspace::env::redact_secrets_in_text;
use crate::workspace::yaml_store;

pub fn apply_runtime_http_settings(spec: &mut HttpRequestSpec, settings: &AppSettings) {
    if spec.timeout_ms == 0 {
        spec.timeout_ms = settings.default_timeout_ms;
    }
}

pub fn apply_collection_defaults(
    spec: &HttpRequestSpec,
    col_auth: Option<&AuthConfig>,
    col_headers: Option<&[KeyValueItem]>,
) -> HttpRequestSpec {
    let mut out = spec.clone();
    if matches!(out.auth, AuthConfig::Inherit) {
        out.auth = match col_auth {
            Some(AuthConfig::Inherit) | Some(AuthConfig::None) | None => AuthConfig::None,
            Some(other) => other.clone(),
        };
    }
    if let Some(base_headers) = col_headers {
        let existing: HashSet<String> = out
            .headers
            .iter()
            .filter(|h| h.enabled && !h.key.trim().is_empty())
            .map(|h| h.key.trim().to_ascii_lowercase())
            .collect();
        let mut merged: Vec<KeyValueItem> = base_headers
            .iter()
            .filter(|h| {
                h.enabled
                    && !h.key.trim().is_empty()
                    && !existing.contains(&h.key.trim().to_ascii_lowercase())
            })
            .cloned()
            .collect();
        if !merged.is_empty() {
            merged.extend(out.headers);
            out.headers = merged;
        }
    }
    out
}

pub async fn execute_and_record_history(
    state: &AppState,
    request: HttpRequestSpec,
    env_variables: Vec<EnvVariable>,
) -> Result<HttpResponseData, ApiForgeError> {
    let settings = state.settings.get();
    let mut effective_request = request.clone();
    apply_runtime_http_settings(&mut effective_request, &settings);

    let matched_cert = url::Url::parse(interpolate_template(effective_request.url.trim(), &env_variables).trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| (h.to_string(), u.port_or_known_default())))
        .and_then(|(h, p)| match_client_cert(&settings.client_certs, &h, p).cloned());

    let response = if let Some(cert) = matched_cert {
        let client = build_mtls_client(&cert, effective_request.follow_redirects, effective_request.verify_tls)?;
        execute_http_request_with_client(
            &client,
            &effective_request,
            &env_variables,
            Some(&state.cookie_jar),
            MAX_RESPONSE_BODY_BYTES,
        )
        .await?
    } else {
        execute_http_request_with_cookies(
            &effective_request,
            &env_variables,
            Some(&state.cookie_jar),
            MAX_RESPONSE_BODY_BYTES,
        )
        .await?
    };
    let safe_url = redact_url_query(&redact_secrets_in_text(&response.final_url, &env_variables));
    let safe_request = redact_request_for_history(&effective_request, &env_variables);

    state.push_history(HistoryEntry {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp_ms: now_ms(),
        method: effective_request.method,
        url: safe_url,
        status: response.status,
        duration_ms: response.duration_ms,
        size_bytes: response.size_bytes,
        request: safe_request,
    });
    Ok(response)
}

struct HttpCancelGuard<'a> {
    state: &'a AppState,
    request_id: String,
}

impl Drop for HttpCancelGuard<'_> {
    fn drop(&mut self) {
        self.state.unregister_http_cancel(&self.request_id);
    }
}

pub async fn execute_and_record_history_cancellable(
    state: &AppState,
    request: HttpRequestSpec,
    env_variables: Vec<EnvVariable>,
    request_id: Option<String>,
) -> Result<HttpResponseData, ApiForgeError> {
    let Some(req_id) = request_id.filter(|s| !s.trim().is_empty()) else {
        return execute_and_record_history(state, request, env_variables).await;
    };
    let rx = state.register_http_cancel(req_id.clone());
    let _guard = HttpCancelGuard {
        state,
        request_id: req_id,
    };
    tokio::select! {
        res = execute_and_record_history(state, request, env_variables) => res,
        _ = rx => Err(ApiForgeError::Http("Request cancelled".into())),
    }
}

pub async fn run_collection_with_progress<F>(
    state: &AppState,
    mut request: CollectionRunRequest,
    on_progress: F,
) -> Result<CollectionRunReport, ApiForgeError>
where
    F: Fn(CollectionRunProgress) + Send + Sync + 'static,
{
    let root = state.workspace_root();
    if request.requests.is_empty() {
        yaml_store::ensure_workspace_dir(&root)?;
        let cols = yaml_store::list_collections(&root)?;
        let col = cols
            .into_iter()
            .find(|c| c.id == request.collection_id || c.file_name == request.collection_id)
            .ok_or_else(|| {
                ApiForgeError::Workspace(format!("collection not found: {}", request.collection_id))
            })?;
        if request.collection_name.trim().is_empty() {
            request.collection_name = col.name;
        }
        if request.collection_auth.is_none() {
            request.collection_auth = Some(col.auth);
        }
        if request.collection_headers.is_none() {
            request.collection_headers = Some(col.headers);
        }
        request.requests = col.requests;
    } else if (request.collection_auth.is_none() || request.collection_headers.is_none())
        && !request.collection_id.trim().is_empty()
    {
        if let Ok(cols) = yaml_store::list_collections(&root) {
            if let Some(col) = cols
                .into_iter()
                .find(|c| c.id == request.collection_id || c.file_name == request.collection_id)
            {
                if request.collection_auth.is_none() {
                    request.collection_auth = Some(col.auth);
                }
                if request.collection_headers.is_none() {
                    request.collection_headers = Some(col.headers);
                }
            }
        }
    }

    let col_auth = request.collection_auth.take();
    let col_headers = request.collection_headers.take();
    let settings = state.settings.get();
    for spec in &mut request.requests {
        *spec = apply_collection_defaults(spec, col_auth.as_ref(), col_headers.as_deref());
        apply_runtime_http_settings(spec, &settings);
    }

    if request.env_variables.is_empty() {
        if let Ok(envs) = yaml_store::load_environments(&root) {
            let mut merged = envs.globals.clone();
            if let Some(profile) = envs
                .profiles
                .iter()
                .find(|p| p.id == envs.active_id)
                .or_else(|| envs.profiles.first())
            {
                for v in &profile.variables {
                    if let Some(existing) = merged.iter_mut().find(|g| g.key == v.key) {
                        *existing = v.clone();
                    } else {
                        merged.push(v.clone());
                    }
                }
            }
            request.env_variables = merged;
        }
    }

    let persist = request.persist_extracted_vars;
    let report = state.runner.run(request, on_progress).await?;

    if persist {
        if let Ok(mut envs) = yaml_store::load_environments(&root) {
            if let Some(profile) = envs
                .profiles
                .iter_mut()
                .find(|p| p.id == envs.active_id)
            {
                profile.variables = report.final_vars.clone();
                let _ = yaml_store::save_environments(&root, &envs);
            }
        }
    }

    Ok(report)
}
