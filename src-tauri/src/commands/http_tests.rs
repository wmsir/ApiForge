use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;
use crate::models::{AuthConfig, BodyConfig, KeyValueItem};
use crate::net::redact::REDACTED_VALUE;

fn base_request(url: String) -> HttpRequestSpec {
    HttpRequestSpec {
        id: "req-hist-1".into(),
        name: "Auth & Query Test".into(),
        method: "GET".into(),
        url,
        path_params: vec![],
        params: vec![],
        headers: vec![],
        auth: AuthConfig::None,
        body: BodyConfig::None,
        assertions: vec![],
        extractors: vec![],
        timeout_ms: 15_000,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: true,
        description: String::new(),
    }
}

#[tokio::test]
async fn history_redacts_secrets_while_live_request_transmits_real_values() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let captured_raw = Arc::new(Mutex::new(Vec::<String>::new()));
    let cap_clone = Arc::clone(&captured_raw);

    let server = tokio::spawn(async move {
        for _ in 0..3 {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
                cap_clone.lock().expect("lock").push(req_text);
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}";
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        }
    });

    let tmp_cfg = tempfile::tempdir().expect("cfg");
    let tmp_data = tempfile::tempdir().expect("data");
    let state = AppState::new_with_paths(
        Some(tmp_cfg.path().to_path_buf()),
        Some(tmp_data.path().to_path_buf()),
        None,
    );

    // 1. Bearer auth + sensitive headers + secret & safe query params
    let mut bearer_req = base_request(format!(
        "http://{addr}/items?page=2&token=live-query-tok&sig=live-sig"
    ));
    bearer_req.params = vec![
        KeyValueItem { key: "api_key".into(), value: "live-param-key".into(), enabled: true },
        KeyValueItem { key: "sort".into(), value: "asc".into(), enabled: true },
    ];
    bearer_req.headers = vec![
        KeyValueItem { key: "Accept".into(), value: "application/json".into(), enabled: true },
        KeyValueItem { key: "Cookie".into(), value: "sid=live-cookie".into(), enabled: true },
        KeyValueItem { key: "X-API-Key".into(), value: "live-header-key".into(), enabled: true },
        KeyValueItem { key: "X-Access-Token".into(), value: "live-access-tok".into(), enabled: true },
    ];
    bearer_req.auth = AuthConfig::Bearer {
        token: "live-bearer-secret".into(),
    };
    let resp1 = execute_and_record_history(&state, bearer_req, vec![])
        .await
        .expect("bearer request");
    assert_eq!(resp1.status, 200);

    // 2. Basic auth
    let mut basic_req = base_request(format!("http://{addr}/basic?passwd=pw-secret&view=full"));
    basic_req.auth = AuthConfig::Basic {
        username: "alice".into(),
        password: "super-password".into(),
    };
    execute_and_record_history(&state, basic_req, vec![])
        .await
        .expect("basic request");

    // 3. ApiKey in query
    let mut apikey_req = base_request(format!("http://{addr}/apikey?region=us"));
    apikey_req.auth = AuthConfig::ApiKey {
        key: "apikey".into(),
        value: "live-apikey-val".into(),
        in_location: "query".into(),
    };
    execute_and_record_history(&state, apikey_req, vec![])
        .await
        .expect("apikey request");

    let _ = server.await;

    // Verify LIVE server actually received unredacted credentials and query params
    let received = captured_raw.lock().expect("lock").clone();
    assert_eq!(received.len(), 3);
    assert!(received[0].contains("Bearer live-bearer-secret"), "live bearer missing");
    assert!(received[0].contains("live-header-key"), "live x-api-key missing");
    assert!(received[0].contains("token=live-query-tok"), "live query token missing");
    assert!(received[0].contains("api_key=live-param-key"), "live param api_key missing");
    assert!(received[0].contains("page=2"), "live safe page param missing");
    assert!(received[1].contains("Basic "), "live basic auth missing");
    assert!(received[2].contains("apikey=live-apikey-val"), "live apikey query missing");

    // Verify saved Request History redacted EVERY secret while preserving non-sensitive params
    let history = state.list_history();
    assert_eq!(history.len(), 3);

    // history[0] is newest (apikey_req), history[1] is basic_req, history[2] is bearer_req
    let h_apikey = &history[0];
    assert!(!h_apikey.url.contains("live-apikey-val"), "history url leaked apikey: {}", h_apikey.url);
    assert!(h_apikey.url.contains("region=us"), "safe param must stay: {}", h_apikey.url);
    assert_eq!(
        h_apikey.request.auth,
        AuthConfig::ApiKey {
            key: "apikey".into(),
            value: REDACTED_VALUE.into(),
            in_location: "query".into(),
        }
    );

    let h_basic = &history[1];
    assert!(!h_basic.url.contains("pw-secret"), "history url leaked passwd: {}", h_basic.url);
    assert!(h_basic.url.contains("view=full"), "safe param must stay: {}", h_basic.url);
    assert_eq!(
        h_basic.request.auth,
        AuthConfig::Basic {
            username: "alice".into(),
            password: REDACTED_VALUE.into(),
        }
    );

    let h_bearer = &history[2];
    assert!(!h_bearer.url.contains("live-query-tok"), "leaked token: {}", h_bearer.url);
    assert!(!h_bearer.url.contains("live-sig"), "leaked sig: {}", h_bearer.url);
    assert!(!h_bearer.url.contains("live-param-key"), "leaked api_key: {}", h_bearer.url);
    assert!(h_bearer.url.contains("page=2"), "safe page lost: {}", h_bearer.url);
    assert!(h_bearer.url.contains("sort=asc"), "safe sort lost: {}", h_bearer.url);
    assert_eq!(
        h_bearer.request.auth,
        AuthConfig::Bearer {
            token: REDACTED_VALUE.into(),
        }
    );
    assert_eq!(h_bearer.request.params[0].value, REDACTED_VALUE);
    assert_eq!(h_bearer.request.params[1].value, "asc");
    assert_eq!(h_bearer.request.headers[0].value, "application/json");
    assert_eq!(h_bearer.request.headers[1].value, REDACTED_VALUE);
    assert_eq!(h_bearer.request.headers[2].value, REDACTED_VALUE);
    assert_eq!(h_bearer.request.headers[3].value, REDACTED_VALUE);
}

#[tokio::test]
async fn settings_follow_redirects_and_default_timeout_configure_http_client() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let server = tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]);
                if head.starts_with("GET /redirect ") {
                    let resp = format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://{addr}/final\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                } else if head.starts_with("GET /final ") {
                    let resp = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
                    let _ = sock.write_all(resp.as_bytes()).await;
                } else if head.starts_with("GET /slow ") {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    let resp = "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nslow";
                    let _ = sock.write_all(resp.as_bytes()).await;
                }
            });
        }
    });

    let state = AppState::new(None);
    let mut cfg = state.settings.get();
    cfg.default_timeout_ms = 5_000;
    state.settings.save(cfg.clone()).expect("save default timeout");

    let mut no_follow_req = base_request(format!("http://{addr}/redirect"));
    no_follow_req.follow_redirects = false;
    let no_follow_resp = execute_and_record_history(&state, no_follow_req, vec![])
        .await
        .expect("302 response");
    assert_eq!(no_follow_resp.status, 302);

    let mut follow_req = base_request(format!("http://{addr}/redirect"));
    follow_req.follow_redirects = true;
    let follow_resp = execute_and_record_history(&state, follow_req, vec![])
        .await
        .expect("200 response after redirect");
    assert_eq!(follow_resp.status, 200);
    assert_eq!(follow_resp.body, "ok");

    // timeout_ms == 0 falls back to settings.default_timeout_ms
    cfg.default_timeout_ms = 500;
    state.settings.save(cfg.clone()).expect("save short fallback timeout");
    let started = Instant::now();
    let mut fallback_timeout_req = base_request(format!("http://{addr}/slow"));
    fallback_timeout_req.timeout_ms = 0;
    let timed_out = execute_and_record_history(&state, fallback_timeout_req, vec![]).await;
    assert!(timed_out.is_err(), "expected fallback timeout error");
    assert!(started.elapsed() < Duration::from_millis(1300));

    // per-request timeout_ms > 0 takes precedence over settings.default_timeout_ms
    cfg.default_timeout_ms = 10_000;
    state.settings.save(cfg).expect("save long fallback timeout");
    let started2 = Instant::now();
    let mut per_req_timeout = base_request(format!("http://{addr}/slow"));
    per_req_timeout.timeout_ms = 500;
    let timed_out2 = execute_and_record_history(&state, per_req_timeout, vec![]).await;
    assert!(timed_out2.is_err(), "expected per-request timeout error");
    assert!(started2.elapsed() < Duration::from_millis(1300));

    server.abort();
}
