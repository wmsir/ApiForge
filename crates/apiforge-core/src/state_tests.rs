use super::*;

#[test]
fn default_workspace_is_not_inside_temp_dir() {
    let temp = std::env::temp_dir();
    let fallback = default_workspace_dir(None);
    assert!(
        !fallback.starts_with(&temp),
        "default workspace must never live in temp_dir: {}",
        fallback.display()
    );
    assert_eq!(fallback.file_name().and_then(|n| n.to_str()), Some("workspace"));

    let state = AppState::new(None);
    let root = state.workspace_root();
    assert!(
        !root.starts_with(&temp),
        "AppState::workspace_root must never live in temp_dir: {}",
        root.display()
    );
}

#[test]
fn migrates_legacy_temp_workspace_only_when_persistent_target_is_empty() {
    let legacy = tempfile::tempdir().expect("legacy tmp");
    let target = tempfile::tempdir().expect("target tmp");
    let persistent_ws = target.path().join("workspace");

    std::fs::create_dir_all(legacy.path().join("collections")).expect("mkdir collections");
    std::fs::write(
        legacy.path().join("collections").join("users.yaml"),
        "id: users\nname: Users\n",
    )
    .expect("write collection");
    std::fs::write(legacy.path().join("environments.yaml"), "activeId: dev\n")
        .expect("write env");

    assert!(migrate_legacy_workspace_if_needed(&persistent_ws, legacy.path()));
    assert_eq!(
        std::fs::read_to_string(persistent_ws.join("collections").join("users.yaml")).expect("read"),
        "id: users\nname: Users\n"
    );
    assert_eq!(
        std::fs::read_to_string(persistent_ws.join("environments.yaml")).expect("read env"),
        "activeId: dev\n"
    );

    // Subsequent runs must NOT overwrite modified persistent files
    std::fs::write(
        persistent_ws.join("collections").join("users.yaml"),
        "id: users\nname: Updated\n",
    )
    .expect("update persistent");
    assert!(!migrate_legacy_workspace_if_needed(&persistent_ws, legacy.path()));
    assert_eq!(
        std::fs::read_to_string(persistent_ws.join("collections").join("users.yaml")).expect("read"),
        "id: users\nname: Updated\n"
    );
}

#[test]
fn app_state_replaces_legacy_temp_workspace_path_and_migrates_files() {
    let cfg_dir = tempfile::tempdir().expect("cfg");
    let data_dir = tempfile::tempdir().expect("data");
    let legacy_dir = tempfile::tempdir().expect("legacy");

    std::fs::create_dir_all(legacy_dir.path().join("collections")).expect("mkdir");
    std::fs::write(
        legacy_dir.path().join("collections").join("orders.yaml"),
        "id: orders\nname: Orders\n",
    )
    .expect("write legacy");

    let legacy_json = serde_json::json!({
        "theme": "dark",
        "locale": "en",
        "workspacePath": legacy_temp_workspace_dir().to_string_lossy(),
        "defaultTimeoutMs": 10000,
        "followRedirects": false,
        "proxyPort": 8899,
        "mockPort": 9099
    });
    std::fs::write(
        cfg_dir.path().join("settings.json"),
        serde_json::to_vec_pretty(&legacy_json).expect("json"),
    )
    .expect("write settings");

    let state = AppState::new_with_paths(
        Some(cfg_dir.path().to_path_buf()),
        Some(data_dir.path().to_path_buf()),
        Some(legacy_dir.path().to_path_buf()),
    );
    let expected = data_dir.path().join("workspace");
    assert_eq!(state.workspace_root(), expected);
    assert!(expected.join("collections").join("orders.yaml").is_file());
}

fn sample_history_entry(id: &str, url: &str) -> HistoryEntry {
    HistoryEntry {
        id: id.into(),
        timestamp_ms: 1_700_000_000_000,
        method: "GET".into(),
        url: url.into(),
        status: 200,
        duration_ms: 42,
        size_bytes: 128,
        request: crate::models::HttpRequestSpec {
            id: format!("req-{id}"),
            name: format!("Req {id}"),
            method: "GET".into(),
            url: url.into(),
            path_params: vec![],
            params: vec![],
            headers: vec![],
            auth: crate::models::AuthConfig::None,
            body: crate::models::BodyConfig::None,
            assertions: vec![],
            extractors: vec![],
            examples: vec![],
            timeout_ms: 15_000,
            follow_redirects: true,
            verify_tls: true,
            use_cookie_jar: true,
            description: String::new(),
            pre_request_script: String::new(),
            post_response_script: String::new(),
            status_tag: String::new(),
        },
    }
}

#[test]
fn history_persists_across_reload_caps_at_max_and_clears_cleanly() {
    let cfg_dir = tempfile::tempdir().expect("cfg");
    let data_dir = tempfile::tempdir().expect("data");

    let state = AppState::new_with_paths(
        Some(cfg_dir.path().to_path_buf()),
        Some(data_dir.path().to_path_buf()),
        None,
    );
    state.push_history(sample_history_entry("h1", "https://api.example.com/one"));
    state.push_history(sample_history_entry("h2", "https://api.example.com/two"));
    assert!(cfg_dir.path().join("history.json").is_file());

    let reloaded = AppState::new_with_paths(
        Some(cfg_dir.path().to_path_buf()),
        Some(data_dir.path().to_path_buf()),
        None,
    );
    let items = reloaded.list_history();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].id, "h2");
    assert_eq!(items[1].id, "h1");

    reloaded.clear_history();
    assert!(reloaded.list_history().is_empty());

    let after_clear = AppState::new_with_paths(
        Some(cfg_dir.path().to_path_buf()),
        Some(data_dir.path().to_path_buf()),
        None,
    );
    assert!(after_clear.list_history().is_empty());

    // Corrupt history.json is gracefully ignored.
    std::fs::write(cfg_dir.path().join("history.json"), "{not-valid-json").expect("corrupt");
    let after_corrupt = AppState::new_with_paths(
        Some(cfg_dir.path().to_path_buf()),
        Some(data_dir.path().to_path_buf()),
        None,
    );
    assert!(after_corrupt.list_history().is_empty());

    // Oversized history.json is capped at MAX_HISTORY on load.
    let many: Vec<HistoryEntry> = (0..(MAX_HISTORY + 15))
        .map(|i| sample_history_entry(&format!("id-{i}"), "https://api.example.com/bulk"))
        .collect();
    std::fs::write(
        cfg_dir.path().join("history.json"),
        serde_json::to_vec(&many).expect("serialize many"),
    )
    .expect("write many");
    let capped = AppState::new_with_paths(
        Some(cfg_dir.path().to_path_buf()),
        Some(data_dir.path().to_path_buf()),
        None,
    );
    assert_eq!(capped.list_history().len(), MAX_HISTORY);
    assert_eq!(capped.list_history()[0].id, "id-0");
}
