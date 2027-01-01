use super::*;

async fn raw_get(port: u16, path: &str) -> String {
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
    let req = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    s.write_all(req.as_bytes()).await.expect("write");
    let mut out = Vec::new();
    s.read_to_end(&mut out).await.expect("read");
    String::from_utf8_lossy(&out).into_owned()
}

#[tokio::test]
async fn captures_oauth2_code_and_ignores_favicon() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
    let port = listener.local_addr().expect("addr").port();

    let server_task = tokio::spawn(async move {
        listen_on_bound_listener(listener, "st-xyz-789", Duration::from_secs(5)).await
    });

    let fav = raw_get(port, "/favicon.ico").await;
    assert!(fav.starts_with("HTTP/1.1 404 Not Found\r\n"));

    let cb = raw_get(port, "/callback?code=auth_code_2026&state=st-xyz-789").await;
    assert!(cb.starts_with("HTTP/1.1 200 OK\r\n"));
    assert!(cb.contains("Authorization Complete"));

    let result = server_task.await.expect("join").expect("callback result");
    assert!(result.ok);
    assert_eq!(result.redirect_uri, format!("http://127.0.0.1:{port}/callback"));
    assert_eq!(result.code.as_deref(), Some("auth_code_2026"));
    assert_eq!(result.state.as_deref(), Some("st-xyz-789"));
    assert!(result.error.is_none());
}

#[tokio::test]
async fn detects_state_mismatch_provider_error_and_timeout() {
    let l1 = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind1");
    let p1 = l1.local_addr().expect("addr1").port();
    let t1 = tokio::spawn(async move { listen_on_bound_listener(l1, "expected-1", Duration::from_secs(5)).await });
    let resp1 = raw_get(p1, "/callback?code=abc&state=wrong-2").await;
    assert!(resp1.starts_with("HTTP/1.1 400 Bad Request\r\n"));
    let r1 = t1.await.expect("join1").expect("res1");
    assert!(!r1.ok);
    assert_eq!(r1.error.as_deref(), Some("state_mismatch"));
    assert!(r1.code.is_none());

    let l2 = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind2");
    let p2 = l2.local_addr().expect("addr2").port();
    let t2 = tokio::spawn(async move { listen_on_bound_listener(l2, "", Duration::from_secs(5)).await });
    let resp2 = raw_get(p2, "/callback?error=access_denied&error_description=User+cancelled").await;
    assert!(resp2.starts_with("HTTP/1.1 400 Bad Request\r\n"));
    let r2 = t2.await.expect("join2").expect("res2");
    assert!(!r2.ok);
    assert_eq!(r2.error.as_deref(), Some("access_denied"));
    assert_eq!(r2.error_description.as_deref(), Some("User cancelled"));

    let l3 = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind3");
    let r3 = listen_on_bound_listener(l3, "any", Duration::from_millis(60)).await.expect("timeout res");
    assert!(!r3.ok);
    assert_eq!(r3.error.as_deref(), Some("timeout"));
}

#[tokio::test]
async fn rejects_privileged_ports_and_supports_camel_case_json() {
    let parsed: OAuth2CallbackStartRequest = serde_json::from_str(r#"{"port":18923,"expectedState":"s1"}"#).expect("serde");
    assert_eq!((parsed.port, parsed.expected_state.as_str(), parsed.timeout_secs), (18923, "s1", 120));

    let err = listen_oauth2_callback_once(OAuth2CallbackStartRequest {
        port: 80,
        expected_state: "abc".into(),
        timeout_secs: 10,
    })
    .await;
    assert!(err.is_err());
}
