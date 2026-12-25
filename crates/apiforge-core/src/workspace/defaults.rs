use crate::models::{
    AssertionKind, AssertionRule, AuthConfig, BodyConfig, CollectionFile, EnvVariable,
    EnvironmentProfile, EnvironmentsFile, HttpRequestSpec, KeyValueItem,
};

pub fn default_environments() -> EnvironmentsFile {
    EnvironmentsFile {
        active_id: "dev".to_string(),
        globals: Vec::new(),
        profiles: vec![
            EnvironmentProfile {
                id: "dev".into(),
                name: "Dev".into(),
                variables: vec![
                    EnvVariable {
                        key: "baseUrl".into(),
                        value: "http://127.0.0.1:9099".into(),
                        secret: false,
                        enabled: true,
                    },
                    EnvVariable {
                        key: "apiToken".into(),
                        value: "af-dev-demo-token".into(),
                        secret: true,
                        enabled: true,
                    },
                ],
            },
            EnvironmentProfile {
                id: "staging".into(),
                name: "Staging".into(),
                variables: vec![
                    EnvVariable {
                        key: "baseUrl".into(),
                        value: "https://staging.example.com".into(),
                        secret: false,
                        enabled: true,
                    },
                    EnvVariable {
                        key: "apiToken".into(),
                        value: String::new(),
                        secret: true,
                        enabled: true,
                    },
                ],
            },
            EnvironmentProfile {
                id: "prod".into(),
                name: "Prod".into(),
                variables: vec![
                    EnvVariable {
                        key: "baseUrl".into(),
                        value: "https://api.example.com".into(),
                        secret: false,
                        enabled: true,
                    },
                    EnvVariable {
                        key: "apiToken".into(),
                        value: String::new(),
                        secret: true,
                        enabled: true,
                    },
                ],
            },
        ],
    }
}

pub fn default_collection() -> CollectionFile {
    CollectionFile {
        id: "starter-api".into(),
        name: "Starter API".into(),
        file_name: "starter-api.yaml".into(),
        description: "Git-friendly YAML collection for quick ApiForge verification.".into(),
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests: vec![
            HttpRequestSpec {
                id: "req-health".into(),
                name: "Health Check".into(),
                method: "GET".into(),
                url: "{{baseUrl}}/api/health".into(),
                path_params: vec![],
                params: vec![],
                headers: vec![KeyValueItem {
                    key: "Accept".into(),
                    value: "application/json".into(),
                    enabled: true,
                }],
                auth: AuthConfig::None,
                body: BodyConfig::None,
                assertions: vec![
                    AssertionRule {
                        id: "a1".into(),
                        kind: AssertionKind::StatusEquals,
                        target: String::new(),
                        expected: "200".into(),
                        enabled: true,
                    },
                    AssertionRule {
                        id: "a2".into(),
                        kind: AssertionKind::JsonFieldEquals,
                        target: "status".into(),
                        expected: "ok".into(),
                        enabled: true,
                    },
                ],
                extractors: vec![],
                examples: vec![],
                timeout_ms: 15_000,
                follow_redirects: true,
                verify_tls: true,
                use_cookie_jar: true,
                description: "Check service health status.".into(),
                pre_request_script: String::new(),
                post_response_script: String::new(),
                status_tag: "completed".into(),
            },
            HttpRequestSpec {
                id: "req-create-item".into(),
                name: "Create Resource".into(),
                method: "POST".into(),
                url: "{{baseUrl}}/api/items".into(),
                path_params: vec![],
                params: vec![],
                headers: vec![KeyValueItem {
                    key: "Content-Type".into(),
                    value: "application/json".into(),
                    enabled: true,
                }],
                auth: AuthConfig::Bearer {
                    token: "{{apiToken}}".into(),
                },
                body: BodyConfig::Json {
                    content: "{\n  \"name\": \"prism-probe\",\n  \"active\": true\n}".into(),
                },
                assertions: vec![AssertionRule {
                    id: "a3".into(),
                    kind: AssertionKind::DurationLt,
                    target: String::new(),
                    expected: "1000".into(),
                    enabled: true,
                }],
                extractors: vec![],
                examples: vec![],
                timeout_ms: 15_000,
                follow_redirects: true,
                verify_tls: true,
                use_cookie_jar: true,
                description: "Create a sample resource item.".into(),
                pre_request_script: String::new(),
                post_response_script: String::new(),
                status_tag: "developing".into(),
            },
        ],
    }
}
