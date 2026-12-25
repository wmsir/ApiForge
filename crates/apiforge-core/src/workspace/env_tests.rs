use super::*;
use crate::models::{AuthConfig, BodyConfig, HttpRequestSpec, KeyValueItem};

#[test]
fn interpolates_variables_and_preserves_unknown() {
    let vars = vec![
        EnvVariable {
            key: "baseUrl".into(),
            value: "https://api.example.com".into(),
            secret: false,
            enabled: true,
        },
        EnvVariable {
            key: "token".into(),
            value: "sk-live-9999".into(),
            secret: true,
            enabled: true,
        },
        EnvVariable {
            key: "disabledVar".into(),
            value: "nope".into(),
            secret: false,
            enabled: false,
        },
    ];
    assert_eq!(
        interpolate_text("{{ baseUrl }}/v1/users?k={{unknown}}&d={{disabledVar}}", &vars),
        "https://api.example.com/v1/users?k={{unknown}}&d={{disabledVar}}"
    );
    let leaked = "Authorization: Bearer sk-live-9999";
    assert_eq!(
        redact_secrets_in_text(leaked, &vars),
        format!("Authorization: Bearer {SECRET_MASK}")
    );
    let exported = redact_env_for_export(&vars);
    assert_eq!(exported[1].value, SECRET_MASK);
    assert_eq!(exported[0].value, "https://api.example.com");
}

#[test]
fn resolves_all_dynamic_builtin_variables_freshly() {
    let u1 = interpolate_text("{{$uuid}}", &[]);
    let u2 = interpolate_text("{{$guid}}", &[]);
    assert_eq!(u1.len(), 36);
    assert_eq!(u2.len(), 36);
    assert_ne!(u1, u2);

    let ts: u64 = interpolate_text("{{$timestamp}}", &[]).parse().expect("ts");
    let ts_ms: u128 = interpolate_text("{{$timestampMs}}", &[]).parse().expect("ts_ms");
    assert!(ts > 1_700_000_000);
    assert!(ts_ms >= u128::from(ts) * 1000);

    let iso = interpolate_text("{{$isoTimestamp}}", &[]);
    assert_eq!(iso.len(), 20);
    assert!(iso.ends_with('Z'));
    assert_eq!(&iso[10..11], "T");

    let rint: u32 = interpolate_text("{{$randomInt}}", &[]).parse().expect("rint");
    assert!((1000..=999_999).contains(&rint));

    let rstr = interpolate_text("{{$randomString}}", &[]);
    assert_eq!(rstr.len(), 12);
    assert!(rstr.chars().all(|c| c.is_ascii_alphanumeric()));

    let rhex = interpolate_text("{{$randomHex}}", &[]);
    assert_eq!(rhex.len(), 16);
    assert!(rhex.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));

    let email = interpolate_text("{{$randomEmail}}", &[]);
    assert!(email.starts_with("user_"));
    assert!(email.ends_with("@example.test"));

    assert_eq!(interpolate_text("{{$unknownToken}}", &[]), "{{$unknownToken}}");
}

#[test]
fn detects_static_vs_dynamic_requests_accurately() {
    let mut spec = HttpRequestSpec {
        id: "r1".into(),
        name: "Static".into(),
        method: "GET".into(),
        url: "{{baseUrl}}/items/:id".into(),
        path_params: vec![KeyValueItem { key: "id".into(), value: "{{itemId}}".into(), enabled: true }],
        params: vec![KeyValueItem { key: "k".into(), value: "{{token}}".into(), enabled: true }],
        headers: vec![KeyValueItem { key: "X-Skip".into(), value: "{{$uuid}}".into(), enabled: false }],
        auth: AuthConfig::Bearer { token: "{{apiToken}}".into() },
        body: BodyConfig::Json { content: r#"{"env":"{{env}}"}"#.into() },
        assertions: vec![],
        extractors: vec![],
        examples: vec![],
        timeout_ms: 5_000,
        follow_redirects: true,
        verify_tls: true,
        use_cookie_jar: true,
        description: String::new(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    };
    assert!(!request_has_dynamic_vars(&spec));

    spec.path_params[0].value = "{{$randomInt}}".into();
    assert!(request_has_dynamic_vars(&spec));
    spec.path_params[0].value = "42".into();

    spec.headers[0].enabled = true;
    assert!(request_has_dynamic_vars(&spec));

    spec.headers[0].enabled = false;
    spec.body = BodyConfig::Multipart {
        fields: vec![MultipartField {
            key: "tag".into(),
            value: "{{$uuid}}".into(),
            field_type: "text".into(),
            content_type: String::new(),
            enabled: true,
        }],
    };
    assert!(request_has_dynamic_vars(&spec));

    spec.body = BodyConfig::None;
    spec.url = "{{baseUrl}}/items?nonce={{ $uuid }}".into();
    assert!(request_has_dynamic_vars(&spec));
}
