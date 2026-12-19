use super::*;
use crate::models::EnvVariable;

#[test]
fn parses_and_exports_curl_roundtrip() {
    let raw = r#"curl -X POST 'https://api.example.com/v1/chat?stream=false' \
        -H 'Content-Type: application/json' \
        -H 'Authorization: Bearer secret-123' \
        --data-raw '{"hello":"world"}'"#;
    let parsed = parse_curl(raw).expect("parse curl");
    assert_eq!(parsed.method, "POST");
    assert_eq!(parsed.url, "https://api.example.com/v1/chat");
    assert_eq!(parsed.params.len(), 1);
    assert_eq!(parsed.params[0].key, "stream");
    assert!(parsed.verify_tls);
    assert!(matches!(parsed.auth, AuthConfig::Bearer { ref token } if token == "secret-123"));
    assert!(matches!(parsed.body, BodyConfig::Json { ref content } if content.contains("hello")));

    let vars = vec![EnvVariable {
        key: "tok".into(),
        value: "secret-123".into(),
        secret: true,
        enabled: true,
    }];
    let masked = export_curl(&parsed, &vars, true);
    assert!(!masked.contains("secret-123"));
    assert!(masked.contains("POST"));
}

#[test]
fn parses_and_exports_multipart_and_insecure_flags() {
    let raw = r#"curl -k --form 'title=Prism' -F 'avatar=@/tmp/logo.png;type=image/png' https://selfsigned.local/upload"#;
    let parsed = parse_curl(raw).expect("parse multipart curl");
    assert_eq!(parsed.method, "POST");
    assert!(!parsed.verify_tls);
    match &parsed.body {
        BodyConfig::Multipart { fields } => {
            assert_eq!(fields.len(), 2);
            assert_eq!(fields[0].key, "title");
            assert_eq!(fields[0].value, "Prism");
            assert_eq!(fields[0].field_type, "text");
            assert_eq!(fields[1].key, "avatar");
            assert_eq!(fields[1].value, "/tmp/logo.png");
            assert_eq!(fields[1].field_type, "file");
            assert_eq!(fields[1].content_type, "image/png");
        }
        other => panic!("expected multipart body, got {other:?}"),
    }

    let exported = export_curl(&parsed, &[], false);
    assert!(exported.contains("-k"));
    assert!(exported.contains("-F 'title=Prism'"));
    assert!(exported.contains("-F 'avatar=@/tmp/logo.png;type=image/png'"));
}

#[test]
fn preserves_brace_path_params_extracts_them_and_encodes_apikey_query() {
    let raw = "curl 'https://api.example.com:8443/users/{userId}/posts/:postId?q=hello%20world'";
    let mut parsed = parse_curl(raw).expect("parse path params");
    assert_eq!(parsed.url, "https://api.example.com:8443/users/{userId}/posts/:postId");
    assert_eq!(parsed.path_params.len(), 2);
    assert_eq!(parsed.path_params[0].key, "userId");
    assert_eq!(parsed.path_params[1].key, "postId");
    assert_eq!(parsed.params[0].value, "hello world");

    parsed.path_params[0].value = "u42".into();
    parsed.path_params[1].value = "p9".into();
    parsed.auth = AuthConfig::ApiKey {
        key: "api_key".into(),
        value: "live-k-999".into(),
        in_location: "query".into(),
    };
    let raw_export = export_curl(&parsed, &[], false);
    assert!(raw_export.contains("/users/u42/posts/p9"));
    assert!(raw_export.contains("q=hello+world"));
    assert!(raw_export.contains("api_key=live-k-999"));

    let masked_export = export_curl(&parsed, &[], true);
    assert!(!masked_export.contains("live-k-999"));
}
