use super::*;
use crate::models::BodyConfig;

fn sample_request(id: &str, name: &str, method: &str, url: &str) -> HttpRequestSpec {
    HttpRequestSpec {
        id: id.into(),
        name: name.into(),
        method: method.into(),
        url: url.into(),
        path_params: vec![],
        params: vec![],
        headers: vec![KeyValueItem { key: "Accept".into(), value: "application/json".into(), enabled: true }],
        auth: AuthConfig::None,
        body: BodyConfig::None,
        assertions: vec![],
        extractors: vec![],
        examples: vec![],
        timeout_ms: 15_000,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: true,
        description: "Sample".into(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    }
}

#[test]
fn round_trips_collection_and_environments_deterministically() {
    let dir = tempfile::tempdir().expect("tempdir");
    let col = CollectionFile {
        id: "col-1".into(),
        name: "Core API".into(),
        file_name: "core.yaml".into(),
        description: "Main endpoints".into(),
        auth: AuthConfig::None,
        headers: vec![KeyValueItem { key: "X-App".into(), value: "apiforge".into(), enabled: true }],
        requests: vec![
            sample_request("r2", "Users / List Users", "GET", "https://api.example.com/users"),
            sample_request("r1", "Auth / Login", "POST", "https://api.example.com/login"),
        ],
    };
    let envs = EnvironmentsFile {
        active_id: "prod".into(),
        profiles: vec![EnvironmentProfile {
            id: "prod".into(),
            name: "Production".into(),
            variables: vec![EnvVariable { key: "baseUrl".into(), value: "https://api.example.com".into(), secret: false, enabled: true }],
        }],
        globals: vec![EnvVariable { key: "version".into(), value: "v1".into(), secret: false, enabled: true }],
    };

    let col_json = serde_json::to_string(&col).expect("col json");
    let env_json = serde_json::to_string(&envs).expect("env json");
    let report = export_git_text_workspace(dir.path(), &col_json, &env_json).expect("export");
    assert_eq!(report.collection_file, "collection.yaml");
    assert_eq!(report.request_files, vec![
        "requests/auth/login.apiforge.yaml",
        "requests/users/list-users.apiforge.yaml",
    ]);
    assert_eq!(report.total_files, 5);

    let imported = import_git_text_workspace(dir.path()).expect("import");
    assert!(imported.conflicts.is_empty());
    assert_eq!(imported.collection.name, "Core API");
    assert_eq!(imported.collection.requests.len(), 2);
    assert_eq!(imported.collection.requests[0].id, "r2");
    assert_eq!(imported.collection.requests[1].id, "r1");
    assert_eq!(imported.environments.active_id, "prod");
    assert_eq!(imported.environments.profiles.len(), 1);
    assert_eq!(imported.environments.globals.len(), 1);
}

#[test]
fn detects_git_conflict_markers_on_import() {
    let dir = tempfile::tempdir().expect("tempdir");
    let col = CollectionFile {
        id: "c1".into(), name: "Demo".into(), file_name: String::new(),
        description: String::new(), auth: AuthConfig::None, headers: vec![],
        requests: vec![sample_request("r1", "Ping", "GET", "https://example.com/ping")],
    };
    let report = export_git_text_workspace(dir.path(), &serde_json::to_string(&col).expect("json"), "").expect("export");
    let req_path = dir.path().join(&report.request_files[0]);
    let conflicted = "<<<<<<< HEAD\nfolder: default\n=======\nfolder: main\n>>>>>>> feature\n";
    std::fs::write(&req_path, conflicted).expect("write conflict");

    let imported = import_git_text_workspace(dir.path()).expect("import");
    assert!(imported.conflicts.iter().any(|c| c.marker == "<<<<<<<" && c.line == 1));
    assert!(imported.conflicts.iter().any(|c| c.marker == "=======" && c.line == 3));
    assert!(imported.conflicts.iter().any(|c| c.marker == ">>>>>>>" && c.line == 5));
}

#[test]
fn rejects_unsafe_path_segments() {
    assert!(validate_segment("..").is_err());
    assert!(validate_segment("../evil").is_err());
    assert!(validate_segment("a/b").is_err());
    assert!(validate_segment(r"a\b").is_err());
    assert!(validate_segment("C:drive").is_err());
    assert!(validate_segment("valid-name_1.yaml").is_ok());
}
