use super::*;
use crate::models::{
    AssertionKind, AssertionRule, AuthConfig, BodyConfig, ExtractorSource, ResponseExtractor,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[tokio::test]
async fn chains_extracted_secret_token_across_steps_and_generates_reports() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let server = tokio::spawn(async move {
        for _ in 0..2 {
            let (mut sock, _) = listener.accept().await.expect("accept");
            let mut buf = [0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
                let req_str = String::from_utf8_lossy(&buf[..n]);
                let has_bearer = req_str.lines().any(|line| {
                    line.split_once(':').is_some_and(|(k, v)| {
                        k.eq_ignore_ascii_case("authorization")
                            && v.trim() == "Bearer super-secret-jwt-777"
                    })
                });
                let resp = if req_str.starts_with("POST /login") {
                    let body = r#"{"data":{"token":"super-secret-jwt-777"}}"#;
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    )
                } else if req_str.starts_with("GET /me") && has_bearer {
                let body = r#"{"user":"alice","role":"admin"}"#;
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                )
            } else {
                "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    .to_string()
            };
            let _ = sock.write_all(resp.as_bytes()).await;
        }
    });

    let base = format!("http://{addr}");
    let login_req = HttpRequestSpec {
        id: "step-login".into(),
        name: "Login".into(),
        method: "POST".into(),
        url: "{{baseUrl}}/login?nonce={{$uuid}}".into(),
        path_params: vec![],
        params: vec![],
        headers: vec![],
        auth: AuthConfig::None,
        body: BodyConfig::Json { content: r#"{"u":"alice"}"#.into() },
        assertions: vec![AssertionRule {
            id: "a1".into(),
            kind: AssertionKind::StatusEquals,
            target: "".into(),
            expected: "200".into(),
            enabled: true,
        }],
        extractors: vec![ResponseExtractor {
            id: "x1".into(),
            enabled: true,
            name: "Auth Token".into(),
            source: ExtractorSource::JsonPath,
            expression: "$.data.token".into(),
            target_var: "auth_token".into(),
            secret: true,
        }],
        examples: vec![],
        timeout_ms: 5_000,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: false,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    };

    let profile_req = HttpRequestSpec {
        id: "step-me".into(),
        name: "Get Profile".into(),
        method: "GET".into(),
        url: "{{baseUrl}}/me".into(),
        path_params: vec![],
        params: vec![],
        headers: vec![],
        auth: AuthConfig::Bearer { token: "{{auth_token}}".into() },
        body: BodyConfig::None,
        assertions: vec![AssertionRule {
            id: "a2".into(),
            kind: AssertionKind::JsonFieldEquals,
            target: "user".into(),
            expected: "alice".into(),
            enabled: true,
        }],
        extractors: vec![],
        examples: vec![],
        timeout_ms: 5_000,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: false,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    };

    let runner = CollectionRunner::default();
    let report = runner
        .run(
            CollectionRunRequest {
                collection_id: "auth-flow".into(),
                collection_name: "Auth Flow".into(),
                requests: vec![login_req, profile_req],
                selected_request_ids: vec![],
                env_variables: vec![EnvVariable {
                    key: "baseUrl".into(),
                    value: base,
                    secret: false,
                    enabled: true,
                }],
                delay_ms: 0,
                stop_on_failure: true,
                persist_extracted_vars: true,
                collection_auth: None,
                collection_headers: None,
            },
            |_| {},
        )
        .await
        .expect("runner ok");

    server.await.expect("server done");
    assert_eq!(report.passed_steps, 2);
    assert_eq!(report.failed_steps, 0);
    assert_eq!(report.passed_assertions, 2);
    assert_eq!(
        report.steps[0].extracted_vars[0].value.as_deref(),
        Some(SECRET_MASK)
    );
    assert!(!report.steps[0].response_preview.contains("super-secret-jwt-777"));
    assert!(!report.markdown_report.contains("super-secret-jwt-777"));
    assert!(report.junit_xml.contains("<testsuite"));
    assert!(report
        .final_vars
        .iter()
        .any(|v| v.key == "auth_token" && v.value == "super-secret-jwt-777" && v.secret));
}
