use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::mcp::client::McpClientManager;
use crate::mcp::server::McpServerService;
use crate::mcp::tools::McpContext;
use crate::models::{
    AuthConfig, BodyConfig, CollectionFile, EnvVariable, EnvironmentProfile, EnvironmentsFile,
    HttpRequestSpec, KeyValueItem,
};
use crate::models_mcp::{McpClientConnectRequest, McpServerConfig};
use crate::net::runner::CollectionRunner;
use crate::workspace::yaml_store;

const TEST_SECRET_ENV: &str = "SUPER_SECRET_KEY_XYZ_987654";
const TEST_HARDCODED_TOKEN: &str = "HARDCODED_BEARER_SECRET_111";

fn setup_test_workspace() -> (tempfile::TempDir, McpContext, Arc<AtomicUsize>) {
    let dir = tempfile::tempdir().expect("tempdir");
    let root: PathBuf = dir.path().to_path_buf();
    yaml_store::ensure_workspace_dir(&root).expect("ensure ws");

    let envs = EnvironmentsFile {
        active_id: "dev".into(),
        globals: vec![],
        profiles: vec![EnvironmentProfile {
            id: "dev".into(),
            name: "Dev".into(),
            variables: vec![
                EnvVariable { key: "baseUrl".into(), value: "http://127.0.0.1:9099".into(), secret: false, enabled: true },
                EnvVariable { key: "apiSecret".into(), value: TEST_SECRET_ENV.into(), secret: true, enabled: true },
            ],
        }],
    };
    yaml_store::save_environments(&root, &envs).expect("save env");

    let col = CollectionFile {
        id: "starter-api".into(),
        name: "Starter API".into(),
        file_name: "starter-api.yaml".into(),
        description: "Test collection".into(),
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests: vec![HttpRequestSpec {
            id: "req-secret".into(),
            name: "Secret Endpoint".into(),
            method: "POST".into(),
            url: format!("http://127.0.0.1:9099/api/secure?token={TEST_SECRET_ENV}"),
            path_params: vec![],
            params: vec![],
            headers: vec![KeyValueItem { key: "X-Api-Key".into(), value: TEST_SECRET_ENV.into(), enabled: true }],
            auth: AuthConfig::Bearer { token: TEST_HARDCODED_TOKEN.into() },
            body: BodyConfig::Json { content: format!(r#"{{"secret":"{TEST_SECRET_ENV}"}}"#) },
            assertions: vec![],
            extractors: vec![],
            examples: vec![],
            timeout_ms: 5_000,
            follow_redirects: true,
            verify_tls: true,
            use_cookie_jar: true,
            description: "Endpoint with credentials".into(),
            pre_request_script: String::new(),
            post_response_script: String::new(),
            status_tag: String::new(),
        }],
    };
    yaml_store::save_collection(&root, &col).expect("save col");

    let changed = Arc::new(AtomicUsize::new(0));
    let mock_rules = Arc::new(Mutex::new(Vec::new()));
    let mr_get = Arc::clone(&mock_rules);
    let mr_set = Arc::clone(&mock_rules);
    let root_cb = root.clone();
    let ctx = McpContext {
        workspace_root: Arc::new(move || root_cb.clone()),
        list_history: Arc::new(Vec::new),
        get_mock_rules: Arc::new(move || mr_get.lock().map(|g| g.clone()).unwrap_or_default()),
        update_mock_rules: Arc::new(move |rules| {
            if let Ok(mut g) = mr_set.lock() { *g = rules; }
        }),
        runner: Arc::new(CollectionRunner::default()),
        on_workspace_changed: Arc::new(|| {}),
        blocked_local_ports: Arc::new(Vec::new),
    };
    (dir, ctx, changed)
}

async fn send_raw_http(port: u16, raw: &[u8]) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
    stream.write_all(raw).await.expect("write");
    stream.flush().await.expect("flush");
    let mut buf = Vec::new();
    let _ = stream.read_to_end(&mut buf).await;
    String::from_utf8_lossy(&buf).into_owned()
}

#[tokio::test]
async fn mcp_server_enforces_host_origin_auth_body_limit_and_rate_limit() {
    let (_dir, ctx, _) = setup_test_workspace();
    let server = McpServerService::new();
    let cfg = McpServerConfig {
        port: 0,
        allow_write: false,
        allow_execute: false,
        allowed_hosts: vec![],
        block_private_metadata: true,
        max_requests_per_min: 10,
    };
    let status = server.start(cfg, ctx, |_| {}, || {}).await.expect("start");
    let port = status.port;
    let token = status.auth_token.clone();

    // 1. Evil Origin -> 403 Forbidden (and no wildcard CORS)
    let r_origin = send_raw_http(
        port,
        format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.com\r\nAuthorization: Bearer {token}\r\nContent-Length: 2\r\n\r\n{{}}"
        )
        .as_bytes(),
    )
    .await;
    assert!(r_origin.starts_with("HTTP/1.1 403 Forbidden"), "got: {r_origin}");
    assert!(!r_origin.contains("Access-Control-Allow-Origin"));

    // 2. Evil Host -> 403 Forbidden (DNS rebinding defense)
    let r_host = send_raw_http(
        port,
        format!(
            "POST /mcp HTTP/1.1\r\nHost: evil.com:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: 2\r\n\r\n{{}}"
        )
        .as_bytes(),
    )
    .await;
    assert!(r_host.starts_with("HTTP/1.1 403 Forbidden"), "got: {r_host}");

    // 3. Missing / wrong Bearer token -> 401 Unauthorized
    let r_noauth = send_raw_http(
        port,
        format!("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: 2\r\n\r\n{{}}").as_bytes(),
    )
    .await;
    assert!(r_noauth.starts_with("HTTP/1.1 401 Unauthorized"), "got: {r_noauth}");

    let r_badauth = send_raw_http(
        port,
        format!("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer wrong_tok\r\nContent-Length: 2\r\n\r\n{{}}").as_bytes(),
    )
    .await;
    assert!(r_badauth.starts_with("HTTP/1.1 401 Unauthorized"), "got: {r_badauth}");

    // 4. Body > 1 MiB -> 413 Payload Too Large
    let over_len = 1024 * 1024 + 64;
    let r_big = send_raw_http(
        port,
        format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Length: {over_len}\r\n\r\n"
        )
        .as_bytes(),
    )
    .await;
    assert!(r_big.starts_with("HTTP/1.1 413 Payload Too Large"), "got: {r_big}");

    // 5. Rate limit (max 10/min; 1 already consumed above by the 413 request, send 9 more OK pings, next -> 429)
    let ping_body = r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#;
    let ping_req = format!(
        "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{ping_body}",
        ping_body.len()
    );
    for _ in 0..9 {
        let r = send_raw_http(port, ping_req.as_bytes()).await;
        assert!(r.starts_with("HTTP/1.1 200 OK"), "expected 200, got: {r}");
    }
    let r_limited = send_raw_http(port, ping_req.as_bytes()).await;
    assert!(r_limited.starts_with("HTTP/1.1 429 Too Many Requests"), "got: {r_limited}");

    server.stop();
}

#[tokio::test]
async fn mcp_client_and_server_e2e_redacts_secrets_and_guards_scopes() {
    let (_dir, ctx, changed) = setup_test_workspace();
    let changed_cb = Arc::clone(&changed);
    let server = McpServerService::new();
    let status = server
        .start(
            McpServerConfig {
                port: 0,
                allow_write: false,
                allow_execute: false,
                allowed_hosts: vec![],
                block_private_metadata: true,
                max_requests_per_min: 120,
            },
            ctx,
            |_| {},
            move || {
                changed_cb.fetch_add(1, Ordering::SeqCst);
            },
        )
        .await
        .expect("start mcp server");

    let client = McpClientManager::new();
    let logs = Arc::new(Mutex::new(Vec::new()));
    let logs_cb = Arc::clone(&logs);
    let log_fn = move |entry| {
        if let Ok(mut g) = logs_cb.lock() {
            g.push(entry);
        }
    };

    let sess = client
        .connect(
            McpClientConnectRequest {
                url: status.endpoint_url.clone(),
                headers: vec![KeyValueItem {
                    key: "Authorization".into(),
                    value: format!("Bearer {}", status.auth_token),
                    enabled: true,
                }],
                env_variables: vec![EnvVariable {
                    key: "apiSecret".into(),
                    value: TEST_SECRET_ENV.into(),
                    secret: true,
                    enabled: true,
                }],
                timeout_ms: 10_000,
                verify_tls: true,
            },
            log_fn.clone(),
        )
        .await
        .expect("connect mcp client");

    assert_eq!(sess.server_name, "ApiForge");
    assert_eq!(sess.tools.len(), 11);
    assert!(sess.resources.iter().any(|r| r.uri == "apiforge://environments"));
    assert_eq!(sess.prompts.len(), 3);

    // Read-only tools & resources must NEVER leak secrets
    let cols_res = client.call_tool(&sess.session_id, "list_collections", json!({}), log_fn.clone()).await.expect("list_collections");
    assert!(cols_res.ok);
    assert!(cols_res.raw_json.contains("starter-api"));

    let search_res = client.call_tool(&sess.session_id, "search_endpoints", json!({ "query": "secret" }), log_fn.clone()).await.expect("search");
    assert!(search_res.ok);
    assert!(!search_res.raw_json.contains(TEST_SECRET_ENV));

    let detail_res = client.call_tool(&sess.session_id, "get_endpoint_detail", json!({ "collection_id": "starter-api", "request_id": "req-secret" }), log_fn.clone()).await.expect("detail");
    assert!(detail_res.ok);
    assert!(!detail_res.raw_json.contains(TEST_SECRET_ENV));
    assert!(!detail_res.raw_json.contains(TEST_HARDCODED_TOKEN));

    let env_res = client.call_tool(&sess.session_id, "list_environments", json!({}), log_fn.clone()).await.expect("envs");
    assert!(env_res.ok);
    assert!(!env_res.raw_json.contains(TEST_SECRET_ENV));

    let oapi_res = client.call_tool(&sess.session_id, "export_collection_openapi", json!({ "collection_id": "starter-api" }), log_fn.clone()).await.expect("oapi");
    assert!(oapi_res.ok);
    assert!(!oapi_res.raw_json.contains(TEST_SECRET_ENV));
    assert!(!oapi_res.raw_json.contains(TEST_HARDCODED_TOKEN));

    let env_resource = client.read_resource(&sess.session_id, "apiforge://environments", log_fn.clone()).await.expect("read env resource");
    assert!(env_resource.ok);
    assert!(!env_resource.raw_json.contains(TEST_SECRET_ENV));

    // Read-only mode denies write & execute tools
    let denied_write = client
        .call_tool(
            &sess.session_id,
            "upsert_endpoint",
            json!({ "collection_id": "starter-api", "request": { "id": "req-imds", "name": "IMDS", "method": "GET", "url": "http://169.254.169.254/latest/meta-data/" } }),
            log_fn.clone(),
        )
        .await
        .expect("denied write call");
    assert!(!denied_write.ok);

    let denied_exec = client
        .call_tool(&sess.session_id, "send_saved_request", json!({ "collection_id": "starter-api", "request_id": "req-secret" }), log_fn.clone())
        .await
        .expect("denied exec call");
    assert!(!denied_exec.ok);

    // Enable write & execute -> upsert SSRF endpoint -> verify send_saved_request blocks metadata SSRF!
    let mut updated_cfg = status.config.clone();
    updated_cfg.allow_write = true;
    updated_cfg.allow_execute = true;
    server.update_config(updated_cfg);

    let created = client
        .call_tool(
            &sess.session_id,
            "upsert_endpoint",
            json!({ "collection_id": "starter-api", "request": { "id": "req-imds", "name": "IMDS", "method": "GET", "url": "http://169.254.169.254/latest/meta-data/" } }),
            log_fn.clone(),
        )
        .await
        .expect("upsert");
    assert!(created.ok);
    assert!(changed.load(Ordering::SeqCst) >= 1);

    let ssrf_blocked = client
        .call_tool(&sess.session_id, "send_saved_request", json!({ "collection_id": "starter-api", "request_id": "req-imds" }), log_fn.clone())
        .await
        .expect("ssrf blocked call");
    assert!(!ssrf_blocked.ok);
    assert!(ssrf_blocked.error.unwrap_or_default().contains("blocked"));

    // Verify client logs never leaked bearer token or env secret
    for entry in logs.lock().expect("logs").iter() {
        assert!(!entry.payload.contains(&status.auth_token));
        assert!(!entry.payload.contains(TEST_SECRET_ENV));
    }

    assert!(client.disconnect(&sess.session_id));
    server.stop();
}
