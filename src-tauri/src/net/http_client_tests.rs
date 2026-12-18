use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn sample_spec(url: String, timeout_ms: u64) -> HttpRequestSpec {
    HttpRequestSpec {
        id: "req-test".into(),
        name: "Test".into(),
        method: "GET".into(),
        url,
        params: vec![],
        headers: vec![],
        auth: AuthConfig::None,
        body: BodyConfig::None,
        assertions: vec![],
        extractors: vec![],
        timeout_ms,
        follow_redirects: true,
    }
}

#[test]
fn shared_clients_are_pooled_singletons_per_redirect_policy() {
    let f1 = shared_client(true).expect("follow client 1");
    let f2 = shared_client(true).expect("follow client 2");
    assert!(std::ptr::eq(f1, f2));

    let n1 = shared_client(false).expect("no-redirect client 1");
    let n2 = shared_client(false).expect("no-redirect client 2");
    assert!(std::ptr::eq(n1, n2));
    assert!(!std::ptr::eq(f1, n1));

    let p1 = shared_no_proxy_client().expect("no-proxy client 1");
    let p2 = shared_no_proxy_client().expect("no-proxy client 2");
    assert!(std::ptr::eq(p1, p2));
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
    assert!(
        elapsed < Duration::from_millis(1400),
        "per-request timeout took too long: {elapsed:?}"
    );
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
    assert!(capped.truncated, "oversized response must be marked truncated");
    assert_eq!(capped.size_bytes, 4096);
    assert_eq!(capped.body.len(), 4096);

    let normal = execute_http_request_with_limit(&spec, &[], 4096)
        .await
        .expect("normal request");
    assert!(!normal.truncated, "small response must not be truncated");
    assert_eq!(normal.size_bytes, 1024);
    assert_eq!(normal.body.len(), 1024);

    let _ = server.await;
}
