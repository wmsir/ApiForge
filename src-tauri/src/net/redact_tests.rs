use super::*;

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
    for idx in 0..8 {
        assert_eq!(redacted[idx].value, REDACTED_VALUE, "header {idx} must be redacted");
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
