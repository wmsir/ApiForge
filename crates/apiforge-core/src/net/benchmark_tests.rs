use std::collections::HashSet;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;
use crate::models::{AuthConfig, BodyConfig, KeyValueItem};
use crate::net::http_client::shared_client;

#[test]
fn computes_exact_percentiles() {
    let data: Vec<f64> = (1..=100).map(|v| v as f64).collect();
    let stats = compute_latency_stats(&data);
    assert_eq!(stats.min, 1.0);
    assert_eq!(stats.max, 100.0);
    assert_eq!(stats.avg, 50.5);
    assert_eq!(stats.p50, 51.0);
    assert_eq!(stats.p95, 95.0);
    assert_eq!(stats.p99, 99.0);
}

#[test]
fn selects_pre_resolved_static_path_when_no_dynamic_vars_exist() {
    let client = shared_client(false).expect("client");
    let env = vec![EnvVariable {
        key: "baseUrl".into(),
        value: "http://127.0.0.1:9999".into(),
        secret: false,
        enabled: true,
    }];
    let static_spec = HttpRequestSpec {
        id: "b-static".into(),
        name: "Static".into(),
        method: "POST".into(),
        url: "{{baseUrl}}/v1/ping".into(),
        path_params: vec![],
        params: vec![],
        headers: vec![KeyValueItem {
            key: "X-Env".into(),
            value: "test".into(),
            enabled: true,
        }],
        auth: AuthConfig::None,
        body: BodyConfig::Json { content: r#"{"ok":true}"#.into() },
        assertions: vec![],
        extractors: vec![],
        examples: vec![],
        timeout_ms: 3000,
        follow_redirects: false,
        verify_tls: true,
        use_cookie_jar: false,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    };
    let prepared = PreparedTarget::from_config(client, static_spec.clone(), env.clone())
        .expect("static prepared");
    match prepared {
        PreparedTarget::Static(req) => {
            assert_eq!(req.url.as_str(), "http://127.0.0.1:9999/v1/ping");
        }
        PreparedTarget::Dynamic { .. } => panic!("expected pre-resolved static target"),
    }

    let mut dyn_spec = static_spec;
    dyn_spec.url = "{{baseUrl}}/v1/ping?id={{$uuid}}".into();
    let prepared_dyn =
        PreparedTarget::from_config(client, dyn_spec, env).expect("dynamic prepared");
    assert!(matches!(prepared_dyn, PreparedTarget::Dynamic { .. }));
}

#[tokio::test]
async fn dynamic_benchmark_generates_unique_tokens_per_request() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let seen = Arc::new(Mutex::new(HashSet::<String>::new()));
    let seen_srv = Arc::clone(&seen);

    let server = tokio::spawn(async move {
        for _ in 0..8 {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let first = String::from_utf8_lossy(&buf[..n])
                    .lines()
                    .next()
                    .unwrap_or("")
                    .to_string();
                if let Some(target) = first.split_whitespace().nth(1) {
                    if let Ok(mut set) = seen_srv.lock() {
                        set.insert(target.to_string());
                    }
                }
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                    .await;
            }
        }
    });

    let mgr = Arc::new(BenchmarkManager::default());
    let report = mgr
        .run(
            BenchmarkConfig {
                request: HttpRequestSpec {
                    id: "b-dyn".into(),
                    name: "Dynamic".into(),
                    method: "GET".into(),
                    url: format!("http://{addr}/item?nonce={{{{$uuid}}}}"),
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
                total_requests: 8,
                env_variables: vec![],
            },
            |_| {},
        )
        .await
        .expect("benchmark run");

    let _ = server.await;
    assert_eq!(report.succeeded, 8);
    assert_eq!(report.status_histogram.get("200"), Some(&8));
    assert_eq!(seen.lock().expect("seen").len(), 8);
}
