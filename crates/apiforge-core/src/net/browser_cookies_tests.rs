use super::*;

#[test]
fn parses_netscape_cookies_with_http_only_and_domain_filter() {
    let raw = "\
# Netscape HTTP Cookie File
.example.com\tTRUE\t/\tTRUE\t1893456000\tsession_id\tabc123
#HttpOnly_.api.example.com\tTRUE\t/v1\tTRUE\t0\tauth_token\tsec_xyz
.other.org\tTRUE\t/\tFALSE\t1893456000\tignored\t999
malformed_line_only_one_col
";
    let res = import_browser_cookies(BrowserCookieImportRequest {
        source: "netscape".into(),
        content: raw.into(),
        domain_filter: Some("example.com".into()),
        profile_path: None,
    })
    .expect("netscape import");

    assert!(res.ok);
    assert_eq!(res.imported_count, 2);
    assert_eq!(res.skipped_count, 2);
    assert_eq!(res.cookies[0].name, "session_id");
    assert_eq!(res.cookies[0].domain, "example.com");
    assert!(res.cookies[0].secure && !res.cookies[0].http_only);
    assert_eq!(res.cookies[0].expires_at_ms, Some(1_893_456_000_000));

    assert_eq!(res.cookies[1].name, "auth_token");
    assert_eq!(res.cookies[1].domain, "api.example.com");
    assert_eq!(res.cookies[1].path, "/v1");
    assert!(res.cookies[1].http_only && res.cookies[1].secure);
    assert_eq!(res.cookies[1].expires_at_ms, None);
}

#[test]
fn parses_chromium_editthiscookie_json_and_deduplicates() {
    let raw = r#"[
        {
            "name": "csrf",
            "value": "old",
            "domain": ".shop.example.com",
            "path": "/",
            "secure": true,
            "httpOnly": false,
            "sameSite": "lax",
            "expirationDate": 1893456000.5
        },
        {
            "name": "csrf",
            "value": "fresh",
            "domain": "shop.example.com",
            "path": "/",
            "secure": true,
            "httpOnly": true,
            "sameSite": "no_restriction",
            "expirationDate": 1893456000
        },
        {
            "name": "temp",
            "value": "sess",
            "domain": "shop.example.com",
            "session": true,
            "expirationDate": 1893456000
        }
    ]"#;
    let res = import_browser_cookies(BrowserCookieImportRequest {
        source: "json".into(),
        content: raw.into(),
        domain_filter: None,
        profile_path: None,
    })
    .expect("json import");

    assert!(res.ok);
    assert_eq!(res.imported_count, 2);
    assert_eq!(res.cookies[0].value, "fresh");
    assert!(res.cookies[0].http_only);
    assert_eq!(res.cookies[0].same_site, "None");
    assert_eq!(res.cookies[1].name, "temp");
    assert_eq!(res.cookies[1].expires_at_ms, None);
}

#[test]
fn parses_raw_cookie_and_set_cookie_header_lines() {
    let raw = "\
Cookie: theme=dark; locale=en-US
Set-Cookie: sid=tok99; Domain=.api.demo.io; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=3600
";
    let res = import_browser_cookies(BrowserCookieImportRequest {
        source: "header".into(),
        content: raw.into(),
        domain_filter: Some("api.demo.io".into()),
        profile_path: None,
    })
    .expect("header import");

    assert!(res.ok);
    assert_eq!(res.imported_count, 3);
    let sid = res
        .cookies
        .iter()
        .find(|c| c.name == "sid")
        .expect("sid cookie");
    assert_eq!(sid.domain, "api.demo.io");
    assert_eq!(sid.path, "/api");
    assert!(sid.http_only && sid.secure);
    assert_eq!(sid.same_site, "Strict");
    assert!(sid.expires_at_ms.is_some());
}

#[test]
fn rejects_unsupported_source() {
    let err = import_browser_cookies(BrowserCookieImportRequest {
        source: "unknown_browser".into(),
        content: String::new(),
        domain_filter: None,
        profile_path: None,
    })
    .expect_err("unknown source must fail");
    assert!(err.to_string().contains("unsupported cookie import source"));
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
#[test]
fn reads_firefox_cookies_sqlite_via_temp_copy_with_domain_filter() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db_path = dir.path().join("cookies.sqlite");
    {
        let conn = rusqlite::Connection::open(&db_path).expect("open ff db");
        conn.execute_batch(
            r#"
            CREATE TABLE moz_cookies (
                id INTEGER PRIMARY KEY,
                name TEXT,
                value TEXT,
                host TEXT,
                path TEXT,
                expiry INTEGER,
                isSecure INTEGER,
                isHttpOnly INTEGER,
                sameSite INTEGER
            );
            INSERT INTO moz_cookies (name, value, host, path, expiry, isSecure, isHttpOnly, sameSite) VALUES
                ('ff_sid', 'v123', '.app.example.com', '/', 1893456000, 1, 1, 1),
                ('other', 'skip', '.unrelated.net', '/', 1893456000, 0, 0, 2);
            "#,
        )
        .expect("seed moz_cookies");
    }

    let res = import_browser_cookies(BrowserCookieImportRequest {
        source: "firefox_sqlite".into(),
        content: String::new(),
        domain_filter: Some("example.com".into()),
        profile_path: Some(dir.path().to_string_lossy().to_string()),
    })
    .expect("firefox sqlite import");

    assert!(res.ok);
    assert_eq!(res.imported_count, 1);
    assert_eq!(res.skipped_count, 1);
    let c = &res.cookies[0];
    assert_eq!(c.name, "ff_sid");
    assert_eq!(c.value, "v123");
    assert_eq!(c.domain, "app.example.com");
    assert!(c.secure && c.http_only);
    assert_eq!(c.same_site, "Lax");
    assert_eq!(c.expires_at_ms, Some(1_893_456_000_000));
}
