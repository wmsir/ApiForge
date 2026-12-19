use super::*;
use crate::mcp::client_rpc::parse_sse_json_rpc;

#[test]
fn auth_token_is_prefixed_256bit_hex_and_unique() {
    let t1 = generate_auth_token();
    let t2 = generate_auth_token();
    assert!(t1.starts_with("af_mcp_"));
    assert_eq!(t1.len(), "af_mcp_".len() + 64);
    assert!(t1["af_mcp_".len()..].chars().all(|c| c.is_ascii_hexdigit()));
    assert_ne!(t1, t2);
}

#[test]
fn constant_time_eq_checks_exact_bytes() {
    assert!(constant_time_eq(b"af_mcp_secret_123", b"af_mcp_secret_123"));
    assert!(!constant_time_eq(b"af_mcp_secret_123", b"af_mcp_secret_124"));
    assert!(!constant_time_eq(b"short", b"longer_slice"));
    assert!(constant_time_eq(b"", b""));
}

#[test]
fn host_header_blocks_dns_rebinding() {
    assert!(validate_host_header("127.0.0.1:9199", 9199));
    assert!(validate_host_header("localhost:9199", 9199));
    assert!(validate_host_header("[::1]:9199", 9199));
    assert!(validate_host_header("localhost", 80));
    assert!(!validate_host_header("localhost", 9199));
    assert!(!validate_host_header("127.0.0.1:9999", 9199));
    assert!(!validate_host_header("evil.com:9199", 9199));
    assert!(!validate_host_header("127.0.0.1.evil.com:9199", 9199));
    assert!(!validate_host_header("", 9199));
}

#[test]
fn origin_header_allows_only_local_and_app_origins() {
    assert!(validate_origin_header(None));
    assert!(validate_origin_header(Some("http://localhost")));
    assert!(validate_origin_header(Some("http://localhost:5173")));
    assert!(validate_origin_header(Some("http://127.0.0.1:1420")));
    assert!(validate_origin_header(Some("http://[::1]:5173")));
    assert!(validate_origin_header(Some("tauri://localhost")));
    assert!(validate_origin_header(Some("http://tauri.localhost")));
    assert!(validate_origin_header(Some("https://tauri.localhost")));

    assert!(!validate_origin_header(Some("https://evil.com")));
    assert!(!validate_origin_header(Some("http://localhost.evil.com")));
    assert!(!validate_origin_header(Some("http://127.0.0.1.attacker.test:9199")));
    assert!(!validate_origin_header(Some("null")));
    assert!(!validate_origin_header(Some("http://localhost/path")));
    assert!(!validate_origin_header(Some("https://localhost:5173")));
}

#[test]
fn ssrf_guard_blocks_cloud_metadata_and_enforces_allowlist() {
    let blocked = [
        "http://169.254.169.254/latest/meta-data/",
        "http://169.254.170.2/v2/credentials",
        "http://100.100.100.200/latest/meta-data/",
        "http://[fd00:ec2::254]/latest/meta-data/",
        "http://[fe80::1]/",
        "http://[::ffff:169.254.169.254]/latest/meta-data/",
        "http://[64:ff9b::a9fe:a9fe]/latest/meta-data/",
        "http://[64:ff9b:1::1]/",
        "http://[2002:a9fe:a9fe::1]/",
        "http://[2001:0000::1]/",
        "http://metadata.google.internal/computeMetadata/v1/",
        "https://metadata.goog/computeMetadata/v1/",
        "http://metadata.azure.com/metadata/instance",
        "http://metadata.tencentyun.com/latest/meta-data/",
        "file:///etc/passwd",
        "ftp://127.0.0.1/file",
    ];
    for url in blocked {
        assert!(
            validate_execute_target_url(url, &[], true).is_err(),
            "expected SSRF block for {url}"
        );
    }

    // Blocked internal local service ports (self-SSRF / capture proxy pivot)
    assert!(validate_execute_target_url_with_ports("http://127.0.0.1:9199/mcp", &[], true, &[9199, 8899]).is_err());
    assert!(validate_execute_target_url_with_ports("http://localhost:8899/latest", &[], true, &[9199, 8899]).is_err());
    assert!(validate_execute_target_url_with_ports("http://[::1]:9199/mcp", &[], true, &[9199, 8899]).is_err());
    assert!(validate_execute_target_url_with_ports("http://127.0.0.1:9099/api/health", &[], true, &[9199, 8899]).is_ok());

    assert!(validate_execute_target_url("http://127.0.0.1:9099/api/health", &[], true).is_ok());
    let allow = vec!["127.0.0.1".to_string(), "*.local".to_string()];
    assert!(validate_execute_target_url("http://127.0.0.1:9099/ping", &allow, true).is_ok());
    assert!(validate_execute_target_url("http://api.dev.local/v1", &allow, true).is_ok());
    assert!(validate_execute_target_url("https://example.com/v1", &allow, true).is_err());
    assert!(validate_execute_target_url("http://mylocal/v1", &allow, true).is_err());
}

#[test]
fn rate_limiter_enforces_sliding_window() {
    let limiter = SlidingWindowRateLimiter::new(10);
    for _ in 0..10 {
        assert!(limiter.allow());
    }
    assert!(!limiter.allow());
}

#[test]
fn utf8_truncation_preserves_multibyte_boundaries() {
    let text = "棱镜接口ApiForge🚀测试";
    let (cut, truncated) = truncate_utf8_bytes(text, 7);
    assert!(truncated);
    assert!(cut.len() <= 7);
    assert_eq!(cut, "棱镜");
    let (full, not_cut) = truncate_utf8_bytes(text, 256);
    assert!(!not_cut);
    assert_eq!(full, text);
}

#[test]
fn sse_parser_extracts_matching_json_rpc_event() {
    let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\nevent: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{\"ok\":true}}\n\n";
    let parsed = parse_sse_json_rpc(sse, Some(7)).expect("parse SSE");
    assert_eq!(parsed["id"], 7);
    assert_eq!(parsed["result"]["ok"], true);
}
