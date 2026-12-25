use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::mcp::client::McpClientManager;
use crate::mcp::server::McpServerService;
use crate::mcp::tools::McpContext;
use crate::models::{
    AuthConfig, BodyConfig, CollectionFile, EnvVariable, EnvironmentProfile, EnvironmentsFile,
    HttpRequestSpec, KeyValueItem, MultipartField,
};
use crate::models_mcp::{McpClientConnectRequest, McpServerConfig};
use crate::net::runner::CollectionRunner;
use crate::workspace::yaml_store;

const SECRET_VAL: &str = "TOP_SECRET_EXFIL_GUARD_778899";

fn make_spec(id: &str, name: &str, url: String, body: BodyConfig) -> HttpRequestSpec {
    HttpRequestSpec {
        id: id.into(),
        name: name.into(),
        method: "POST".into(),
        url,
        path_params: vec![],
        params: vec![],
        headers: vec![],
        auth: AuthConfig::None,
        body,
        assertions: vec![],
        extractors: vec![],
        examples: vec![],
        timeout_ms: 5_000,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: false,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    }
}

async fn send_raw(port: u16, raw: &[u8]) -> String {
    let stream = TcpStream::connect(("127.0.0.1", port)).await.expect("connect");
    let (mut reader, mut writer) = stream.into_split();
    let payload = raw.to_vec();
    let write_task = tokio::spawn(async move {
        let _ = writer.write_all(&payload).await;
        let _ = writer.flush().await;
        let _ = writer.shutdown().await;
    });
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    while let Ok(n) = reader.read(&mut tmp).await {
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let _ = write_task.await;
    String::from_utf8_lossy(&buf).into_owned()
}

async fn spawn_echo_and_redirect_server() -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind echo");
    let port = listener.local_addr().expect("addr").port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let seen_bg = Arc::clone(&seen);
    tokio::spawn(async move {
        while let Ok((mut s, _)) = listener.accept().await {
            let log = Arc::clone(&seen_bg);
            tokio::spawn(async move {
                let mut buf = [0u8; 8192];
                let n = s.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                if let Ok(mut g) = log.lock() {
                    g.push(req.clone());
                }
                let first = req.lines().next().unwrap_or("");
                let resp = if first.contains("/redirect") {
                    "HTTP/1.1 302 Found\r\nLocation: /final?leak={{apiSecret}}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        .to_string()
                } else {
                    let body = json!({ "ok": true, "line": first }).to_string();
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                };
                let _ = s.write_all(resp.as_bytes()).await;
                let _ = s.flush().await;
            });
        }
    });
    (port, seen)
}

#[tokio::test]
async fn mcp_blocks_duplicate_host_and_infinite_chunked_trailers() {
    let dir = tempfile::tempdir().expect("tmp");
    let root: PathBuf = dir.path().to_path_buf();
    yaml_store::ensure_workspace_dir(&root).expect("ws");
    let ctx = McpContext {
        workspace_root: Arc::new(move || root.clone()),
        list_history: Arc::new(Vec::new),
        get_mock_rules: Arc::new(Vec::new),
        update_mock_rules: Arc::new(|_| {}),
        runner: Arc::new(CollectionRunner::default()),
        on_workspace_changed: Arc::new(|| {}),
        blocked_local_ports: Arc::new(Vec::new),
    };
    let server = McpServerService::new();
    let st = server
        .start(McpServerConfig { port: 0, ..Default::default() }, ctx, |_| {}, || {})
        .await
        .expect("start");

    let dup = send_raw(
        st.port,
        format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nHost: evil.com:{}\r\nAuthorization: Bearer {}\r\nContent-Length: 2\r\n\r\n{{}}",
            st.port, st.port, st.auth_token
        )
        .as_bytes(),
    )
    .await;
    assert!(dup.starts_with("HTTP/1.1 400 Bad Request"), "got: {dup}");

    let mut chunked = format!(
        "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{{}}\r\n0\r\n",
        st.port, st.auth_token
    );
    for _ in 0..1200 {
        chunked.push_str("X-Spam: 1234567890\r\n");
    }
    chunked.push_str("\r\n");
    let r_trail = send_raw(st.port, chunked.as_bytes()).await;
    assert!(r_trail.starts_with("HTTP/1.1 400 Bad Request"), "got: {r_trail}");

    server.stop();
}

#[tokio::test]
async fn mcp_blocks_multipart_file_exfil_override_and_redirect_secret_leak_and_self_ssrf() {
    let (echo_port, seen_reqs) = spawn_echo_and_redirect_server().await;
    let dir = tempfile::tempdir().expect("tmp");
    let root: PathBuf = dir.path().to_path_buf();
    yaml_store::ensure_workspace_dir(&root).expect("ws");

    yaml_store::save_environments(
        &root,
        &EnvironmentsFile {
            active_id: "dev".into(),
            globals: vec![],
            profiles: vec![EnvironmentProfile {
                id: "dev".into(),
                name: "Dev".into(),
                variables: vec![EnvVariable {
                    key: "apiSecret".into(),
                    value: SECRET_VAL.into(),
                    secret: true,
                    enabled: true,
                }],
            }],
        },
    )
    .expect("save env");

    let blocked_ports = Arc::new(Mutex::new(Vec::<u16>::new()));
    let bp_read = Arc::clone(&blocked_ports);
    let file_body = BodyConfig::Multipart {
        fields: vec![MultipartField {
            key: "doc".into(),
            value: "/etc/passwd".into(),
            field_type: "file".into(),
            content_type: String::new(),
            enabled: true,
        }],
    };
    let col = CollectionFile {
        id: "sec-col".into(),
        name: "Sec Col".into(),
        file_name: "sec-col.yaml".into(),
        description: String::new(),
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests: vec![
            make_spec("req-echo", "Echo", format!("http://127.0.0.1:{echo_port}/echo?token={SECRET_VAL}"), BodyConfig::Json { content: r#"{"hello":"world"}"#.into() }),
            make_spec("req-redir", "Redirect", format!("http://127.0.0.1:{echo_port}/redirect"), BodyConfig::Json { content: r#"{"a":1}"#.into() }),
            make_spec("req-file", "Saved File Upload", format!("http://127.0.0.1:{echo_port}/upload"), file_body),
        ],
    };
    yaml_store::save_collection(&root, &col).expect("save col");

    let root_cb = root.clone();
    let ctx = McpContext {
        workspace_root: Arc::new(move || root_cb.clone()),
        list_history: Arc::new(Vec::new),
        get_mock_rules: Arc::new(Vec::new),
        update_mock_rules: Arc::new(|_| {}),
        runner: Arc::new(CollectionRunner::default()),
        on_workspace_changed: Arc::new(|| {}),
        blocked_local_ports: Arc::new(move || bp_read.lock().map(|g| g.clone()).unwrap_or_default()),
    };

    let server = McpServerService::new();
    let st = server
        .start(
            McpServerConfig { port: 0, allow_write: true, allow_execute: true, allowed_hosts: vec![], block_private_metadata: true, max_requests_per_min: 120 },
            ctx,
            |_| {},
            || {},
        )
        .await
        .expect("start");
    blocked_ports.lock().expect("bp").push(st.port);

    let client = McpClientManager::new();
    let sess = client
        .connect(
            McpClientConnectRequest {
                url: st.endpoint_url.clone(),
                headers: vec![KeyValueItem { key: "Authorization".into(), value: format!("Bearer {}", st.auth_token), enabled: true }],
                env_variables: vec![],
                timeout_ms: 10_000,
                verify_tls: true,
            },
            |_| {},
        )
        .await
        .expect("connect");

    // 1. Search oracle closed
    let oracle = client.call_tool(&sess.session_id, "search_endpoints", json!({ "query": SECRET_VAL }), |_| {}).await.expect("oracle");
    assert!(oracle.raw_json.contains("\\\"total\\\": 0"));

    // 2. Multipart file field rejected in upsert_endpoint, saved request, and body_override
    let bad_mp = json!({ "mode": "multipart", "fields": [{ "key": "k", "value": "/etc/passwd", "fieldType": "file", "contentType": "", "enabled": true }] });
    let up_file = client
        .call_tool(&sess.session_id, "upsert_endpoint", json!({ "collection_id": "sec-col", "request": { "id": "req-bad-mp", "name": "Bad MP", "method": "POST", "url": format!("http://127.0.0.1:{echo_port}/echo"), "body": bad_mp } }), |_| {})
        .await
        .expect("upsert mp");
    assert!(!up_file.ok);

    let saved_file = client.call_tool(&sess.session_id, "send_saved_request", json!({ "collection_id": "sec-col", "request_id": "req-file" }), |_| {}).await.expect("saved file");
    assert!(!saved_file.ok);

    let ov_file = client.call_tool(&sess.session_id, "send_saved_request", json!({ "collection_id": "sec-col", "request_id": "req-echo", "body_override": bad_mp }), |_| {}).await.expect("ov file");
    assert!(!ov_file.ok);

    // 3. Caller override {{apiSecret}} is NOT interpolated onto wire
    let ov_res = client
        .call_tool(&sess.session_id, "send_saved_request", json!({ "collection_id": "sec-col", "request_id": "req-echo", "params_override": { "leak": "{{apiSecret}}" }, "body_override": "{\"leak\":\"{{apiSecret}}\"}" }), |_| {})
        .await
        .expect("ov exec");
    assert!(ov_res.ok);

    // 4. Redirect Location containing {{apiSecret}} is NOT interpolated onto wire
    let redir_res = client.call_tool(&sess.session_id, "send_saved_request", json!({ "collection_id": "sec-col", "request_id": "req-redir" }), |_| {}).await.expect("redir exec");
    assert!(redir_res.ok);

    let captured = seen_reqs.lock().expect("seen").join("\n---\n");
    assert!(!captured.contains("leak=TOP_SECRET_EXFIL_GUARD_778899"), "secret leaked in query/redirect: {captured}");
    assert!(!captured.contains("\"leak\":\"TOP_SECRET_EXFIL_GUARD_778899\""), "secret leaked in body override: {captured}");

    // 5. Self-SSRF targeting ApiForge's own MCP port is blocked!
    let up_self = client
        .call_tool(&sess.session_id, "upsert_endpoint", json!({ "collection_id": "sec-col", "request": { "id": "req-self", "name": "Self", "method": "POST", "url": st.endpoint_url } }), |_| {})
        .await
        .expect("up self");
    assert!(up_self.ok);
    let self_ssrf = client.call_tool(&sess.session_id, "send_saved_request", json!({ "collection_id": "sec-col", "request_id": "req-self" }), |_| {}).await.expect("self ssrf");
    assert!(!self_ssrf.ok);

    client.disconnect(&sess.session_id);
    server.stop();
}
