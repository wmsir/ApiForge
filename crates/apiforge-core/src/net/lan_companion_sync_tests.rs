use super::*;

async fn send_raw_http(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> (u16, Value) {
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    if !body.is_empty() {
        req.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()));
    }
    req.push_str("\r\n");
    req.push_str(body);
    s.write_all(req.as_bytes()).await.expect("write");
    let mut out = Vec::new();
    s.read_to_end(&mut out).await.expect("read");
    let text = String::from_utf8_lossy(&out);
    let (head, raw_body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let code = head.lines().next().and_then(|l| l.split_whitespace().nth(1)).and_then(|c| c.parse::<u16>().ok()).unwrap_or(0);
    let json = serde_json::from_str(raw_body).unwrap_or_else(|_| Value::Null);
    (code, json)
}

fn sample_traffic(id: &str) -> ProxyTrafficEntry {
    ProxyTrafficEntry {
        id: id.to_string(),
        timestamp_ms: 1_700_000_000_000,
        method: "POST".to_string(),
        url: "https://api.example.com/v1/orders".to_string(),
        status: 201,
        duration_ms: 42,
        request_headers: vec![],
        response_headers: vec![],
        request_body_preview: r#"{"sku":"A1"}"#.to_string(),
        response_body_preview: r#"{"id":"ord-1"}"#.to_string(),
        size_bytes: 14,
        protocol: "https".to_string(),
        host: "api.example.com".to_string(),
        content_type: "application/json".to_string(),
        tags: vec!["mobile".to_string()],
        process_name: "companion".to_string(),
        ws_frames: vec![],
    }
}

#[tokio::test]
async fn pairs_syncs_traffic_and_workspace_over_lan() {
    let svc = LanCompanionService::default();
    assert!(!svc.status().running);

    let v1 = svc.set_workspace_snapshot(r#"{"collections":[{"name":"Core"}]}"#.into()).expect("snapshot");
    assert_eq!(v1, 1);

    let started = svc.start(LanCompanionConfig {
        port: 0,
        device_name: "Dev Workstation".into(),
        pin: Some("654321".into()),
    }).await.expect("start");
    assert!(started.running && started.port > 0 && started.pin == "654321");
    assert!(started.qr_payload.contains("654321") && started.qr_payload.contains("Dev Workstation"));

    let (ping_code, ping_json) = send_raw_http(started.port, "GET", "/api/companion/ping", &[], "").await;
    assert_eq!(ping_code, 200);
    assert_eq!(ping_json["ok"], true);
    assert_eq!(ping_json["deviceName"], "Dev Workstation");

    let (bad_code, _) = send_raw_http(started.port, "POST", "/api/companion/pair", &[], r#"{"pin":"000000"}"#).await;
    assert_eq!(bad_code, 401);

    let (pair_code, pair_json) = send_raw_http(
        started.port,
        "POST",
        "/api/companion/pair",
        &[],
        r#"{"pin":"654321","deviceId":"harmony-01","name":"Mate Phone","platform":"harmonyos"}"#,
    ).await;
    assert_eq!(pair_code, 200);
    let token = pair_json["token"].as_str().expect("session token").to_string();
    let auth = format!("Bearer {token}");

    let (unauth_code, _) = send_raw_http(started.port, "GET", "/api/companion/workspace", &[], "").await;
    assert_eq!(unauth_code, 401);

    let (ws_code, ws_json) = send_raw_http(started.port, "GET", "/api/companion/workspace", &[("Authorization", &auth)], "").await;
    assert_eq!(ws_code, 200);
    assert_eq!(ws_json["version"], 1);
    assert_eq!(ws_json["snapshot"]["collections"][0]["name"], "Core");

    let (push_ws_code, push_ws_json) = send_raw_http(
        started.port,
        "POST",
        "/api/companion/workspace",
        &[("Authorization", &auth)],
        r#"{"snapshot":{"collections":[{"name":"Core"},{"name":"Mobile"}]}}"#,
    ).await;
    assert_eq!(push_ws_code, 200);
    assert_eq!(push_ws_json["version"], 2);

    let entry_body = serde_json::to_string(&sample_traffic("mob-1")).expect("serialize");
    let (tr_code, tr_json) = send_raw_http(
        started.port,
        "POST",
        "/api/companion/traffic",
        &[("Authorization", &auth)],
        &entry_body,
    ).await;
    assert_eq!(tr_code, 200);
    assert_eq!(tr_json["accepted"], 1);

    let status = svc.status();
    assert_eq!(status.peers.len(), 1);
    assert_eq!(status.peers[0].device_id, "harmony-01");
    assert_eq!(status.peers[0].pushed_traffic_count, 1);
    assert_eq!(status.synced_traffic_count, 1);
    assert_eq!(status.workspace_version, 2);

    let drained = svc.drain_pushed_traffic();
    assert_eq!(drained.len(), 1);
    assert_eq!(drained[0].id, "mob-1");
    assert!(svc.drain_pushed_traffic().is_empty());

    let stopped = svc.stop();
    assert!(!stopped.running);
}

#[tokio::test]
async fn rejects_invalid_pin_format() {
    let svc = LanCompanionService::default();
    let err = svc.start(LanCompanionConfig { port: 0, device_name: String::new(), pin: Some("12ab".into()) }).await;
    assert!(err.is_err());
}
