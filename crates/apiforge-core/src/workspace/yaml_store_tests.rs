use super::*;

#[test]
fn soft_trash_moves_collection_to_trash_dir_and_handles_collisions() {
    let dir = tempfile::tempdir().expect("tmp");
    let root = dir.path();
    ensure_workspace_dir(root).expect("init workspace");

    let sample = CollectionFile {
        id: "col-soft".into(),
        name: "Soft Trash Test".into(),
        file_name: "soft-test.yaml".into(),
        description: "Verify non-destructive soft trash".into(),
        auth: crate::models::AuthConfig::None,
        headers: Vec::new(),
        requests: vec![],
    };
    save_collection(root, &sample).expect("save first");
    let src = root.join(COLLECTIONS_DIR).join("soft-test.yaml");
    assert!(src.is_file());

    let moved1 = soft_trash_collection_file(root, &src).expect("soft trash 1");
    assert!(!src.exists(), "original collection path should be moved");
    assert!(moved1.is_file(), "moved file should exist in .trash");
    assert_eq!(
        moved1.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()),
        Some(".trash")
    );
    assert!(
        moved1
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with("-soft-test.yaml"))
    );

    // Re-create the same collection and soft-trash again; collision suffix guarantees uniqueness
    // even if both operations occur within the same millisecond.
    save_collection(root, &sample).expect("save second");
    let moved2 = soft_trash_collection_file(root, &src).expect("soft trash 2");
    assert!(moved1.is_file());
    assert!(moved2.is_file());
    assert_ne!(moved1, moved2, "collision suffix must prevent overwriting prior trashed file");

    // Verify collision path when exact timestamped target already exists.
    let preset_ts = 1_700_000_000_000u64;
    let trash_dir = root.join(".trash");
    std::fs::write(trash_dir.join(format!("{preset_ts}-dup.yaml")), "older").expect("write older");
    let dup_src = root.join(COLLECTIONS_DIR).join("dup.yaml");
    std::fs::write(&dup_src, "newer").expect("write newer");
    let moved3 = soft_trash_collection_file_at(root, &dup_src, preset_ts).expect("soft trash dup");
    assert_eq!(
        moved3.file_name().and_then(|n| n.to_str()),
        Some("1700000000000-1-dup.yaml")
    );
    assert_eq!(std::fs::read_to_string(&moved3).expect("read newer"), "newer");
    assert_eq!(
        std::fs::read_to_string(trash_dir.join(format!("{preset_ts}-dup.yaml"))).expect("read older"),
        "older"
    );
}
