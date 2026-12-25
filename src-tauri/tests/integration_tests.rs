use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use apiforge_lib::error::ApiForgeError;
use apiforge_lib::license::key::DEV_PUBKEY_HEX;
use apiforge_lib::license::LicenseManager;
use apiforge_lib::models::{
    AssertionKind, AssertionRule, AuthConfig, BenchmarkConfig, BodyConfig, CollectionFile,
    EnvVariable, HttpRequestSpec, KeyValueItem, MockRule,
};
use apiforge_lib::net::benchmark::BenchmarkManager;
use apiforge_lib::net::http_client::execute_http_request;
use apiforge_lib::net::mock_server::MockService;
use apiforge_lib::net::proxy::ProxyService;
use apiforge_lib::net::redact::REDACTED_VALUE;
use apiforge_lib::workspace::yaml_store;

#[test]
fn yaml_workspace_roundtrip_and_path_traversal_guard() {
    let tmp = tempfile::tempdir().expect("tempdir");
    yaml_store::ensure_workspace_dir(tmp.path()).expect("init workspace");

    let cols = yaml_store::list_collections(tmp.path()).expect("list");
    assert_eq!(cols.len(), 1);
    assert_eq!(cols[0].name, "Starter API");

    let custom = CollectionFile {
        id: "col-custom".into(),
        name: "Orders Service".into(),
        file_name: String::new(),
        description: "Order endpoints".into(),
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests: vec![],
    };
    let saved = yaml_store::save_collection(tmp.path(), &custom).expect("save");
    assert_eq!(saved.file_name, "orders-service.yaml");

    let reloaded = yaml_store::list_collections(tmp.path()).expect("reload");
    assert_eq!(reloaded.len(), 2);

    let envs = yaml_store::load_environments(tmp.path()).expect("load env");
    assert_eq!(envs.profiles.len(), 3);

    // Path traversal must be rejected
    assert!(yaml_store::trash_collection(tmp.path(), "../outside.yaml").is_err());
}

#[tokio::test]
async fn localhost_mock_server_http_client_and_assertions_roundtrip() {
    let mock = MockService::default();
    let hit_counter = Arc::new(AtomicU64::new(0));
    let hc = Arc::clone(&hit_counter);
    let status = mock
        .start(0, move |_rule_id, hits| {
            hc.store(hits, Ordering::SeqCst);
        })
        .await
        .expect("start mock server");
    assert!(status.running);
    let port = status.port;

    let env_vars = vec![
        EnvVariable {
            key: "baseUrl".into(),
            value: format!("http://127.0.0.1:{port}"),
            secret: false,
            enabled: true,
        },
        EnvVariable {
            key: "token".into(),
            value: "secret-tok-77".into(),
            secret: true,
            enabled: true,
        },
    ];

    let req = HttpRequestSpec {
        id: "test-1".into(),
        name: "Health Check".into(),
        method: "GET".into(),
        url: "{{baseUrl}}/api/health".into(),
        path_params: vec![],
        params: vec![KeyValueItem {
            key: "probe".into(),
            value: "1".into(),
            enabled: true,
        }],
        headers: vec![KeyValueItem {
            key: "Accept".into(),
            value: "application/json".into(),
            enabled: true,
        }],
        auth: AuthConfig::Bearer {
            token: "{{token}}".into(),
        },
        body: BodyConfig::None,
        assertions: vec![
            AssertionRule {
                id: "a1".into(),
                kind: AssertionKind::StatusEquals,
                target: String::new(),
                expected: "200".into(),
                enabled: true,
            },
            AssertionRule {
                id: "a2".into(),
                kind: AssertionKind::DurationLt,
                target: String::new(),
                expected: "5000".into(),
                enabled: true,
            },
            AssertionRule {
                id: "a3".into(),
                kind: AssertionKind::HeaderExists,
                target: "x-mock-engine".into(),
                expected: String::new(),
                enabled: true,
            },
            AssertionRule {
                id: "a4".into(),
                kind: AssertionKind::JsonFieldEquals,
                target: "status".into(),
                expected: "ok".into(),
                enabled: true,
            },
            AssertionRule {
                id: "a5".into(),
                kind: AssertionKind::BodyContains,
                target: String::new(),
                expected: "apiforge-mock".into(),
                enabled: true,
            },
        ],
        extractors: vec![],
        examples: vec![],
        timeout_ms: 5000,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: true,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    };

    let resp = execute_http_request(&req, &env_vars)
        .await
        .expect("execute http");
    assert_eq!(resp.status, 200);
    assert!(resp.assertions.iter().all(|a| a.passed));
    assert_eq!(hit_counter.load(Ordering::SeqCst), 1);

    mock.stop();
}

#[tokio::test]
async fn localhost_proxy_forwards_and_redacts_sensitive_headers() {
    let mock = MockService::default();
    mock.update_rules(vec![MockRule {
        id: "r1".into(),
        name: "Secret Echo".into(),
        method: "GET".into(),
        path: "/secret".into(),
        match_prefix: false,
        status: 200,
        delay_ms: 0,
        headers: vec![
            KeyValueItem {
                key: "Content-Type".into(),
                value: "application/json".into(),
                enabled: true,
            },
            KeyValueItem {
                key: "Set-Cookie".into(),
                value: "session=super-secret-cookie".into(),
                enabled: true,
            },
        ],
        body: r#"{"proxied":true}"#.into(),
        enabled: true,
        hit_count: 0,
    }]);
    let mock_status = mock.start(0, |_, _| {}).await.expect("start mock");

    let proxy = ProxyService::default();
    let proxy_status = proxy.start(0, |_| {}).await.expect("start proxy");

    let client = reqwest::Client::builder()
        .proxy(
            reqwest::Proxy::http(format!("http://127.0.0.1:{}", proxy_status.port))
                .expect("proxy url"),
        )
        .build()
        .expect("client");

    let res = client
        .get(format!("http://127.0.0.1:{}/secret", mock_status.port))
        .header("Authorization", "Bearer my-live-secret")
        .header("X-Api-Key", "api-key-999")
        .send()
        .await
        .expect("send via proxy");

    assert_eq!(res.status().as_u16(), 200);
    let text = res.text().await.expect("body");
    assert!(text.contains("proxied"));

    let entries = proxy.list_entries();
    assert_eq!(entries.len(), 1);
    let captured = &entries[0];
    assert_eq!(captured.status, 200);
    let auth_hdr = captured
        .request_headers
        .iter()
        .find(|h| h.key.eq_ignore_ascii_case("authorization"))
        .expect("auth header recorded");
    assert_eq!(auth_hdr.value, REDACTED_VALUE);

    let api_hdr = captured
        .request_headers
        .iter()
        .find(|h| h.key.eq_ignore_ascii_case("x-api-key"))
        .expect("api key header recorded");
    assert_eq!(api_hdr.value, REDACTED_VALUE);

    let cookie_hdr = captured
        .response_headers
        .iter()
        .find(|h| h.key.eq_ignore_ascii_case("set-cookie"))
        .expect("set-cookie recorded");
    assert_eq!(cookie_hdr.value, REDACTED_VALUE);

    proxy.stop();
    mock.stop();
}

#[tokio::test]
async fn localhost_benchmark_computes_histogram_and_percentiles() {
    let mock = MockService::default();
    let mock_status = mock.start(0, |_, _| {}).await.expect("start mock");
    let bench = Arc::new(BenchmarkManager::default());

    let cfg = BenchmarkConfig {
        request: HttpRequestSpec {
            id: "bench-1".into(),
            name: "Bench Health".into(),
            method: "GET".into(),
            url: format!("http://127.0.0.1:{}/api/health", mock_status.port),
            path_params: vec![],
            params: vec![],
            headers: vec![],
            auth: AuthConfig::None,
            body: BodyConfig::None,
            assertions: vec![],
            extractors: vec![],
            examples: vec![],
            timeout_ms: 5000,
            follow_redirects: false,
            verify_tls: true,
            use_cookie_jar: false,
            description: String::new(),
            pre_request_script: String::new(),
            post_response_script: String::new(),
            status_tag: String::new(),
        },
        concurrency: 4,
        total_requests: 20,
        env_variables: vec![],
    };

    let progress_seen = Arc::new(AtomicU64::new(0));
    let ps = Arc::clone(&progress_seen);
    let report = bench
        .run(cfg, move |_| {
            ps.fetch_add(1, Ordering::Relaxed);
        })
        .await
        .expect("run benchmark");

    assert!(!report.cancelled);
    assert_eq!(report.completed, 20);
    assert_eq!(report.succeeded, 20);
    assert_eq!(report.failed, 0);
    assert_eq!(report.status_histogram.get("200"), Some(&20));
    assert!(report.qps > 0.0);
    assert!(report.min_ms <= report.p50_ms);
    assert!(report.p50_ms <= report.p95_ms);
    assert!(report.p95_ms <= report.p99_ms);
    assert!(report.p99_ms <= report.max_ms);
    assert!(progress_seen.load(Ordering::Relaxed) >= 1);

    mock.stop();
}

#[test]
fn license_manager_gates_pro_features_end_to_end() {
    let tmp = tempfile::tempdir().expect("tmp");
    let mgr = LicenseManager::load(Some(tmp.path().to_path_buf()));
    assert!(matches!(
        mgr.require_pro(&["proxy_start"]),
        Err(ApiForgeError::ProRequired(_))
    ));
    let valid_dev_code = "AF1-040HZ-ZH77V-7EJG2-X7429-0202Q-GH0RH-GSB5R-NV94Q-A8WFE-JSCMM-H77WQ-A3CDD-D3SG0-65874-B7QFN-8D384-C779M-1DR8P-7XXG6-WKT6B-YJP50-3F0WY-AGABQ-359YA-BTDQ6-0G";
    let status = mgr
        .activate_with_pubkey(valid_dev_code, DEV_PUBKEY_HEX)
        .expect("activate");
    assert!(status.is_pro());
    assert!(mgr.require_pro(&["proxy_start", "mock_start", "run_benchmark"]).is_ok());
}
