use super::*;
use crate::models::MultipartField;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn sample_spec(url: String, timeout_ms: u64) -> HttpRequestSpec {
    HttpRequestSpec {
        id: "req-test".into(),
        name: "Test".into(),
        method: "GET".into(),
        url,
        path_params: vec![],
        params: vec![],
        headers: vec![],
        auth: AuthConfig::None,
        body: BodyConfig::None,
        assertions: vec![],
        extractors: vec![],
        examples: vec![],
        timeout_ms,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: true,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    }
}

#[test]
fn shared_clients_are_pooled_singletons_per_redirect_and_tls_policy() {
    let f1 = shared_client(true).expect("follow client 1");
    let f2 = shared_client_with_tls(true, true).expect("follow client 2");
    assert!(std::ptr::eq(f1, f2));

    let n1 = shared_client(false).expect("no-redirect client 1");
    let n2 = shared_client_with_tls(false, true).expect("no-redirect client 2");
    assert!(std::ptr::eq(n1, n2));
    assert!(!std::ptr::eq(f1, n1));

    let if1 = shared_client_with_tls(true, false).expect("insecure follow 1");
    let if2 = shared_client_with_tls(true, false).expect("insecure follow 2");
    assert!(std::ptr::eq(if1, if2));
    assert!(!std::ptr::eq(f1, if1));

    let in1 = shared_client_with_tls(false, false).expect("insecure no-redirect 1");
    assert!(!std::ptr::eq(in1, n1));
    assert!(!std::ptr::eq(in1, if1));

    let p1 = shared_no_proxy_client().expect("no-proxy client 1");
    let p2 = shared_no_proxy_client().expect("no-proxy client 2");
    assert!(std::ptr::eq(p1, p2));
}

#[test]
fn applies_path_params_safely_without_touching_ports_query_or_env_vars() {
    let params = vec![
        KeyValueItem { key: "id".into(), value: "a/b?x=1".into(), enabled: true },
        KeyValueItem { key: "postId".into(), value: "42".into(), enabled: true },
        KeyValueItem { key: "disabled".into(), value: "nope".into(), enabled: false },
    ];
    let url = "https://api.test:8080/users/:id/posts/{postId}/{{envVar}}?q=:id#frag";
    let out = apply_path_params(url, &params);
    assert_eq!(
        out,
        "https://api.test:8080/users/a%2Fb%3Fx%3D1/posts/42/{{envVar}}?q=:id#frag"
    );

    let traversal = apply_path_params(
        "https://api.test/files/:name",
        &[KeyValueItem { key: "name".into(), value: "..".into(), enabled: true }],
    );
    assert_eq!(traversal, "https://api.test/files/%2E%2E");
}

#[tokio::test]
async fn applies_per_request_timeout_on_pooled_client() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let server = tokio::spawn(async move {
        if let Ok((mut sock, _)) = listener.accept().await {
            let mut buf = [0u8; 512];
            let _ = sock.read(&mut buf).await;
            tokio::time::sleep(Duration::from_millis(1600)).await;
            let _ = sock
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .await;
        }
    });

    let started = Instant::now();
    let spec = sample_spec(format!("http://{addr}/slow"), 500);
    let result = execute_http_request(&spec, &[]).await;
    let elapsed = started.elapsed();

    assert!(result.is_err(), "expected per-request timeout error");
    assert!(elapsed < Duration::from_millis(1400));
    server.abort();
}

#[tokio::test]
async fn response_body_streaming_cap_truncates_oversized_payload_safely() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let server = tokio::spawn(async move {
        for payload_size in [16_384usize, 1024usize] {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let _ = sock.read(&mut req_buf).await;
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {payload_size}\r\nConnection: close\r\n\r\n"
                );
                let _ = sock.write_all(head.as_bytes()).await;
                let chunk = vec![b'A'; 2048];
                let mut sent = 0;
                while sent < payload_size {
                    let take = (payload_size - sent).min(chunk.len());
                    if sock.write_all(&chunk[..take]).await.is_err() {
                        break;
                    }
                    sent += take;
                }
            }
        }
    });

    let spec = sample_spec(format!("http://{addr}/stream"), 5000);
    let capped = execute_http_request_with_limit(&spec, &[], 4096)
        .await
        .expect("capped request");
    assert!(capped.truncated);
    assert_eq!(capped.size_bytes, 4096);

    let normal = execute_http_request_with_limit(&spec, &[], 4096)
        .await
        .expect("normal request");
    assert!(!normal.truncated);
    assert_eq!(normal.size_bytes, 1024);

    let _ = server.await;
}

#[tokio::test]
async fn cookie_jar_roundtrip_and_multipart_upload() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let server = tokio::spawn(async move {
        for step in 0..3 {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                let resp = match step {
                    0 => "HTTP/1.1 200 OK\r\nSet-Cookie: sid=jar-ok; Path=/\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string(),
                    1 => {
                        let has_cookie = req.contains("sid=jar-ok");
                        let body = if has_cookie { "with-cookie" } else { "no-cookie" };
                        format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                    }
                    _ => {
                        let ok = req.contains("multipart/form-data; boundary=") && req.contains("name=\"note\"");
                        let body = if ok { "mp-ok" } else { "mp-fail" };
                        format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                    }
                };
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        }
    });

    let jar = CookieJar::default();
    let r1 = execute_http_request_with_cookies(
        &sample_spec(format!("http://{addr}/login"), 5000),
        &[],
        Some(&jar),
        MAX_RESPONSE_BODY_BYTES,
    )
    .await
    .expect("login");
    assert_eq!(r1.cookies.len(), 1);
    assert_eq!(r1.cookies[0].name, "sid");
    assert!(r1.headers.iter().any(|h| h.key.eq_ignore_ascii_case("set-cookie") && h.value == "[REDACTED]"));

    let r2 = execute_http_request_with_cookies(
        &sample_spec(format!("http://{addr}/me"), 5000),
        &[],
        Some(&jar),
        MAX_RESPONSE_BODY_BYTES,
    )
    .await
    .expect("me");
    assert_eq!(r2.body, "with-cookie");

    let mut mp_spec = sample_spec(format!("http://{addr}/upload"), 5000);
    mp_spec.method = "POST".into();
    mp_spec.body = BodyConfig::Multipart {
        fields: vec![MultipartField {
            key: "note".into(),
            value: "hello".into(),
            field_type: "text".into(),
            content_type: String::new(),
            enabled: true,
        }],
    };
    let r3 = execute_http_request_with_cookies(&mp_spec, &[], Some(&jar), MAX_RESPONSE_BODY_BYTES)
        .await
        .expect("upload");
    assert_eq!(r3.body, "mp-ok");

    let _ = server.await;
}
