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
