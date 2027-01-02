use super::*;

fn rule(id: &str, pattern: &str, target_ip: &str, port_override: Option<u16>, enabled: bool) -> DnsHostRule {
    DnsHostRule {
        id: id.into(),
        pattern: pattern.into(),
        target_ip: target_ip.into(),
        port_override,
        enabled,
        comment: String::new(),
    }
}

#[test]
fn matches_exact_wildcard_prefix_and_suffix_host_patterns() {
    assert!(matches_host_pattern("api.example.com", "API.EXAMPLE.COM."));
    assert!(!matches_host_pattern("api.example.com", "web.example.com"));

    assert!(matches_host_pattern("*.example.com", "api.example.com"));
    assert!(matches_host_pattern("*.example.com", "v1.api.example.com"));
    assert!(!matches_host_pattern("*.example.com", "example.com"));
    assert!(!matches_host_pattern("*.example.com", "notexample.com"));

    assert!(matches_host_pattern("dev.*", "dev.internal.local"));
    assert!(!matches_host_pattern("dev.*", "mydev.internal.local"));
    assert!(matches_host_pattern("*-canary.prod.local", "pay-canary.prod.local"));
    assert!(!matches_host_pattern("*-canary.prod.local", "canary.prod.local"));
    assert!(matches_host_pattern("svc-?.local", "svc-1.local"));
    assert!(!matches_host_pattern("svc-?.local", "svc-12.local"));
    assert!(matches_host_pattern("*", "anything.test"));
    assert!(!matches_host_pattern("", "anything.test"));
}

#[test]
fn manager_resolves_exact_before_wildcard_and_respects_disabled_and_port_override() {
    let mgr = DnsHostManager::default();
    let saved = mgr.replace_all(vec![
        rule("r-wild", "*.example.com", "10.0.0.2", None, true),
        rule("r-exact", "api.example.com", "127.0.0.1", Some(8443), true),
        rule("r-off", "disabled.example.com", "192.168.1.9", Some(9000), false),
        rule("", "dev.*", "127.0.0.2", Some(0), true),
        rule("r-bad", "   ", "127.0.0.1", None, true),
    ]);
    assert_eq!(saved.len(), 4);
    assert_eq!(mgr.list().len(), 4);
    assert!(!saved[3].id.is_empty());
    assert_eq!(saved[3].port_override, None);

    let exact = mgr.resolve_override("API.Example.Com.", 443);
    assert!(exact.matched);
    assert_eq!(exact.resolved_ip.as_deref(), Some("127.0.0.1"));
    assert_eq!(exact.resolved_port, 8443);
    assert_eq!(exact.matched_rule_id.as_deref(), Some("r-exact"));
    assert_eq!(exact.pattern.as_deref(), Some("api.example.com"));

    let wild = mgr.resolve_override("cdn.example.com", 443);
    assert!(wild.matched);
    assert_eq!(wild.resolved_ip.as_deref(), Some("10.0.0.2"));
    assert_eq!(wild.resolved_port, 443);
    assert_eq!(wild.matched_rule_id.as_deref(), Some("r-wild"));

    let disabled_falls_to_wild = mgr.resolve_override("disabled.example.com", 80);
    assert!(disabled_falls_to_wild.matched);
    assert_eq!(disabled_falls_to_wild.matched_rule_id.as_deref(), Some("r-wild"));

    let miss = mgr.resolve_override("other.org", 8080);
    assert!(!miss.matched);
    assert_eq!(miss.resolved_ip, None);
    assert_eq!(miss.resolved_port, 8080);
    assert_eq!(miss.matched_rule_id, None);
}

#[test]
fn parses_and_exports_hosts_file_text_roundtrip() {
    let raw = "
        # Header comment
        127.0.0.1 api.local web.local # local dev
        10.0.0.5:8080 *.staging.example.com # staging gateway
        [::1]:9443 ipv6.local
        invalid-ip should.skip
    ";
    let parsed = parse_hosts_file_text(raw);
    assert_eq!(parsed.len(), 4);
    assert_eq!(parsed[0].pattern, "api.local");
    assert_eq!(parsed[0].target_ip, "127.0.0.1");
    assert_eq!(parsed[0].comment, "local dev");
    assert_eq!(parsed[1].pattern, "web.local");
    assert_eq!(parsed[2].port_override, Some(8080));
    assert_eq!(parsed[2].pattern, "*.staging.example.com");
    assert_eq!(parsed[3].target_ip, "::1");
    assert_eq!(parsed[3].port_override, Some(9443));

    let mut rules_to_export = parsed.clone();
    rules_to_export.push(rule("off", "old.local", "127.0.0.9", None, false));
    let exported = export_hosts_file_text(&rules_to_export);
    assert!(exported.contains("127.0.0.1 api.local # local dev"));
    assert!(exported.contains("10.0.0.5:8080 *.staging.example.com # staging gateway"));
    assert!(exported.contains("[::1]:9443 ipv6.local"));
    assert!(exported.contains("# 127.0.0.9 old.local"));

    let reparsed = parse_hosts_file_text(&exported);
    assert_eq!(reparsed.len(), 4);
    assert_eq!(reparsed[2].port_override, Some(8080));
    assert_eq!(reparsed[3].target_ip, "::1");
}

#[test]
fn serializes_dns_models_using_camel_case() {
    let r = rule("r1", "*.api.test", "127.0.0.1", Some(9000), true);
    let json = serde_json::to_string(&r).expect("serialize rule");
    assert!(json.contains("\"targetIp\":\"127.0.0.1\""));
    assert!(json.contains("\"portOverride\":9000"));

    let preview = DnsResolvePreview {
        host: "v1.api.test".into(),
        port: 443,
        matched: true,
        resolved_ip: Some("127.0.0.1".into()),
        resolved_port: 9000,
        matched_rule_id: Some("r1".into()),
        pattern: Some("*.api.test".into()),
    };
    let pjson = serde_json::to_string(&preview).expect("serialize preview");
    assert!(pjson.contains("\"resolvedIp\":\"127.0.0.1\""));
    assert!(pjson.contains("\"resolvedPort\":9000"));
    assert!(pjson.contains("\"matchedRuleId\":\"r1\""));
}
