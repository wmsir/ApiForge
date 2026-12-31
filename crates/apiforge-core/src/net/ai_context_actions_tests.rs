use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn base_req(action: &str) -> AiContextActionRequest {
    AiContextActionRequest {
        action: action.into(),
        prompt: String::new(),
        request_json: String::new(),
        response_json: String::new(),
        traffic_json: String::new(),
        provider: "offline".into(),
        base_url: String::new(),
        api_key: String::new(),
        model: String::new(),
        language: "en".into(),
    }
}

#[tokio::test]
async fn diagnoses_http_errors_and_produces_patch_json() {
    for (status, expected_title, expected_patch) in [
        (401, "401 Unauthorized", "Bearer {{token}}"),
        (403, "403 Forbidden", "Origin"),
        (405, "405 Method Not Allowed", "method"),
        (415, "415 Unsupported Media Type", "application/json"),
        (429, "429 Too Many Requests", "retryPolicy"),
        (504, "504 Gateway Timeout", "timeoutMs"),
    ] {
        let mut req = base_req("diagnose_error");
        req.response_json = json!({ "status": status, "body": "error", "headers": [{ "key": "Allow", "value": "POST, GET" }] }).to_string();
        let res = run_ai_context_action(req).await.expect("diagnose");
        assert!(res.ok && res.title == expected_title);
        assert!(res.patch_json.as_deref().unwrap_or("").contains(expected_patch));
    }

    let mut cors = base_req("diagnose_error");
    cors.prompt = "Blocked by CORS policy".into();
    let res = run_ai_context_action(cors).await.expect("cors");
    assert!(res.title.contains("CORS") && res.patch_json.as_deref().unwrap_or("").contains("Access-Control-Allow-Origin"));
}

#[tokio::test]
async fn generates_edge_cases_proxy_rules_and_traffic_anomalies() {
    let mut r_edge = base_req("generate_edge_cases");
    r_edge.request_json = r#"{"method":"POST","url":"https://api.example.com/v1/orders"}"#.into();
    let out_edge = run_ai_context_action(r_edge).await.expect("edge");
    let parsed_cases: Vec<Value> = serde_json::from_str(out_edge.cases_json.as_deref().unwrap_or("[]")).expect("cases json");
    assert!(parsed_cases.len() >= 5);

    let mut r_rule = base_req("generate_proxy_rule");
    r_rule.prompt = "Mock /api/v1/profile with status 201".into();
    let out_rule = run_ai_context_action(r_rule).await.expect("rule");
    let parsed_rule: Value = serde_json::from_str(out_rule.rule_json.as_deref().unwrap_or("{}")).expect("rule json");
    assert_eq!(parsed_rule["path"], "/api/v1/profile");
    assert_eq!(parsed_rule["status"], 201);

    let mut r_tr = base_req("diagnose_traffic_anomaly");
    r_tr.traffic_json = json!([
        { "method": "GET", "url": "https://api.example.com/slow", "status": 200, "durationMs": 3200, "sizeBytes": 128 },
        { "method": "POST", "url": "https://api.example.com/fail", "status": 502, "durationMs": 120, "sizeBytes": 64 }
    ]).to_string();
    let out_tr = run_ai_context_action(r_tr).await.expect("traffic");
    let anomalies: Vec<Value> = serde_json::from_str(out_tr.anomalies_json.as_deref().unwrap_or("[]")).expect("anomalies");
    assert!(anomalies.iter().any(|a| a["category"] == "high_latency"));
    assert!(anomalies.iter().any(|a| a["category"] == "server_error"));
}

#[tokio::test]
async fn enhances_with_openai_compatible_loopback_provider() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        if let Ok((mut s, _)) = listener.accept().await {
            let mut buf = [0u8; 4096];
            let n = s.read(&mut buf).await.unwrap_or(0);
            assert!(String::from_utf8_lossy(&buf[..n]).contains("Bearer sk-test-key"));
            let body = r#"{"choices":[{"message":{"content":"Fixed:\n```json\n{\"timeoutMs\":45000}\n```"}}]}"#;
            let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            let _ = s.write_all(resp.as_bytes()).await;
        }
    });

    let mut req = base_req("diagnose_error");
    req.response_json = r#"{"status":504,"body":"gateway timeout"}"#.into();
    req.provider = "openai".into();
    req.base_url = format!("http://{addr}/v1/chat/completions");
    req.api_key = "sk-test-key".into();
    let out = run_ai_context_action(req).await.expect("llm");
    assert!(out.ok && out.mode == "openai");
    assert!(out.patch_json.as_deref().unwrap_or("").contains("45000"));
}
