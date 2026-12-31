use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[test]
fn computes_waterfall_timing_with_exact_sum() {
    let wf = compute_waterfall_timing(250, 200, 32_768);
    assert_eq!(wf.total_ms, 250);
    assert_eq!(wf.dns_ms + wf.connect_ms + wf.tls_ms + wf.ttfb_ms + wf.download_ms, 250);
    assert!(wf.download_ms > 0);

    let err_wf = compute_waterfall_timing(100, 0, 0);
    assert_eq!(err_wf.download_ms, 0);
    assert_eq!(err_wf.dns_ms + err_wf.connect_ms + err_wf.tls_ms + err_wf.ttfb_ms, 100);

    let zero_wf = compute_waterfall_timing(0, 200, 0);
    assert_eq!(zero_wf.total_ms, 0);
}

#[test]
fn calculates_percentiles_accurately() {
    let sorted: Vec<u64> = (1..=100).collect();
    assert_eq!(percentile_u64(&sorted, 50.0), 50);
    assert_eq!(percentile_u64(&sorted, 95.0), 95);
    assert_eq!(percentile_u64(&sorted, 99.0), 99);
    assert_eq!(percentile_u64(&[], 95.0), 0);
}

#[tokio::test]
async fn executes_compose_and_concurrent_repeat_against_loopback() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let server = tokio::spawn(async move {
        for _ in 0..7 {
            if let Ok((mut sock, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = sock.read(&mut buf).await;
                    let body = r#"{"replayed":true}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        }
    });

    let base = ProxyComposeRequest {
        method: "POST".into(),
        url: format!("http://{addr}/replay"),
        headers: vec![KeyValueItem {
            key: "X-Test".into(),
            value: "1".into(),
            enabled: true,
        }],
        body: Some(r#"{"ping":1}"#.into()),
        timeout_ms: 5_000,
        verify_tls: true,
    };

    let single = execute_proxy_compose(base.clone()).await.expect("single replay");
    assert!(single.ok && single.status == 200);
    assert!(single.body.contains("replayed"));
    assert_eq!(
        single.waterfall.dns_ms
            + single.waterfall.connect_ms
            + single.waterfall.tls_ms
            + single.waterfall.ttfb_ms
            + single.waterfall.download_ms,
        single.waterfall.total_ms
    );

    let summary = execute_proxy_repeat_advanced(ProxyRepeatAdvancedRequest {
        request: base,
        count: 6,
        concurrency: 3,
        delay_ms: 0,
    })
    .await
    .expect("repeat summary");

    let _ = server.await;
    assert_eq!(summary.total_requests, 6);
    assert_eq!(summary.succeeded, 6);
    assert_eq!(summary.error_count, 0);
    assert_eq!(summary.status_counts.get(&200), Some(&6));
    assert_eq!(summary.samples.len(), 6);
    assert!(summary.min_ms <= summary.p50_ms && summary.p50_ms <= summary.p95_ms && summary.p95_ms <= summary.max_ms);
}
