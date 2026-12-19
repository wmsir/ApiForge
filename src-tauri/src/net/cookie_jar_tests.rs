use super::*;

fn url(s: &str) -> url::Url {
    url::Url::parse(s).expect("valid url")
}

#[test]
fn parses_set_cookie_attributes_and_enforces_domain_matching() {
    let now = 1_700_000_000_000u64;
    let req_url = url("https://api.example.com/v1/auth/login");
    let (stored, resp) = parse_set_cookie_header(
        "sid=abc=123; Domain=.example.com; Path=/v1; Max-Age=3600; HttpOnly; Secure; SameSite=Lax",
        &req_url,
        now,
    )
    .expect("valid cookie");

    assert_eq!(stored.name, "sid");
    assert_eq!(stored.value, "abc=123");
    assert_eq!(stored.domain, "example.com");
    assert_eq!(stored.path, "/v1");
    assert_eq!(stored.expires_at_ms, Some(now + 3_600_000));
    assert!(stored.http_only);
    assert!(stored.secure);
    assert_eq!(stored.same_site, "Lax");
    assert_eq!(resp.name, "sid");
    assert_eq!(resp.domain, "example.com");

    // Cross-domain cookie tossing must be rejected
    let evil = parse_set_cookie_header("x=1; Domain=bank.com", &req_url, now);
    assert!(evil.is_none());
}

#[test]
fn never_sends_secure_cookies_over_http_and_matches_subdomain_and_path() {
    let jar = CookieJar::default();
    let now = 1_700_000_000_000u64;
    let login_url = url("https://api.example.com/v1/login");
    let headers = vec![
        KeyValueItem {
            key: "Set-Cookie".into(),
            value: "sec_tok=secret1; Domain=example.com; Path=/v1; Secure; HttpOnly".into(),
            enabled: true,
        },
        KeyValueItem {
            key: "Set-Cookie".into(),
            value: "pub_id=hello; Domain=example.com; Path=/".into(),
            enabled: true,
        },
    ];
    let parsed = jar.capture_from_headers(&login_url, &headers, now);
    assert_eq!(parsed.len(), 2);

    // Over HTTPS on subdomain + matching path: both cookies sent, longest path first
    let https_hdr = jar
        .cookie_header_for_url(&url("https://sub.example.com/v1/items"), now + 1000)
        .expect("https cookies");
    assert_eq!(https_hdr, "sec_tok=secret1; pub_id=hello");

    // Over plain HTTP: Secure cookie MUST NOT be sent!
    let http_hdr = jar
        .cookie_header_for_url(&url("http://sub.example.com/v1/items"), now + 1000)
        .expect("http cookies");
    assert_eq!(http_hdr, "pub_id=hello");
    assert!(!http_hdr.contains("sec_tok"));

    // Non-matching path /v10 must NOT match /v1
    let other_path = jar
        .cookie_header_for_url(&url("https://sub.example.com/v10/items"), now + 1000)
        .expect("root cookie only");
    assert_eq!(other_path, "pub_id=hello");

    // Unrelated domain receives nothing
    assert!(jar
        .cookie_header_for_url(&url("https://notexample.com/v1/items"), now + 1000)
        .is_none());
}

#[test]
fn max_age_zero_and_past_expires_delete_cookies() {
    let jar = CookieJar::default();
    let now = 1_700_000_000_000u64;
    let u = url("https://api.example.com/app");
    jar.capture_from_headers(
        &u,
        &[
            KeyValueItem {
                key: "Set-Cookie".into(),
                value: "a=1; Path=/".into(),
                enabled: true,
            },
            KeyValueItem {
                key: "Set-Cookie".into(),
                value: "b=2; Path=/".into(),
                enabled: true,
            },
        ],
        now,
    );
    assert_eq!(jar.list().len(), 2);

    // Delete 'a' via Max-Age=0, 'b' via past Expires
    jar.capture_from_headers(
        &u,
        &[
            KeyValueItem {
                key: "Set-Cookie".into(),
                value: "a=; Path=/; Max-Age=0".into(),
                enabled: true,
            },
            KeyValueItem {
                key: "Set-Cookie".into(),
                value: "b=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT".into(),
                enabled: true,
            },
        ],
        now + 500,
    );
    assert!(jar.cookie_header_for_url(&u, now + 1000).is_none());
    assert!(jar.list().is_empty());
}

#[test]
fn enforces_cookie_count_and_value_size_caps_and_crud() {
    let jar = CookieJar::default();
    let oversized = StoredCookie {
        id: String::new(),
        name: "huge".into(),
        value: "x".repeat(MAX_COOKIE_VALUE_BYTES + 1),
        domain: "example.com".into(),
        path: "/".into(),
        expires_at_ms: None,
        http_only: false,
        secure: false,
        same_site: String::new(),
    };
    assert!(jar.upsert(oversized).is_err());

    for i in 0..(MAX_COOKIES + 20) {
        jar.upsert(StoredCookie {
            id: String::new(),
            name: format!("c{i}"),
            value: "v".into(),
            domain: "cap.test".into(),
            path: "/".into(),
            expires_at_ms: None,
            http_only: false,
            secure: false,
            same_site: String::new(),
        })
        .expect("upsert");
    }
    let listed = jar.list();
    assert_eq!(listed.len(), MAX_COOKIES);
    assert!(jar.delete(&listed[0].id));
    assert_eq!(jar.list().len(), MAX_COOKIES - 1);
    jar.clear();
    assert!(jar.list().is_empty());
}

#[test]
fn parses_http_dates_across_formats() {
    let ts = parse_http_date_ms("Wed, 21 Oct 2015 07:28:00 GMT").expect("rfc1123");
    assert_eq!(ts, 1_445_412_480_000);
    let epoch = parse_http_date_ms("Thu, 01-Jan-1970 00:00:00 GMT").expect("rfc850");
    assert_eq!(epoch, 0);
}

#[test]
fn handles_multibyte_utf8_expires_without_panicking_and_blocks_supercookies() {
    let now = 1_700_000_000_000u64;
    let https_url = url("https://evil.com/login");
    let http_url = url("http://evil.com/login");

    // Multi-byte UTF-8 in Expires MUST NOT panic
    let parsed = parse_set_cookie_header("a=1; Expires=a中", &https_url, now).expect("parsed");
    assert_eq!(parsed.0.expires_at_ms, None);

    // Single-label TLD supercookie MUST be rejected
    assert!(parse_set_cookie_header("a=1; Domain=.com", &https_url, now).is_none());

    // Plain HTTP MUST NOT set Secure cookie or overwrite an existing Secure cookie
    assert!(parse_set_cookie_header("sec=1; Secure", &http_url, now).is_none());

    let jar = CookieJar::default();
    jar.capture_from_headers(
        &https_url,
        &[KeyValueItem {
            key: "Set-Cookie".into(),
            value: "sid=real-https; Path=/; Secure".into(),
            enabled: true,
        }],
        now,
    );
    jar.capture_from_headers(
        &http_url,
        &[KeyValueItem {
            key: "Set-Cookie".into(),
            value: "sid=evil-http; Path=/".into(),
            enabled: true,
        }],
        now + 100,
    );
    let hdr = jar.cookie_header_for_url(&https_url, now + 200).expect("https cookie");
    assert_eq!(hdr, "sid=real-https");

    // Non-ASCII & control characters are stripped so Cookie HeaderValue never fails
    let (sanitized, _) =
        parse_set_cookie_header("tok\r\n=val\u{0000}中ok", &https_url, now).expect("sanitized");
    assert_eq!(sanitized.name, "tok");
    assert_eq!(sanitized.value, "valok");
}
