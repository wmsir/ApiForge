use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use super::*;
use crate::license::key::DEV_PUBKEY_HEX;

const VALID_DEV_PRO_KEY: &str = "AF1-040HZ-ZH77V-7EJG2-X7429-0202Q-GH0RH-GSB5R-NV94Q-A8WFE-JSCMM-H77WQ-A3CDD-D3SG0-65874-B7QFN-8D384-C779M-1DR8P-7XXG6-WKT6B-YJP50-3F0WY-AGABQ-359YA-BTDQ6-0G";

fn make_test_runtime(locale: Option<&str>) -> (tempfile::TempDir, tempfile::TempDir, BridgeRuntime) {
    let cfg = tempfile::tempdir().expect("cfg tmp");
    let data = tempfile::tempdir().expect("data tmp");
    let rt = BridgeRuntime::new(
        Some(cfg.path().to_path_buf()),
        Some(data.path().to_path_buf()),
        locale.map(str::to_string),
    )
    .expect("create bridge runtime");
    (cfg, data, rt)
}

fn parse_resp(raw: &str) -> Value {
    serde_json::from_str(raw).expect("valid bridge json response")
}

fn poll_until(rt: &BridgeRuntime, client_id: &str, pred: impl Fn(&BridgeEvent) -> bool) -> Vec<BridgeEvent> {
    let mut collected = Vec::new();
    for _ in 0..80 {
        let raw = rt.poll_events_for(client_id);
        let batch: Vec<BridgeEvent> = serde_json::from_str(&raw).expect("parse events");
        let matched = batch.iter().any(&pred);
        collected.extend(batch);
        if matched {
            return collected;
        }
        thread::sleep(Duration::from_millis(25));
    }
    collected
}

#[test]
fn bridge_app_runtime_info_and_locale_hint() {
    let (_cfg, _data, rt) = make_test_runtime(Some("zh_CN"));

    let app_info = parse_resp(&rt.invoke_command_sync("main", "get_app_info", "{}"));
    assert_eq!(app_info["ok"], true);
    assert_eq!(app_info["data"]["name"], "ApiForge");
    assert_eq!(app_info["data"]["identifier"], "cn.fwpt.apiforge");

    let rt_info = parse_resp(&rt.invoke_command_sync("main", "get_runtime_info", "{}"));
    assert_eq!(rt_info["ok"], true);
    assert_eq!(rt_info["data"]["channel"], "bridge");
    assert_eq!(rt_info["data"]["os"], std::env::consts::OS);

    let locale = parse_resp(&rt.invoke_command_sync("main", "get_initial_locale", "{}"));
    assert_eq!(locale["ok"], true);
    assert_eq!(locale["data"], "zh-CN");

    let unknown = parse_resp(&rt.invoke_command_sync("main", "non_existent_cmd", "{}"));
    assert_eq!(unknown["ok"], false);
    assert_eq!(unknown["errorCode"], "INVALID_INPUT");
}

#[test]
fn bridge_workspace_collections_cookies_and_async_command_dispatch() {
    let (_cfg, _data, rt) = make_test_runtime(None);

    let snap = parse_resp(&rt.invoke_command_sync("main", "init_workspace", "{}"));
    assert_eq!(snap["ok"], true);
    assert!(snap["data"]["collections"].as_array().is_some_and(|a| !a.is_empty()));

    let save_payload = json!({
        "collection": {
            "id": "col-bridge-1",
            "name": "Bridge Demo",
            "fileName": "",
            "description": "Created via bridge",
            "requests": []
        }
    })
    .to_string();
    let saved = parse_resp(&rt.invoke_command_sync("main", "save_collection", &save_payload));
    assert_eq!(saved["ok"], true);
    assert_eq!(saved["data"]["fileName"], "bridge-demo.yaml");

    let cookie_payload = json!({
        "cookie": {
            "id": "ck-1",
            "name": "sid",
            "value": "abc123",
            "domain": "127.0.0.1",
            "path": "/",
            "secure": false,
            "httpOnly": true,
            "expiresAtMs": null
        }
    })
    .to_string();
    let cookies = parse_resp(&rt.invoke_command_sync("main", "upsert_cookie", &cookie_payload));
    assert_eq!(cookies["ok"], true);
    assert_eq!(cookies["data"].as_array().map(Vec::len), Some(1));

    // Verify async start_command -> cmd-result event delivery for a dedicated client.
    rt.register_client("win-2");
    rt.start_command("win-2", "req-42", "list_cookies", "{}");
    let events = poll_until(&rt, "win-2", |ev| {
        ev.event_type == "cmd-result" && ev.payload["id"] == "req-42"
    });
    let cmd_res = events
        .iter()
        .find(|ev| ev.event_type == "cmd-result" && ev.payload["id"] == "req-42")
        .expect("cmd-result event");
    assert_eq!(cmd_res.payload["ok"], true);
    assert_eq!(cmd_res.payload["data"].as_array().map(Vec::len), Some(1));

    let cleared = parse_resp(&rt.invoke_command_sync("main", "clear_cookies", "{}"));
    assert_eq!(cleared["ok"], true);
    assert_eq!(cleared["data"].as_array().map(Vec::len), Some(0));
    rt.unregister_client("win-2");
}

#[test]
fn bridge_enforces_pro_gate_and_runs_live_mock_http_roundtrip() {
    let (_cfg, _data, rt) = make_test_runtime(None);

    // Without Pro license, proxy_start / mock_start / run_benchmark must fail with PRO_REQUIRED.
    let denied_proxy = parse_resp(&rt.invoke_command_sync("main", "proxy_start", r#"{"port":0}"#));
    assert_eq!(denied_proxy["ok"], false);
    assert_eq!(denied_proxy["errorCode"], "PRO_REQUIRED");

    let denied_mock = parse_resp(&rt.invoke_command_sync("main", "mock_start", r#"{"port":0}"#));
    assert_eq!(denied_mock["ok"], false);
    assert_eq!(denied_mock["errorCode"], "PRO_REQUIRED");

    // Activate Pro license with dev pubkey, then start live local mock server via bridge.
    let lic = rt
        .state
        .license
        .activate_with_pubkey(VALID_DEV_PRO_KEY, DEV_PUBKEY_HEX)
        .expect("activate dev pro license");
    assert!(lic.is_pro());

    let started = parse_resp(&rt.invoke_command_sync("main", "mock_start", r#"{"port":0}"#));
    assert_eq!(started["ok"], true);
    assert_eq!(started["data"]["running"], true);
    let port = started["data"]["port"].as_u64().expect("mock port");
    assert!(port > 0);

    // Execute a real HTTP request against the local mock server via send_http_request.
    let req_payload = json!({
        "request": {
            "id": "req-bridge-http",
            "name": "Local Mock Health",
            "method": "GET",
            "url": format!("http://127.0.0.1:{port}/api/health"),
            "pathParams": [],
            "params": [],
            "headers": [],
            "auth": { "type": "none" },
            "body": { "mode": "none" },
            "assertions": [],
            "extractors": [],
            "timeoutMs": 5000,
            "followRedirects": true,
            "verifyTls": true,
            "useCookieJar": true,
            "description": ""
        },
        "envVariables": []
    })
    .to_string();
    let resp = parse_resp(&rt.invoke_command_sync("main", "send_http_request", &req_payload));
    assert_eq!(resp["ok"], true, "http response failed: {resp}");
    assert_eq!(resp["data"]["status"], 200);
    assert!(resp["data"]["body"].as_str().unwrap_or("").contains("apiforge-mock"));

    let hit_events = poll_until(&rt, "main", |ev| ev.event_type == MOCK_HIT_EVENT);
    assert!(hit_events.iter().any(|ev| ev.event_type == MOCK_HIT_EVENT));

    let hist = parse_resp(&rt.invoke_command_sync("main", "list_history", "{}"));
    assert_eq!(hist["data"].as_array().map(Vec::len), Some(1));

    let stopped = parse_resp(&rt.invoke_command_sync("main", "mock_stop", "{}"));
    assert_eq!(stopped["data"]["running"], false);
}

#[test]
fn bridge_mcp_server_lifecycle_and_audit_event_polling() {
    let (_cfg, _data, rt) = make_test_runtime(None);
    let _ = rt.invoke_command_sync("main", "init_workspace", "{}");

    let start_payload = json!({
        "config": {
            "port": 0,
            "allowWrite": false,
            "allowExecute": false,
            "allowedHosts": [],
            "blockPrivateMetadata": true,
            "maxRequestsPerMin": 120
        }
    })
    .to_string();
    let started = parse_resp(&rt.invoke_command_sync("main", "mcp_server_start", &start_payload));
    assert_eq!(started["ok"], true, "mcp start failed: {started}");
    assert_eq!(started["data"]["running"], true);
    let endpoint = started["data"]["endpointUrl"]
        .as_str()
        .expect("endpointUrl")
        .to_string();
    let token = started["data"]["authToken"]
        .as_str()
        .expect("authToken")
        .to_string();

    let status = parse_resp(&rt.invoke_command_sync("main", "mcp_server_status", "{}"));
    assert_eq!(status["data"]["running"], true);

    // Connect MCP client to our own running MCP server via bridge to trigger audit + client log events.
    let connect_payload = json!({
        "request": {
            "url": endpoint,
            "headers": [
                {
                    "key": "Authorization",
                    "value": format!("Bearer {token}"),
                    "enabled": true
                }
            ],
            "envVariables": [],
            "timeoutMs": 5000,
            "verifyTls": true
        }
    })
    .to_string();
    let connected = parse_resp(&rt.invoke_command_sync("main", "mcp_client_connect", &connect_payload));
    assert_eq!(connected["ok"], true, "mcp client connect failed: {connected}");
    let session_id = connected["data"]["sessionId"].as_str().expect("sessionId").to_string();

    let events = poll_until(&rt, "main", |ev| ev.event_type == MCP_AUDIT_EVENT);
    assert!(
        events.iter().any(|ev| ev.event_type == MCP_AUDIT_EVENT),
        "expected mcp-audit event in polled queue"
    );

    let audit = parse_resp(&rt.invoke_command_sync("main", "mcp_server_list_audit", "{}"));
    assert!(audit["data"].as_array().is_some_and(|a| !a.is_empty()));

    let disc = parse_resp(&rt.invoke_command_sync(
        "main",
        "mcp_client_disconnect",
        &json!({ "sessionId": session_id }).to_string(),
    ));
    assert_eq!(disc["data"], true);

    let stopped = parse_resp(&rt.invoke_command_sync("main", "mcp_server_stop", "{}"));
    assert_eq!(stopped["data"]["running"], false);
    rt.shutdown();
}

#[test]
fn bridge_dispatches_oauth2_and_send_http_with_collection_defaults() {
    let (_cfg, _data, rt) = make_test_runtime(None);

    // Invalid OAuth2 grant type should fail cleanly via bridge dispatch.
    let bad_oauth = parse_resp(&rt.invoke_command_sync(
        "main",
        "fetch_oauth2_token",
        &json!({
            "request": {
                "tokenUrl": "https://auth.example.com/token",
                "grantType": "implicit"
            }
        })
        .to_string(),
    ));
    assert_eq!(bad_oauth["ok"], false);
    assert_eq!(bad_oauth["errorCode"], "INVALID_INPUT");

    // Activate Pro mock server and verify send_http_request accepts optional collectionAuth & collectionHeaders.
    rt.state
        .license
        .activate_with_pubkey(VALID_DEV_PRO_KEY, DEV_PUBKEY_HEX)
        .expect("activate pro");
    let started = parse_resp(&rt.invoke_command_sync("main", "mock_start", r#"{"port":0}"#));
    let port = started["data"]["port"].as_u64().expect("mock port");

    let req_payload = json!({
        "request": {
            "id": "req-col-defaults",
            "name": "Inherited Auth Check",
            "method": "GET",
            "url": format!("http://127.0.0.1:{port}/api/health"),
            "headers": [],
            "auth": { "type": "inherit" }
        },
        "envVariables": [],
        "collectionAuth": { "type": "bearer", "token": "bridge-col-secret" },
        "collectionHeaders": [{ "key": "X-Workspace", "value": "demo", "enabled": true }]
    })
    .to_string();
    let resp = parse_resp(&rt.invoke_command_sync("main", "send_http_request", &req_payload));
    assert_eq!(resp["ok"], true, "send_http_request failed: {resp}");
    assert_eq!(resp["data"]["status"], 200);

    let hist = parse_resp(&rt.invoke_command_sync("main", "list_history", "{}"));
    let first = &hist["data"][0]["request"];
    assert_eq!(first["auth"]["type"], "bearer");
    assert_eq!(first["auth"]["token"], "[REDACTED]");
    assert_eq!(first["headers"][0]["key"], "X-Workspace");

    let _ = rt.invoke_command_sync("main", "mock_stop", "{}");
    rt.shutdown();
}
