use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[test]
fn validates_methods_and_serializes_camel_case_request_defaults() {
    let req: RealHttp3Request =
        serde_json::from_str(r#"{"url":"https://example.com/v1"}"#).expect("deserialize");
    assert_eq!(req.method, "GET");
    assert_eq!(req.timeout_ms, 15_000);
    assert!(req.verify_tls);
    assert!(req.headers.is_empty());
    assert!(req.body.is_none());

    assert_eq!(validate_method("  post ").expect("post"), "POST");
    assert_eq!(validate_method("").expect("default get"), "GET");
    assert!(validate_method("BAD METHOD").is_err());

    let resp = RealHttp3Response {
        ok: true,
        status: 200,
        status_text: "OK".into(),
        duration_ms: 42,
        quic_handshake_ms: Some(12),
        size_bytes: 2,
        headers: vec![],
        body: "{}".into(),
        negotiated_protocol: "h3".into(),
        fallback_used: false,
        alpn: Some("h3".into()),
        error: None,
    };
    let json = serde_json::to_value(&resp).expect("serialize");
    assert_eq!(json["quicHandshakeMs"], 12);
    assert_eq!(json["negotiatedProtocol"], "h3");
    assert_eq!(json["fallbackUsed"], false);
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
#[test]
fn builds_verified_and_insecure_h3_tls_configs_with_h3_alpn() {
    let verified = desktop_h3::build_h3_tls_config(true).expect("verified tls");
    assert_eq!(verified.alpn_protocols, vec![b"h3".to_vec()]);

    let insecure = desktop_h3::build_h3_tls_config(false).expect("insecure tls");
    assert_eq!(insecure.alpn_protocols, vec![b"h3".to_vec()]);
}

#[tokio::test]
async fn rejects_invalid_url_schemes() {
    let err = execute_real_http3_request(RealHttp3Request {
        url: "ftp://example.com/file".into(),
        method: "GET".into(),
        headers: vec![],
        body: None,
        timeout_ms: 2_000,
        verify_tls: true,
    })
    .await
    .expect_err("non-http scheme must fail");
    assert!(err.to_string().contains("http:// or https://"));
}

#[tokio::test]
async fn falls_back_cleanly_on_plain_http_loopback_server() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        if let Ok((mut s, _)) = listener.accept().await {
            let mut buf = [0u8; 2048];
            let _ = s.read(&mut buf).await;
            let body = r#"{"ok":true,"transport":"fallback"}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = s.write_all(resp.as_bytes()).await;
        }
    });

    let out = execute_real_http3_request(RealHttp3Request {
        url: format!("http://{addr}/health"),
        method: "GET".into(),
        headers: vec![KeyValueItem {
            key: "X-Test".into(),
            value: "1".into(),
            enabled: true,
        }],
        body: None,
        timeout_ms: 4_000,
        verify_tls: true,
    })
    .await
    .expect("fallback response");

    assert!(out.ok);
    assert_eq!(out.status, 200);
    assert!(out.fallback_used);
    assert!(out.body.contains("fallback"));
    assert!(out.alpn.as_deref().unwrap_or("").contains("fallback"));
}
