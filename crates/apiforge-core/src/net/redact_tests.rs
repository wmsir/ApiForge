use super::*;
use crate::models::{AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, MultipartField};

#[test]
fn redacts_sensitive_headers_only() {
    let headers = vec![
        KeyValueItem { key: "Authorization".into(), value: "Bearer topsecret".into(), enabled: true },
        KeyValueItem { key: "Proxy-Authorization".into(), value: "Basic xyz".into(), enabled: true },
        KeyValueItem { key: "Cookie".into(), value: "sid=12345".into(), enabled: true },
        KeyValueItem { key: "Set-Cookie".into(), value: "sid=12345".into(), enabled: true },
        KeyValueItem { key: "X-Api-Key".into(), value: "k-abc".into(), enabled: true },
        KeyValueItem { key: "Api-Key".into(), value: "k-def".into(), enabled: true },
        KeyValueItem { key: "X-Auth-Token".into(), value: "tok-1".into(), enabled: true },
        KeyValueItem { key: "X-Access-Token".into(), value: "tok-2".into(), enabled: true },
        KeyValueItem { key: "Content-Type".into(), value: "application/json".into(), enabled: true },
    ];
    let redacted = redact_headers(headers);
    for (idx, item) in redacted.iter().enumerate().take(8) {
        assert_eq!(item.value, REDACTED_VALUE, "header {idx} must be redacted");
    }
    assert_eq!(redacted[8].value, "application/json");
}

#[test]
fn redacts_secret_query_params_in_urls_and_preserves_safe_params() {
    let input = "https://api.example.com/v1/items?page=2&token=sec-tok&API_KEY=k-99&limit=20&sig=deadbeef&password=p1";
    let out = redact_url_query(input);
    assert!(out.contains("page=2"), "safe param preserved: {out}");
    assert!(out.contains("limit=20"), "safe param preserved: {out}");
    assert!(!out.contains("sec-tok"), "token must be redacted: {out}");
    assert!(!out.contains("k-99"), "api_key must be redacted: {out}");
    assert!(!out.contains("deadbeef"), "sig must be redacted: {out}");
    assert!(!out.contains("p1"), "password must be redacted: {out}");
    assert!(out.contains("token=[REDACTED]"), "expected redaction marker: {out}");

    let templated = "{{baseUrl}}/v1/items?access_token=live123&sort=asc#top";
    let templated_out = redact_url_query(templated);
    assert_eq!(
        templated_out,
        "{{baseUrl}}/v1/items?access_token=[REDACTED]&sort=asc#top"
    );

    let fallback_userinfo = "https://alice:pw99@{{host}}/v1?token=abc";
    let fu_out = redact_url_query(fallback_userinfo);
    assert!(!fu_out.contains("pw99"));
    assert!(!fu_out.contains("abc"));
    assert!(fu_out.contains("alice:[REDACTED]@{{host}}"));
}

#[test]
fn encodes_basic_auth_header() {
    assert_eq!(
        encode_basic_auth("Aladdin", "open sesame"),
        "Basic QWxhZGRpbjpvcGVuIHNlc2FtZQ=="
    );
}

#[test]
fn strips_crlf_from_headers() {
    assert_eq!(sanitize_header_name(" X-Test:\r\nEvil "), "X-TestEvil");
    assert_eq!(sanitize_header_value("ok\r\nSet-Cookie: bad=1"), "okSet-Cookie: bad=1");
}

#[test]
fn redacts_path_params_and_multipart_secrets_while_preserving_file_metadata() {
    let vars = vec![EnvVariable {
        key: "sec".into(),
        value: "top-secret-99".into(),
        secret: true,
        enabled: true,
    }];
    let req = HttpRequestSpec {
        id: "r1".into(),
        name: "Upload".into(),
        method: "POST".into(),
        url: "https://api.test/users/:token".into(),
        path_params: vec![
            KeyValueItem { key: "token".into(), value: "secret-path-tok".into(), enabled: true },
            KeyValueItem { key: "id".into(), value: "42".into(), enabled: true },
        ],
        params: vec![],
        headers: vec![],
        auth: AuthConfig::None,
        body: BodyConfig::Multipart {
            fields: vec![
                MultipartField {
                    key: "password".into(),
                    value: "my-pass".into(),
                    field_type: "text".into(),
                    content_type: String::new(),
                    enabled: true,
                },
                MultipartField {
                    key: "note".into(),
                    value: "contains top-secret-99".into(),
                    field_type: "text".into(),
                    content_type: String::new(),
                    enabled: true,
                },
                MultipartField {
                    key: "avatar".into(),
                    value: "/tmp/avatar.png".into(),
                    field_type: "file".into(),
                    content_type: "image/png".into(),
                    enabled: true,
                },
            ],
        },
        assertions: vec![],
        extractors: vec![],
        examples: vec![],
        timeout_ms: 5_000,
        follow_redirects: true,
        verify_tls: false,
        use_cookie_jar: false,
        description: "uses top-secret-99".into(),
        pre_request_script: String::new(),
        post_response_script: String::new(),
        status_tag: String::new(),
    };

    let safe = redact_request_for_history(&req, &vars);
    assert_eq!(safe.path_params[0].value, REDACTED_VALUE);
    assert_eq!(safe.path_params[1].value, "42");
    assert!(!safe.verify_tls);
    assert!(!safe.use_cookie_jar);
    assert!(!safe.description.contains("top-secret-99"));
    match safe.body {
        BodyConfig::Multipart { fields } => {
            assert_eq!(fields[0].value, REDACTED_VALUE);
            assert!(!fields[1].value.contains("top-secret-99"));
            assert_eq!(fields[2].value, "/tmp/avatar.png");
            assert_eq!(fields[2].content_type, "image/png");
        }
        other => panic!("expected multipart, got {other:?}"),
    }
}
