use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::error::ApiForgeError;
use crate::models::{
    BenchmarkConfig, BreakpointDecision, MockRule, ProxyRulesBundle, ProxyStartOptions,
    ReverseProxyRule,
};
use crate::net::proxy_script::ProxyScriptEvalResult;
use crate::net::http_exec::apply_runtime_http_settings;
use crate::net::mock_server::generate_rules_from_collection;
use crate::state::AppState;
use crate::workspace::yaml_store;

use super::dispatch::{parse_args, to_val};
use super::{
    push_control_to_clients, ClientMap, BENCHMARK_PROGRESS_EVENT, MOCK_HIT_EVENT,
    PROXY_BREAKPOINT_EVENT, PROXY_ENTRY_EVENT, PROXY_SCRIPT_EVAL_EVENT,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PortArgs {
    port: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyStartExArgs {
    options: ProxyStartOptions,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyRulesArgs {
    bundle: ProxyRulesBundle,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SystemProxyArgs {
    enabled: bool,
    port: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BreakpointResolveArgs {
    decision: BreakpointDecision,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScriptResolveArgs {
    result: ProxyScriptEvalResult,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReverseRulesArgs {
    rules: Vec<ReverseProxyRule>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MockUpdateRulesArgs {
    rules: Vec<MockRule>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MockGenerateArgs {
    collection_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunBenchmarkArgs {
    config: BenchmarkConfig,
    #[serde(default)]
    channel_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelBenchmarkArgs {
    run_id: String,
}

pub(crate) async fn dispatch_pro_command(
    state: Arc<AppState>,
    clients: ClientMap,
    client_id: &str,
    cmd: &str,
    args: &Value,
) -> Option<Result<Value, ApiForgeError>> {
    match cmd {
        "proxy_start" => Some(
            async {
                let a: PortArgs = parse_args(args.clone())?;
                start_proxy_inner(&state, &clients, ProxyStartOptions { port: a.port, ..Default::default() }).await
            }
            .await,
        ),
        "proxy_start_ex" => Some(
            async {
                let a: ProxyStartExArgs = parse_args(args.clone())?;
                start_proxy_inner(&state, &clients, a.options).await
            }
            .await,
        ),
        "proxy_stop" => {
            state.proxy.stop();
            Some(to_val(state.proxy.status()))
        }
        "proxy_status" => Some(to_val(state.proxy.status())),
        "proxy_list_entries" => Some(to_val(state.proxy.list_entries())),
        "proxy_clear_entries" => {
            state.proxy.clear_entries();
            Some(to_val(state.proxy.status()))
        }
        "proxy_get_rules" => Some(to_val(state.proxy.get_rules())),
        "proxy_save_rules" => Some((|| {
            let a: ProxyRulesArgs = parse_args(args.clone())?;
            state.license.require_pro(&["proxy_save_rules"])?;
            to_val(state.proxy.save_rules(a.bundle))
        })()),
        "proxy_get_ca_info" => Some(state.proxy.ca_info().and_then(to_val)),
        "proxy_regenerate_ca" => Some((|| {
            state.license.require_pro(&["proxy_regenerate_ca"])?;
            state.proxy.regenerate_ca().and_then(to_val)
        })()),
        "proxy_install_ca" => Some((|| {
            state.license.require_pro(&["proxy_install_ca"])?;
            state.proxy.install_ca().and_then(to_val)
        })()),
        "proxy_resolve_script" => Some((|| {
            let a: ScriptResolveArgs = parse_args(args.clone())?;
            to_val(state.proxy.resolve_script(a.result))
        })()),
        "proxy_toggle_system_proxy" => Some((|| {
            let a: SystemProxyArgs = parse_args(args.clone())?;
            state.license.require_pro(&["proxy_toggle_system_proxy"])?;
            state.proxy.toggle_system_proxy(a.enabled, a.port).and_then(to_val)
        })()),
        "proxy_list_breakpoints" => Some(to_val(state.proxy.list_breakpoints())),
        "proxy_resolve_breakpoint" => Some((|| {
            let a: BreakpointResolveArgs = parse_args(args.clone())?;
            to_val(state.proxy.resolve_breakpoint(a.decision))
        })()),
        "proxy_reverse_statuses" => Some(to_val(state.proxy.reverse_statuses())),
        "proxy_sync_reverse_proxies" => Some(
            async {
                let a: ReverseRulesArgs = parse_args(args.clone())?;
                state.license.require_pro(&["proxy_sync_reverse_proxies"])?;
                let c_bp = Arc::clone(&clients);
                state.proxy.set_breakpoint_callback(move |evt| {
                    push_control_to_clients(&c_bp, None, PROXY_BREAKPOINT_EVENT, json!(evt));
                });
                let c_sc = Arc::clone(&clients);
                state.proxy.set_script_callback(move |evt| {
                    push_control_to_clients(&c_sc, None, PROXY_SCRIPT_EVAL_EVENT, json!(evt));
                });
                let c_emit = Arc::clone(&clients);
                let statuses = state
                    .proxy
                    .sync_reverse_proxies(
                        a.rules,
                        Some(Arc::new(move |entry| {
                            push_control_to_clients(&c_emit, None, PROXY_ENTRY_EVENT, json!(entry));
                        })),
                    )
                    .await?;
                to_val(statuses)
            }
            .await,
        ),
        "mock_start" => Some(
            async {
                let a: PortArgs = parse_args(args.clone())?;
                state.license.require_pro(&["mock_start"])?;
                let c_emit = Arc::clone(&clients);
                let status = state
                    .mock
                    .start(a.port, move |rule_id, hit_count| {
                        push_control_to_clients(
                            &c_emit,
                            None,
                            MOCK_HIT_EVENT,
                            json!({ "ruleId": rule_id, "hitCount": hit_count }),
                        );
                    })
                    .await?;
                to_val(status)
            }
            .await,
        ),
        "mock_stop" => {
            state.mock.stop();
            Some(to_val(state.mock.status()))
        }
        "mock_status" => Some(to_val(state.mock.status())),
        "mock_update_rules" => Some((|| {
            let a: MockUpdateRulesArgs = parse_args(args.clone())?;
            to_val(state.mock.update_rules(a.rules))
        })()),
        "mock_generate_from_collection" => Some((|| {
            let a: MockGenerateArgs = parse_args(args.clone())?;
            state.license.require_pro(&["mock_generate_from_collection"])?;
            let root = state.workspace_root();
            yaml_store::ensure_workspace_dir(&root)?;
            let cols = yaml_store::list_collections(&root)?;
            let col = cols
                .into_iter()
                .find(|c| c.id == a.collection_id || c.file_name == a.collection_id)
                .ok_or_else(|| {
                    ApiForgeError::Workspace(format!("collection not found: {}", a.collection_id))
                })?;
            let generated = generate_rules_from_collection(&col);
            to_val(state.mock.merge_rules(generated))
        })()),
        "run_benchmark" => Some(
            async {
                let mut a: RunBenchmarkArgs = parse_args(args.clone())?;
                state.license.require_pro(&["run_benchmark"])?;
                let settings = state.settings.get();
                apply_runtime_http_settings(&mut a.config.request, &settings);
                let c_emit = Arc::clone(&clients);
                let cid = client_id.to_string();
                let ch_id = a.channel_id;
                let report = state
                    .benchmark
                    .run(a.config, move |progress| {
                        push_control_to_clients(
                            &c_emit,
                            Some(&cid),
                            BENCHMARK_PROGRESS_EVENT,
                            json!({ "channelId": ch_id, "progress": progress }),
                        );
                    })
                    .await?;
                to_val(report)
            }
            .await,
        ),
        "cancel_benchmark" => Some((|| {
            let a: CancelBenchmarkArgs = parse_args(args.clone())?;
            to_val(state.benchmark.cancel(&a.run_id))
        })()),
        _ => None,
    }
}

async fn start_proxy_inner(
    state: &Arc<AppState>,
    clients: &ClientMap,
    options: ProxyStartOptions,
) -> Result<Value, ApiForgeError> {
    state.license.require_pro(&["proxy_start"])?;
    state.proxy.set_exclude_hosts(state.settings.get().proxy_exclude_hosts);
    let c_bp = Arc::clone(clients);
    state.proxy.set_breakpoint_callback(move |evt| {
        push_control_to_clients(&c_bp, None, PROXY_BREAKPOINT_EVENT, json!(evt));
    });
    let c_sc = Arc::clone(clients);
    state.proxy.set_script_callback(move |evt| {
        push_control_to_clients(&c_sc, None, PROXY_SCRIPT_EVAL_EVENT, json!(evt));
    });
    let c_emit = Arc::clone(clients);
    let status = state
        .proxy
        .start_with_options(options, move |entry| {
            push_control_to_clients(&c_emit, None, PROXY_ENTRY_EVENT, json!(entry));
        })
        .await?;
    to_val(status)
}
