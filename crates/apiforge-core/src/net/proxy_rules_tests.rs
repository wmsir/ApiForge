use super::*;

fn kv(k: &str, v: &str) -> KeyValueItem {
    KeyValueItem {
        key: k.into(),
        value: v.into(),
        enabled: true,
    }
}

fn empty_rewrite(mode: RewriteMode) -> RewriteRule {
    RewriteRule {
        id: "rw-1".into(),
        name: "test".into(),
        enabled: true,
        url_pattern: "*api.example.com*".into(),
        method: String::new(),
        mode,
        target_url: String::new(),
        status_override: None,
        set_headers: vec![],
        remove_headers: vec![],
        set_query: vec![],
        remove_query: vec![],
        body_replacement: String::new(),
        body_find: String::new(),
        body_replace: String::new(),
    }
}

#[test]
fn matches_wildcards_substrings_and_regex() {
    assert!(matches_pattern("*.example.com/*", "https://api.example.com/v1/users"));
    assert!(matches_pattern("users", "https://api.example.com/v1/users"));
    assert!(matches_pattern("/v[12]\\/orders$/", "https://api.example.com/v2/orders"));
    assert!(!matches_pattern("/v[12]\\/orders$/", "https://api.example.com/v3/orders"));
}

#[test]
fn applies_mirror_and_gateway_rules() {
    let mirrors = vec![MirrorRule {
        id: "m1".into(),
        name: "Prod to Local".into(),
        enabled: true,
        source_host: "api.prod.example.com".into(),
        target_host: "127.0.0.1:8080".into(),
        target_scheme: "http".into(),
    }];
    let (mirrored, _) =
        apply_mirror(&mirrors, "https://api.prod.example.com/v1/orders?id=7").unwrap();
    assert_eq!(mirrored, "http://127.0.0.1:8080/v1/orders?id=7");

    let gateways = vec![
        GatewayRule {
            id: "g-allow".into(),
            name: "Allow health".into(),
            enabled: true,
            url_pattern: "*/health*".into(),
            method: "GET".into(),
            action: GatewayAction::Allow,
            block_status: 403,
            block_body: String::new(),
            suspend_ms: 0,
        },
        GatewayRule {
            id: "g-block".into(),
            name: "Block ads".into(),
            enabled: true,
            url_pattern: "*ads.example.com*".into(),
            method: String::new(),
            action: GatewayAction::Block,
            block_status: 403,
            block_body: "blocked".into(),
            suspend_ms: 0,
        },
    ];
    let g1 = evaluate_gateway(&gateways, "GET", "https://ads.example.com/health", "ads.example.com").unwrap();
    assert_eq!(g1.action, GatewayAction::Allow);
    let g2 = evaluate_gateway(&gateways, "POST", "https://ads.example.com/track", "ads.example.com").unwrap();
    assert!(gateway_is_block(g2));
}

#[test]
fn applies_all_five_rewrite_modes() {
    // 1. Redirect
    let mut r_redirect = empty_rewrite(RewriteMode::Redirect);
    r_redirect.target_url = "https://staging.example.com/v2".into();
    let o1 = apply_request_rewrites(
        &[r_redirect],
        "GET",
        "https://api.example.com/v1".into(),
        vec![],
        vec![],
    );
    assert!(o1.rewritten);
    assert_eq!(o1.url, "https://staging.example.com/v2");

    // 2. ModifyRequest (query + headers + body)
    let mut r_mod_req = empty_rewrite(RewriteMode::ModifyRequest);
    r_mod_req.set_query = vec![kv("debug", "1")];
    r_mod_req.remove_query = vec!["old".into()];
    r_mod_req.set_headers = vec![kv("X-Env", "canary")];
    r_mod_req.remove_headers = vec!["X-Drop".into()];
    r_mod_req.body_find = "alpha".into();
    r_mod_req.body_replace = "beta".into();
    let o2 = apply_request_rewrites(
        &[r_mod_req],
        "POST",
        "https://api.example.com/v1?old=1&keep=2".into(),
        vec![("X-Drop".into(), "gone".into())],
        b"hello alpha".to_vec(),
    );
    assert!(o2.url.contains("keep=2"));
    assert!(o2.url.contains("debug=1"));
    assert!(!o2.url.contains("old=1"));
    assert_eq!(o2.headers, vec![("X-Env".into(), "canary".into())]);
    assert_eq!(o2.body, b"hello beta");

    // 3. ReplaceResponse short-circuit
    let mut r_rep_resp = empty_rewrite(RewriteMode::ReplaceResponse);
    r_rep_resp.status_override = Some(201);
    r_rep_resp.body_replacement = r#"{"mocked":true}"#.into();
    let o3 = apply_request_rewrites(
        &[r_rep_resp],
        "GET",
        "https://api.example.com/v1/mock".into(),
        vec![],
        vec![],
    );
    let sc = o3.short_circuit.unwrap();
    assert_eq!(sc.status, 201);
    assert_eq!(sc.body, br#"{"mocked":true}"#);

    // 4. ModifyResponse
    let mut r_mod_resp = empty_rewrite(RewriteMode::ModifyResponse);
    r_mod_resp.status_override = Some(202);
    r_mod_resp.set_headers = vec![kv("X-Rewritten", "yes")];
    r_mod_resp.body_find = "/\"vip\":\\s*false/".into();
    r_mod_resp.body_replace = "\"vip\":true".into();
    let (st, hdrs, body, changed) = apply_response_rewrites(
        &[r_mod_resp],
        "GET",
        "https://api.example.com/v1/user",
        200,
        vec![],
        br#"{"vip": false}"#.to_vec(),
    );
    assert!(changed);
    assert_eq!(st, 202);
    assert_eq!(hdrs[0].0, "X-Rewritten");
    assert_eq!(body, br#"{"vip":true}"#);

    // 5. Throttle calculation
    let throttle = ThrottleConfig {
        enabled: true,
        profile: "3g".into(),
        latency_ms: 250,
        download_kbps: 50,
        upload_kbps: 50,
        drop_rate_pct: 0,
    };
    assert!(compute_throttle_delay_ms(&throttle, 50 * 1024, true) >= 1200);
    assert!(!should_drop_packet(&throttle));
}
