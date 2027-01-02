use super::*;
use crate::models::KeyValueItem;

fn kv(key: &str, value: &str) -> KeyValueItem {
    KeyValueItem {
        key: key.into(),
        value: value.into(),
        enabled: true,
    }
}

fn entry(
    url: &str,
    host: &str,
    protocol: &str,
    timestamp_ms: u64,
    request_headers: Vec<KeyValueItem>,
    response_headers: Vec<KeyValueItem>,
) -> ProxyTrafficEntry {
    ProxyTrafficEntry {
        id: "t1".into(),
        timestamp_ms,
        method: "GET".into(),
        url: url.into(),
        status: 200,
        duration_ms: 12,
        request_headers,
        response_headers,
        request_body_preview: String::new(),
        response_body_preview: String::new(),
        size_bytes: 0,
        protocol: protocol.into(),
        host: host.into(),
        content_type: "application/json".into(),
        tags: Vec::new(),
        process_name: String::new(),
        ws_frames: Vec::new(),
    }
}

#[test]
fn extracts_set_cookie_and_request_cookie_headers_with_dedup() {
    let ts = 1_750_000_000_000u64;
    let e1 = entry(
        "https://api.example.com/v1/login",
        "api.example.com",
        "https",
        ts,
        vec![kv("Cookie", "sid=old_val; theme=dark")],
        vec![
            kv(
                "Set-Cookie",
                "sid=new_val; Path=/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax",
            ),
            kv("Set-Cookie", "scoped=abc; Path=/v1; Secure"),
            // Cross-domain tossing must be rejected by parse_set_cookie_header
            kv("Set-Cookie", "evil=1; Domain=bank.com; Path=/"),
        ],
    );
    let e2 = entry(
        "https://api.example.com/v1/profile",
        "api.example.com",
        "https",
        ts + 1000,
        vec![
            kv("Cookie", "sid=new_val; theme=light"),
            kv("Cookie", "[REDACTED]"),
        ],
        vec![],
    );

    let res = extract_cookies_from_traffic(&[e1, e2]);
    assert!(res.ok);
    assert_eq!(res.scanned_entries, 2);
    assert_eq!(res.extracted_count, 3);
    assert_eq!(res.cookies.len(), 3);

    let sid = res
        .cookies
        .iter()
        .find(|c| c.name == "sid" && c.path == "/")
        .expect("sid cookie");
    assert_eq!(sid.value, "new_val");
    assert_eq!(sid.domain, "api.example.com");
    assert!(sid.http_only);
    assert!(sid.secure);
    assert_eq!(sid.same_site, "Lax");
    assert_eq!(sid.expires_at_ms, Some(ts + 3_600_000));

    let theme = res
        .cookies
        .iter()
        .find(|c| c.name == "theme")
        .expect("theme cookie");
    assert_eq!(theme.value, "light");
    assert_eq!(theme.path, "/");

    let scoped = res
        .cookies
        .iter()
        .find(|c| c.name == "scoped")
        .expect("scoped cookie");
    assert_eq!(scoped.path, "/v1");
    assert_eq!(scoped.value, "abc");
    assert!(!res.cookies.iter().any(|c| c.name == "evil"));
}

#[test]
fn handles_relative_url_fallback_deletions_and_empty_input() {
    let ts = 1_750_000_000_000u64;
    let e1 = entry(
        "/v1/session",
        "shop.example.org",
        "https",
        ts,
        vec![kv("Cookie", "cart=42")],
        vec![kv("Set-Cookie", "temp=1; Path=/")],
    );
    let e2 = entry(
        "https://shop.example.org/v1/logout",
        "shop.example.org",
        "https",
        ts + 500,
        vec![KeyValueItem {
            key: "Cookie".into(),
            value: "ignored=1".into(),
            enabled: false,
        }],
        vec![kv("Set-Cookie", "temp=; Path=/; Max-Age=0")],
    );

    let res = extract_cookies_from_traffic(&[e1, e2]);
    assert!(res.ok);
    assert_eq!(res.extracted_count, 1);
    assert_eq!(res.cookies[0].name, "cart");
    assert_eq!(res.cookies[0].domain, "shop.example.org");
    assert_eq!(res.cookies[0].value, "42");

    let empty = extract_cookies_from_traffic(&[]);
    assert!(empty.ok);
    assert_eq!(empty.scanned_entries, 0);
    assert_eq!(empty.extracted_count, 0);
    assert!(empty.cookies.is_empty());

    let serialized = serde_json::to_string(&empty).expect("serialize");
    assert!(serialized.contains("\"scannedEntries\":0"));
    assert!(serialized.contains("\"extractedCount\":0"));
}
