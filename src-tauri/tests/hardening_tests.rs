use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use apiforge_lib::models::{KeyValueItem, MockRule};
use apiforge_lib::net::mock_server::MockService;
use apiforge_lib::net::proxy::ProxyService;

#[tokio::test]
async fn proxy_connect_tunnel_relays_tcp_echo_and_records_entry() {
    let echo_listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("bind echo server");
    let echo_port = echo_listener.local_addr().expect("echo addr").port();

    let echo_task = tokio::spawn(async move {
        if let Ok((mut sock, _)) = echo_listener.accept().await {
            let mut buf = [0u8; 1024];
            loop {
                match sock.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if sock.write_all(&buf[..n]).await.is_err() {
                            break;
                        }
                    }
                }
            }
        }
    });

    let proxy = ProxyService::default();
    let status = proxy.start(0, |_| {}).await.expect("start proxy");

    let mut client = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .expect("connect proxy");
    let req = format!(
        "CONNECT 127.0.0.1:{echo_port} HTTP/1.1\r\nHost: 127.0.0.1:{echo_port}\r\n\r\n"
    );
    client.write_all(req.as_bytes()).await.expect("write connect");

    let mut resp_buf = [0u8; 256];
    let n = client.read(&mut resp_buf).await.expect("read connect resp");
    let resp_head = String::from_utf8_lossy(&resp_buf[..n]);
    assert!(
        resp_head.starts_with("HTTP/1.1 200 Connection Established"),
        "unexpected CONNECT response: {resp_head}"
    );

    let payload = b"apiforge-https-tunnel-echo-payload";
    client.write_all(payload).await.expect("write tunnel payload");
    let mut echoed = vec![0u8; payload.len()];
    client.read_exact(&mut echoed).await.expect("read echoed payload");
    assert_eq!(&echoed, payload);

    drop(client);
    let _ = echo_task.await;

    // Give the proxy task a brief moment to record the completed tunnel entry.
    for _ in 0..20 {
        if !proxy.list_entries().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let entries = proxy.list_entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].method, "CONNECT");
    assert_eq!(entries[0].status, 200);
    assert_eq!(entries[0].url, format!("127.0.0.1:{echo_port}"));
    assert!(entries[0].size_bytes >= payload.len() * 2);

    proxy.stop();
}

#[tokio::test]
async fn proxy_exclude_hosts_forwards_without_recording_entries() {
    let mock = MockService::default();
    let mock_status = mock.start(0, |_, _| {}).await.expect("start mock");

    let proxy = ProxyService::default();
    proxy.set_exclude_hosts(vec!["127.0.0.1".into(), "*.local".into()]);
    let proxy_status = proxy.start(0, |_| {}).await.expect("start proxy");

    let client = reqwest::Client::builder()
        .proxy(
            reqwest::Proxy::http(format!("http://127.0.0.1:{}", proxy_status.port))
                .expect("proxy url"),
        )
        .build()
        .expect("client");

    let res = client
        .get(format!("http://127.0.0.1:{}/api/health", mock_status.port))
        .send()
        .await
        .expect("forwarded request");
    assert_eq!(res.status().as_u16(), 200);
    let body = res.text().await.expect("body");
    assert!(body.contains("apiforge-mock"));

    // Also verify CONNECT to excluded host tunnels cleanly without recording.
    let mut tunnel_sock = TcpStream::connect(("127.0.0.1", proxy_status.port))
        .await
        .expect("connect proxy for excluded CONNECT");
    let connect_req = format!(
        "CONNECT 127.0.0.1:{} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        mock_status.port, mock_status.port
    );
    tunnel_sock
        .write_all(connect_req.as_bytes())
        .await
        .expect("write excluded CONNECT");
    let mut head_buf = [0u8; 128];
    let n = tunnel_sock.read(&mut head_buf).await.expect("read CONNECT 200");
    assert!(String::from_utf8_lossy(&head_buf[..n]).starts_with("HTTP/1.1 200 Connection Established"));
    drop(tunnel_sock);

    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        proxy.list_entries().is_empty(),
        "excluded host should not be recorded in captured traffic"
    );

    proxy.stop();
    mock.stop();
}

#[tokio::test]
async fn proxy_rejects_oversized_content_length_with_413() {
    let proxy = ProxyService::default();
    let status = proxy.start(0, |_| {}).await.expect("start proxy");

    let mut sock = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .expect("connect proxy");
    let raw = "POST http://127.0.0.1:1/upload HTTP/1.1\r\nHost: 127.0.0.1:1\r\nContent-Length: 9999999\r\n\r\n";
    sock.write_all(raw.as_bytes()).await.expect("write oversized");

    let mut resp = Vec::new();
    sock.read_to_end(&mut resp).await.expect("read 413");
    let text = String::from_utf8_lossy(&resp);
    assert!(
        text.starts_with("HTTP/1.1 413 Payload Too Large"),
        "expected 413 response, got: {text}"
    );
    assert!(proxy.list_entries().is_empty());

    proxy.stop();
}

#[tokio::test]
async fn proxy_decodes_chunked_request_body_cleanly() {
    let echo_http = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("bind upstream");
    let up_port = echo_http.local_addr().expect("addr").port();

    let server_task = tokio::spawn(async move {
        if let Ok((mut sock, _)) = echo_http.accept().await {
            let mut buf = vec![0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = req_text.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
        }
    });

    let proxy = ProxyService::default();
    let status = proxy.start(0, |_| {}).await.expect("start proxy");

    let mut sock = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .expect("connect proxy");
    let raw = format!(
        "POST http://127.0.0.1:{up_port}/chunked HTTP/1.1\r\nHost: 127.0.0.1:{up_port}\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n-world\r\n0\r\n\r\n"
    );
    sock.write_all(raw.as_bytes()).await.expect("write chunked");

    let mut resp = Vec::new();
    sock.read_to_end(&mut resp).await.expect("read resp");
    let text = String::from_utf8_lossy(&resp);
    assert!(text.starts_with("HTTP/1.1 200 OK"), "got: {text}");
    assert!(text.ends_with("hello-world"), "expected decoded body, got: {text}");

    let _ = server_task.await;
    proxy.stop();
}

#[tokio::test]
async fn mock_server_cors_preflight_header_sanitization_and_special_404_json() {
    let mock = MockService::default();
    mock.update_rules(vec![
        MockRule {
            id: "r-get".into(),
            name: "Safe Headers".into(),
            method: "GET".into(),
            path: "/api/safe".into(),
            match_prefix: false,
            status: 200,
            delay_ms: 0,
            headers: vec![KeyValueItem {
                key: "X-Custom\r\nInjected".into(),
                value: "ok\r\nX-Evil: 1".into(),
                enabled: true,
            }],
            body: r#"{"ok":true}"#.into(),
            enabled: true,
            hit_count: 0,
        },
        MockRule {
            id: "r-custom-cors".into(),
            name: "Custom CORS".into(),
            method: "GET".into(),
            path: "/api/origin".into(),
            match_prefix: false,
            status: 200,
            delay_ms: 0,
            headers: vec![KeyValueItem {
                key: "Access-Control-Allow-Origin".into(),
                value: "https://app.example.com".into(),
                enabled: true,
            }],
            body: r#"{"origin":"custom"}"#.into(),
            enabled: true,
            hit_count: 0,
        },
        MockRule {
            id: "r-explicit-opt".into(),
            name: "Explicit Options".into(),
            method: "OPTIONS".into(),
            path: "/api/custom-opt".into(),
            match_prefix: false,
            status: 200,
            delay_ms: 0,
            headers: vec![KeyValueItem {
                key: "X-Custom-Options".into(),
                value: "yes".into(),
                enabled: true,
            }],
            body: r#"{"allow":"custom"}"#.into(),
            enabled: true,
            hit_count: 0,
        },
    ]);
    let status = mock.start(0, |_, _| {}).await.expect("start mock");

    // 1. Auto CORS OPTIONS preflight -> 204 No Content with wildcard CORS headers
    let mut preflight_sock = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .expect("connect mock");
    preflight_sock
        .write_all(b"OPTIONS /api/safe HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .expect("write options");
    let mut preflight_raw = Vec::new();
    preflight_sock.read_to_end(&mut preflight_raw).await.expect("read options");
    let preflight_text = String::from_utf8_lossy(&preflight_raw);
    assert!(preflight_text.starts_with("HTTP/1.1 204 No Content"));
    assert!(preflight_text.contains("Access-Control-Allow-Origin: *\r\n"));
    assert!(preflight_text.contains("Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS\r\n"));
    assert!(preflight_text.contains("Access-Control-Allow-Headers: *\r\n"));

    // 2. Matched route injects Access-Control-Allow-Origin: * and strips CRLF in headers
    let mut get_sock = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .expect("connect mock");
    get_sock
        .write_all(b"GET /api/safe HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .expect("write get");
    let mut get_raw = Vec::new();
    get_sock.read_to_end(&mut get_raw).await.expect("read get");
    let get_text = String::from_utf8_lossy(&get_raw);
    assert!(get_text.contains("Access-Control-Allow-Origin: *\r\n"));
    assert!(!get_text.contains("\r\nX-Evil: 1"), "CRLF injection was not stripped: {get_text}");

    // 3. Matched route with explicit Access-Control-Allow-Origin preserves user header
    let mut origin_sock = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .expect("connect mock");
    origin_sock
        .write_all(b"GET /api/origin HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .expect("write origin");
    let mut origin_raw = Vec::new();
    origin_sock.read_to_end(&mut origin_raw).await.expect("read origin");
    let origin_text = String::from_utf8_lossy(&origin_raw);
    assert!(origin_text.contains("Access-Control-Allow-Origin: https://app.example.com\r\n"));
    assert!(!origin_text.contains("Access-Control-Allow-Origin: *\r\n"));

    // 4. 404 path containing quotes & backslashes still produces strictly valid JSON
    let mut not_found_sock = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .expect("connect mock");
    not_found_sock
        .write_all(b"GET /bad\"quote\\slash HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .expect("write 404");
    let mut nf_raw = Vec::new();
    not_found_sock.read_to_end(&mut nf_raw).await.expect("read 404");
    let nf_text = String::from_utf8_lossy(&nf_raw);
    assert!(nf_text.starts_with("HTTP/1.1 404 Not Found"));
    let nf_body = nf_text.split("\r\n\r\n").nth(1).expect("404 body");
    let parsed: serde_json::Value = serde_json::from_str(nf_body).expect("valid 404 json");
    assert_eq!(parsed["error"], "no mock route matched");
    assert_eq!(parsed["method"], "GET");
    assert_eq!(parsed["path"], r#"/bad"quote\slash"#);

    // 5. Explicit OPTIONS rule takes precedence over automatic 204 preflight
    let mut opt_sock = TcpStream::connect(("127.0.0.1", status.port))
        .await
        .expect("connect mock");
    opt_sock
        .write_all(b"OPTIONS /api/custom-opt HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .expect("write explicit options");
    let mut opt_raw = Vec::new();
    opt_sock.read_to_end(&mut opt_raw).await.expect("read explicit options");
    let opt_text = String::from_utf8_lossy(&opt_raw);
    assert!(opt_text.starts_with("HTTP/1.1 200 OK"));
    assert!(opt_text.contains("X-Custom-Options: yes\r\n"));

    mock.stop();
}
