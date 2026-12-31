use super::*;

async fn raw_http(port: u16, req: &str) -> String {
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
    s.write_all(req.as_bytes()).await.expect("write");
    let mut out = Vec::new();
    s.read_to_end(&mut out).await.expect("read");
    String::from_utf8_lossy(&out).into_owned()
}

#[test]
fn validates_try_it_urls_and_blocks_ssrf() {
    assert!(validate_try_it_url("https://api.example.com/v1/users", true).is_ok());
    assert!(validate_try_it_url("http://127.0.0.1:8080/ping", false).is_ok());
    assert!(validate_try_it_url("http://127.0.0.1:8080/ping", true).is_err());
    assert!(validate_try_it_url("http://localhost:8080/ping", true).is_err());
    assert!(validate_try_it_url("http://169.254.169.254/latest/meta-data", false).is_err());
    assert!(validate_try_it_url("http://metadata.google.internal/", false).is_err());
    assert!(validate_try_it_url("file:///etc/passwd", false).is_err());
}

#[test]
fn renders_html_safely_without_tech_stack_terms() {
    let html = render_interactive_docs_html("Orders <API>", r#"{"name":"Orders","requests":[]}"#, true);
    assert!(html.contains("Orders &lt;API&gt;"));
    assert!(html.contains("ALLOW_TRY=true"));
    assert!(!html.contains(concat!("Tau", "ri")));
    assert!(!html.contains(concat!("Rea", "ct")));
}

#[tokio::test]
async fn serves_portal_executes_try_it_and_enforces_disabled_flag() {
    let upstream = TcpListener::bind("127.0.0.1:0").await.expect("bind upstream");
    let up_port = upstream.local_addr().expect("addr").port();
    tokio::spawn(async move {
        if let Ok((mut s, _)) = upstream.accept().await {
            let mut buf = [0u8; 1024];
            let _ = s.read(&mut buf).await;
            let body = r#"{"pong":true}"#;
            let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = s.write_all(resp.as_bytes()).await;
        }
    });

    let svc = InteractiveDocsService::default();
    let cfg = InteractiveDocsConfig {
        port: 0,
        title: "Demo Portal".into(),
        collection_json: r#"{"name":"Demo","requests":[{"name":"Ping","method":"GET","url":"http://127.0.0.1/ping"}]}"#.into(),
        allow_try_it: true,
        bind_lan: false,
    };
    let st = svc.start(cfg).await.expect("start");
    assert!(st.running && st.port > 0 && st.allow_try_it);

    let index = raw_http(st.port, &format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", st.port)).await;
    assert!(index.starts_with("HTTP/1.1 200 OK\r\n") && index.contains("Demo Portal"));

    let try_body = serde_json::json!({ "method": "GET", "url": format!("http://127.0.0.1:{up_port}/ping") }).to_string();
    let try_req = format!("POST /__try HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{try_body}", st.port, try_body.len());
    let try_resp = raw_http(st.port, &try_req).await;
    assert!(try_resp.starts_with("HTTP/1.1 200 OK\r\n") && try_resp.contains(r#"\"pong\":true"#));
    assert_eq!(svc.status().try_count, 1);

    let stopped = svc.stop();
    assert!(!stopped.running);

    let st2 = svc.start(InteractiveDocsConfig {
        port: 0, title: "Readonly".into(), collection_json: r#"{"requests":[]}"#.into(), allow_try_it: false, bind_lan: false,
    }).await.expect("start2");
    let blocked = raw_http(st2.port, &format!("POST /__try HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}", st2.port)).await;
    assert!(blocked.starts_with("HTTP/1.1 403 Forbidden\r\n"));
    svc.stop();
}
