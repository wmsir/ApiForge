use super::*;

#[test]
fn detects_tun_capabilities_for_current_platform() {
    let caps = detect_tun_capabilities();
    assert!(!caps.platform.is_empty());
    assert!(!caps.driver_name.is_empty());
    assert!(!caps.firewall_tool.is_empty());
}

#[test]
fn parses_ipv4_candidates_and_filters_loopback_and_link_local() {
    let sample = "
        IPv4 Address. . . . . . . . . . . : 192.168.1.42
        Subnet Mask . . . . . . . . . . . : 255.255.255.0
        Loopback: 127.0.0.1
        LinkLocal: 169.254.10.5
        Unspecified: 0.0.0.0
        Secondary: 10.0.0.15 and duplicate 192.168.1.42
    ";
    let ips = parse_ipv4_candidates_from_text(sample);
    assert!(ips.contains(&Ipv4Addr::new(192, 168, 1, 42)));
    assert!(ips.contains(&Ipv4Addr::new(10, 0, 0, 15)));
    assert!(!ips.contains(&Ipv4Addr::new(127, 0, 0, 1)));
    assert!(!ips.contains(&Ipv4Addr::new(169, 254, 10, 5)));
    assert!(!ips.contains(&Ipv4Addr::new(0, 0, 0, 0)));
}

#[test]
fn lists_local_lan_ips_without_loopback() {
    let lans = list_local_lan_ips();
    for item in &lans {
        assert!(!item.ip.starts_with("127."));
        assert!(!item.interface_name.is_empty());
    }
}

#[test]
fn provisions_simulator_cert_in_dry_run_mode_and_validates_target() {
    let ios = provision_simulator_cert(SimulatorCertRequest {
        target: "ios_simulator".into(),
        ca_pem_path: "/tmp/apiforge-ca.pem".into(),
        proxy_host: None,
        proxy_port: None,
        device_id: None,
        dry_run: true,
    })
    .expect("ios dry run");
    assert!(!ios.executed);
    assert_eq!(ios.commands.len(), 1);
    assert!(ios.commands[0].contains("xcrun simctl keychain booted add-root-cert /tmp/apiforge-ca.pem"));

    let android = provision_simulator_cert(SimulatorCertRequest {
        target: "android_emulator".into(),
        ca_pem_path: "/tmp/apiforge-ca.pem".into(),
        proxy_host: Some("192.168.1.10".into()),
        proxy_port: Some(8888),
        device_id: Some("emulator-5554".into()),
        dry_run: true,
    })
    .expect("android dry run");
    assert!(!android.executed);
    assert_eq!(android.commands.len(), 2);
    assert!(android.commands[0].contains("adb -s emulator-5554 push /tmp/apiforge-ca.pem"));
    assert!(android.commands[1].contains("http_proxy 192.168.1.10:8888"));

    let bad = provision_simulator_cert(SimulatorCertRequest {
        target: "unknown_target".into(),
        ca_pem_path: "/tmp/ca.pem".into(),
        proxy_host: None,
        proxy_port: None,
        device_id: None,
        dry_run: true,
    });
    assert!(bad.is_err());
}
