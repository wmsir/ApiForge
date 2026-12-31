use super::*;
use crate::models::{AssertionKind, AssertionRule};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn sample_req(id: &str, method: &str, url: &str) -> HttpRequestSpec {
    HttpRequestSpec {
        id: id.into(),
        name: format!("{method} {url}"),
        method: method.into(),
        url: url.into(),
        path_params: Vec::new(),
        params: Vec::new(),
        headers: Vec::new(),
        auth: AuthConfig::None,
        body: BodyConfig::None,
        assertions: Vec::new(),
        extractors: Vec::new(),
        examples: Vec::new(),
        timeout_ms: 15_000,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: true,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    }
}

fn sample_collection(name: &str, requests: Vec<HttpRequestSpec>) -> CollectionFile {
    CollectionFile {
        id: "col-1".into(),
        name: name.into(),
        file_name: "demo.yaml".into(),
        description: "Demo".into(),
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests,
    }
}

#[test]
fn merges_collections_across_all_three_strategies() {
    let mut existing_get = sample_req("r1", "GET", "https://api.example.com/users/{id}");
    existing_get.pre_request_script = "console.log('custom');".into();
    existing_get.assertions.push(AssertionRule {
        id: "a1".into(),
        kind: AssertionKind::StatusEquals,
        target: String::new(),
        expected: "200".into(),
        enabled: true,
    });
    let existing_custom = sample_req("r2", "DELETE", "https://api.example.com/legacy");
    let existing = sample_collection("My API", vec![existing_get, existing_custom]);

    let mut remote_get = sample_req("rem1", "GET", "https://api.example.com/users/:id");
    remote_get.description = "Updated user lookup".into();
    let remote_post = sample_req("rem2", "POST", "https://api.example.com/orders");
    let remote = sample_collection("Remote API", vec![remote_get, remote_post]);

    let keep = merge_collections(Some(&existing), &remote, SpecSyncStrategy::KeepCustom);
    assert_eq!((keep.added, keep.updated, keep.preserved, keep.removed), (1, 1, 1, 0));
    assert_eq!(keep.merged_collection.requests.len(), 3);
    assert_eq!(keep.merged_collection.requests[0].id, "r1");
    assert_eq!(keep.merged_collection.requests[0].pre_request_script, "console.log('custom');");
    assert_eq!(keep.merged_collection.requests[0].description, "Updated user lookup");

    let overwrite = merge_collections(Some(&existing), &remote, SpecSyncStrategy::Overwrite);
    assert_eq!((overwrite.added, overwrite.updated, overwrite.preserved, overwrite.removed), (1, 1, 0, 1));
    assert_eq!(overwrite.merged_collection.requests.len(), 2);

    let add_only = merge_collections(Some(&existing), &remote, SpecSyncStrategy::AddOnly);
    assert_eq!((add_only.added, add_only.updated, add_only.preserved, add_only.removed), (1, 0, 2, 0));
    assert_eq!(add_only.merged_collection.requests.len(), 3);
}

#[tokio::test]
async fn fetches_and_syncs_remote_openapi_spec_from_loopback() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let openapi_json = r#"{
        "openapi": "3.0.3",
        "info": { "title": "Pet API", "version": "1.0.0" },
        "servers": [{ "url": "https://pets.example.com" }],
        "paths": {
            "/pets": { "get": { "summary": "List pets" } },
            "/pets/{id}": { "get": { "summary": "Get pet" } }
        }
    }"#;

    let server = tokio::spawn(async move {
        if let Ok((mut sock, _)) = listener.accept().await {
            let mut buf = [0u8; 2048];
            let _ = sock.read(&mut buf).await;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{openapi_json}",
                openapi_json.len()
            );
            let _ = sock.write_all(resp.as_bytes()).await;
        }
    });

    let result = sync_remote_spec(SpecSyncRequest {
        url: format!("http://{addr}/openapi.json"),
        strategy: "keep_custom".into(),
        existing_collection_json: None,
        headers: Vec::new(),
        timeout_ms: 5_000,
        verify_tls: true,
    })
    .await
    .expect("sync remote spec");

    let _ = server.await;
    assert_eq!(result.added, 2);
    assert_eq!(result.updated, 0);
    assert_eq!(result.removed, 0);
    assert_eq!(result.merged_collection.requests.len(), 2);
    assert_eq!(result.diff_lines.len(), 2);
}
