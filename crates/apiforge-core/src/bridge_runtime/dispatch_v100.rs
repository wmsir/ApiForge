use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::net::proxy_map_rules::{preview_bundle, ProxyMapBundle};
use crate::net::tls_inspect::{inspect_tls_certificate, TlsInspectRequest};
use crate::state::AppState;

use super::dispatch::{parse_args, to_val};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveMapRulesArgs {
    bundle: ProxyMapBundle,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestMapRuleArgs {
    url: String,
    #[serde(default)]
    method: String,
    #[serde(default)]
    bundle: Option<ProxyMapBundle>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TlsInspectArgs {
    request: TlsInspectRequest,
}

pub(crate) async fn dispatch_v100_command(
    state: Arc<AppState>,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "proxy_get_map_rules" => Some(to_val(state.map_rules.get())),
        "proxy_save_map_rules" => Some((|| {
            let a: SaveMapRulesArgs = parse_args(args.clone())?;
            to_val(state.map_rules.replace(a.bundle))
        })()),
        "proxy_test_map_rule" => Some((|| {
            let a: TestMapRuleArgs = parse_args(args.clone())?;
            let method = if a.method.trim().is_empty() { "GET" } else { &a.method };
            let res = match a.bundle.as_ref() {
                Some(b) => preview_bundle(b, &a.url, method),
                None => state.map_rules.preview_url(&a.url, method),
            };
            to_val(res)
        })()),
        "inspect_tls_certificate" => Some(async {
            let a: TlsInspectArgs = parse_args(args.clone())?;
            to_val(inspect_tls_certificate(a.request).await?)
        }.await),
        _ => None,
    }
}
