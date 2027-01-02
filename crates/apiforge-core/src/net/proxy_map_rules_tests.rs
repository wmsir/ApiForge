use super::*;

fn local_rule(pattern: &str, path: &Path) -> MapLocalRule {
    MapLocalRule {
        id: String::new(), name: "Local Fixture".into(), enabled: true,
        url_pattern: pattern.into(), method: String::new(),
        local_path: path.display().to_string(), status_code: None,
        content_type: None, headers: vec![],
    }
}

fn remote_rule(source: &str, host: &str) -> MapRemoteRule {
    MapRemoteRule {
        id: String::new(), name: "Remote Stage".into(), enabled: true,
        source_pattern: source.into(), method: String::new(),
        target_scheme: String::new(), target_host: host.into(),
        target_port: None, target_path_prefix: String::new(), preserve_query: true,
    }
}

#[test]
fn replace_normalizes_ids_trims_fields_and_filters_empty_rules() {
    let dir = tempfile::tempdir().expect("tmp");
    let file = dir.path().join("mock.json");
    std::fs::write(&file, b"{}").expect("write");

    let mgr = ProxyMapManager::default();
    let saved = mgr.replace(ProxyMapBundle {
        map_local: vec![
            MapLocalRule {
                id: "  ".into(), name: "  User API\r\n ".into(), enabled: true,
                url_pattern: " https://api.example.com/v1/user* ".into(), method: " get ".into(),
                local_path: format!(" {} ", file.display()), status_code: Some(201),
                content_type: Some("  ".into()),
                headers: vec![KeyValueItem { key: " X-Mock ".into(), value: " true ".into(), enabled: true }],
            },
            MapLocalRule { url_pattern: "".into(), ..local_rule("", &file) },
        ],
        map_remote: vec![MapRemoteRule {
            target_scheme: " HTTP:// ".into(), target_host: " 127.0.0.1 ".into(), target_port: Some(8080),
            ..remote_rule(" https://prod.example.com/api/* ", "127.0.0.1")
        }],
    });

    assert_eq!(saved.map_local.len(), 1);
    assert!(saved.map_local[0].id.starts_with("map-local-"));
    assert_eq!(saved.map_local[0].name, "User API");
    assert_eq!(saved.map_local[0].method, "GET");
    assert!(saved.map_local[0].content_type.is_none());
    assert_eq!(saved.map_remote.len(), 1);
    assert!(saved.map_remote[0].id.starts_with("map-remote-"));
    assert_eq!(saved.map_remote[0].target_scheme, "http");
    assert_eq!(mgr.get(), saved);
}

#[test]
fn map_local_file_serves_body_headers_and_infers_mime() {
    let dir = tempfile::tempdir().expect("tmp");
    let json_file = dir.path().join("users.json");
    let wasm_file = dir.path().join("mod.wasm");
    std::fs::write(&json_file, br#"{"ok":true}"#).expect("write json");
    std::fs::write(&wasm_file, b"\0asm").expect("write wasm");

    let mgr = ProxyMapManager::default();
    mgr.replace(ProxyMapBundle {
        map_local: vec![
            MapLocalRule {
                status_code: Some(202), method: "GET".into(),
                headers: vec![KeyValueItem { key: "X-From".into(), value: "local".into(), enabled: true }],
                ..local_rule("https://api.example.com/v1/users*", &json_file)
            },
            MapLocalRule {
                content_type: Some("application/custom".into()),
                ..local_rule("https://cdn.example.com/mod.wasm", &wasm_file)
            },
        ],
        map_remote: vec![],
    });

    assert!(mgr.match_local("https://api.example.com/v1/users", "POST").is_none());
    let matched = mgr.match_local("https://api.example.com/v1/users?page=1", "GET").expect("match json");
    assert_eq!(matched.status, 202);
    assert_eq!(matched.content_type, "application/json; charset=utf-8");
    assert_eq!(matched.body, br#"{"ok":true}"#);
    assert!(matched.headers.iter().any(|(k, v)| k == "X-From" && v == "local"));
    assert!(matched.headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("content-type")));

    let custom = mgr.match_local("https://cdn.example.com/mod.wasm", "GET").expect("match wasm");
    assert_eq!(custom.content_type, "application/custom");
    assert_eq!(infer_content_type(&wasm_file), "application/wasm");
    assert_eq!(infer_content_type(Path::new("a.svg")), "image/svg+xml");
    assert_eq!(infer_content_type(Path::new("a.css")), "text/css; charset=utf-8");
    assert_eq!(infer_content_type(Path::new("a.js")), "application/javascript; charset=utf-8");
}

#[test]
fn map_local_directory_joins_subpath_falls_back_to_index_and_blocks_traversal() {
    let outer = tempfile::tempdir().expect("outer");
    std::fs::write(outer.path().join("secret.txt"), b"TOP-SECRET").expect("write secret");
    let webroot = outer.path().join("public");
    let js_dir = webroot.join("js");
    std::fs::create_dir_all(&js_dir).expect("mkdir");
    std::fs::write(webroot.join("index.html"), b"<h1>Index</h1>").expect("write index");
    std::fs::write(js_dir.join("app.js"), b"console.log(1);").expect("write app.js");

    let mgr = ProxyMapManager::default();
    mgr.replace(ProxyMapBundle {
        map_local: vec![local_rule("https://cdn.example.com/assets/*", &webroot)],
        map_remote: vec![],
    });

    let js = mgr.match_local("https://cdn.example.com/assets/js/app.js?v=3", "GET").expect("js");
    assert_eq!(js.content_type, "application/javascript; charset=utf-8");
    assert_eq!(js.body, b"console.log(1);");

    let idx = mgr.match_local("https://cdn.example.com/assets/", "GET").expect("index");
    assert_eq!(idx.content_type, "text/html; charset=utf-8");
    assert_eq!(idx.body, b"<h1>Index</h1>");

    let spa = mgr.match_local("https://cdn.example.com/assets/dashboard/home", "GET").expect("spa");
    assert_eq!(spa.body, b"<h1>Index</h1>");

    assert!(mgr.match_local("https://cdn.example.com/assets/../secret.txt", "GET").is_none());
    assert!(mgr.match_local("https://cdn.example.com/assets/%2e%2e/secret.txt", "GET").is_none());
    assert!(mgr.match_local("https://cdn.example.com/assets/js/../../secret.txt", "GET").is_none());
    assert!(mgr.match_local("https://cdn.example.com/assets/..\\secret.txt", "GET").is_none());
}

#[test]
fn map_remote_rewrites_scheme_host_port_path_prefix_and_query() {
    let mgr = ProxyMapManager::default();
    mgr.replace(ProxyMapBundle {
        map_local: vec![],
        map_remote: vec![
            MapRemoteRule {
                id: "r1".into(), name: "Prod to Local".into(), target_scheme: "http".into(),
                target_host: "127.0.0.1".into(), target_port: Some(8080),
                target_path_prefix: "/mock/v2".into(), preserve_query: true,
                ..remote_rule("https://prod.example.com/api/v1/*", "127.0.0.1")
            },
            MapRemoteRule {
                id: "r2".into(), name: "Drop Query".into(), method: "POST".into(),
                target_scheme: "https".into(), target_host: "staging.example.com".into(),
                target_port: None, target_path_prefix: String::new(), preserve_query: false,
                ..remote_rule("https://prod.example.com/hooks/*", "staging.example.com")
            },
        ],
    });

    let rw1 = mgr.rewrite_remote("https://prod.example.com/api/v1/users/42?role=admin&active=1", "GET").expect("rw1");
    assert_eq!(rw1.rule_id, "r1");
    assert_eq!(rw1.target_url, "http://127.0.0.1:8080/mock/v2/users/42?role=admin&active=1");

    assert!(mgr.rewrite_remote("https://prod.example.com/hooks/pay?sig=abc", "GET").is_none());
    let rw2 = mgr.rewrite_remote("https://prod.example.com/hooks/pay?sig=abc", "POST").expect("rw2");
    assert_eq!(rw2.rule_id, "r2");
    assert_eq!(rw2.target_url, "https://staging.example.com/hooks/pay");
}

#[test]
fn preview_prefers_map_local_then_map_remote_then_unmatched() {
    let dir = tempfile::tempdir().expect("tmp");
    let file = dir.path().join("health.json");
    std::fs::write(&file, b"{\"status\":\"ok\"}").expect("write");

    let bundle = ProxyMapBundle {
        map_local: vec![MapLocalRule {
            id: "loc-1".into(), name: "Local Health".into(),
            ..local_rule("https://api.example.com/health*", &file)
        }],
        map_remote: vec![MapRemoteRule {
            id: "rem-1".into(), name: "All to Localhost".into(),
            target_scheme: "http".into(), target_port: Some(3000),
            ..remote_rule("https://api.example.com/*", "localhost")
        }],
    };

    let p_local = preview_bundle(&bundle, "https://api.example.com/health", "GET");
    assert!(p_local.matched);
    assert_eq!(p_local.kind.as_deref(), Some("map_local"));
    assert_eq!(p_local.rule_id.as_deref(), Some("loc-1"));
    assert_eq!(p_local.status_code, Some(200));

    let p_remote = preview_bundle(&bundle, "https://api.example.com/orders?limit=5", "GET");
    assert!(p_remote.matched);
    assert_eq!(p_remote.kind.as_deref(), Some("map_remote"));
    assert_eq!(p_remote.target.as_deref(), Some("http://localhost:3000/orders?limit=5"));

    let p_none = preview_bundle(&bundle, "https://other.example.net/items", "GET");
    assert!(!p_none.matched);
    assert!(p_none.kind.is_none());
}
