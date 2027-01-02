use std::net::{IpAddr, Ipv4Addr};

use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, IsCa, KeyPair, SanType,
};
use rustls_pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

use super::*;

fn build_test_ca_and_leaf() -> (Vec<u8>, Vec<u8>, Vec<u8>) {
    let ca_key = KeyPair::generate().expect("ca key");
    let mut ca_params = CertificateParams::default();
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let mut ca_dn = DistinguishedName::new();
    ca_dn.push(DnType::CommonName, "ApiForge Inspect Test CA");
    ca_dn.push(DnType::OrganizationName, "ApiForge QA");
    ca_params.distinguished_name = ca_dn;
    ca_params.not_before = rcgen::date_time_ymd(2024, 1, 1);
    ca_params.not_after = rcgen::date_time_ymd(2099, 12, 31);
    let ca_cert = ca_params.self_signed(&ca_key).expect("self sign ca");

    let leaf_key = KeyPair::generate().expect("leaf key");
    let mut leaf_params = CertificateParams::default();
    leaf_params.is_ca = IsCa::NoCa;
    let mut leaf_dn = DistinguishedName::new();
    leaf_dn.push(DnType::CommonName, "api.inspect.local");
    leaf_dn.push(DnType::OrganizationName, "ApiForge");
    leaf_dn.push(DnType::OrganizationalUnitName, "Security");
    leaf_params.distinguished_name = leaf_dn;
    leaf_params.subject_alt_names = vec![
        SanType::DnsName(rcgen::Ia5String::try_from("api.inspect.local".to_string()).expect("dns")),
        SanType::DnsName(rcgen::Ia5String::try_from("localhost".to_string()).expect("dns2")),
        SanType::IpAddress(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))),
    ];
    leaf_params.not_before = rcgen::date_time_ymd(2025, 1, 1);
    leaf_params.not_after = rcgen::date_time_ymd(2095, 6, 15);
    let leaf_cert = leaf_params.signed_by(&leaf_key, &ca_cert, &ca_key).expect("sign leaf");

    (
        leaf_cert.der().to_vec(),
        ca_cert.der().to_vec(),
        leaf_key.serialize_der(),
    )
}

#[test]
fn parses_rcgen_leaf_and_ca_der_fields() {
    let (leaf_der, ca_der, _) = build_test_ca_and_leaf();

    let leaf = der::parse_x509_der(&leaf_der);
    assert!(leaf.subject.contains("CN=api.inspect.local"));
    assert!(leaf.subject.contains("O=ApiForge"));
    assert!(leaf.subject.contains("OU=Security"));
    assert!(leaf.issuer.contains("CN=ApiForge Inspect Test CA"));
    assert!(leaf.sans.iter().any(|s| s == "api.inspect.local"));
    assert!(leaf.sans.iter().any(|s| s == "localhost"));
    assert!(leaf.sans.iter().any(|s| s == "127.0.0.1"));
    assert_eq!(leaf.not_before, "2025-01-01T00:00:00Z");
    assert_eq!(leaf.not_after, "2095-06-15T00:00:00Z");
    assert!(leaf.days_remaining.is_some_and(|d| d > 365));
    assert!(!leaf.expired);
    assert!(!leaf.is_ca);
    assert!(!leaf.serial_hex.is_empty());
    assert_eq!(leaf.sha256_fingerprint, der::sha256_fingerprint_colon(&leaf_der));
    assert_eq!(leaf.sha256_fingerprint.split(':').count(), 32);
    assert!(!leaf.signature_algorithm.is_empty());

    let ca = der::parse_x509_der(&ca_der);
    assert!(ca.is_ca);
    assert!(ca.subject.contains("CN=ApiForge Inspect Test CA"));
    assert_eq!(ca.not_before, "2024-01-01T00:00:00Z");
    assert_eq!(ca.not_after, "2099-12-31T00:00:00Z");
}

#[test]
fn detects_expired_certificate_and_handles_truncated_der() {
    let key = KeyPair::generate().expect("key");
    let mut params = CertificateParams::default();
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, "expired.local");
    params.distinguished_name = dn;
    params.not_before = rcgen::date_time_ymd(2020, 1, 1);
    params.not_after = rcgen::date_time_ymd(2021, 1, 1);
    let cert = params.self_signed(&key).expect("sign");

    let parsed = der::parse_x509_der(cert.der().as_ref());
    assert!(parsed.expired);
    assert!(parsed.days_remaining.is_some_and(|d| d < 0));
    assert_eq!(parsed.not_after, "2021-01-01T00:00:00Z");

    let garbage = der::parse_x509_der(&[0x30, 0x05, 0x01, 0x02]);
    assert!(garbage.subject.is_empty());
    assert_eq!(garbage.sha256_fingerprint.split(':').count(), 32);
}

#[tokio::test]
async fn inspects_live_loopback_tls_handshake_and_chain() {
    let (leaf_der, ca_der, key_der) = build_test_ca_and_leaf();
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut srv_cfg = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("versions")
        .with_no_client_auth()
        .with_single_cert(
            vec![
                CertificateDer::from(leaf_der.clone()),
                CertificateDer::from(ca_der.clone()),
            ],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_der)),
        )
        .expect("server cfg");
    srv_cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    let acceptor = TlsAcceptor::from(Arc::new(srv_cfg));

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("local addr").port();
    let server = tokio::spawn(async move {
        if let Ok((stream, _)) = listener.accept().await {
            let _ = acceptor.accept(stream).await;
        }
    });

    let res = inspect_tls_certificate(TlsInspectRequest {
        host: "127.0.0.1".into(),
        port: Some(port),
        timeout_ms: Some(3_000),
        sni: Some("api.inspect.local".into()),
    })
    .await
    .expect("inspect result");

    let _ = server.await;
    assert!(res.ok, "expected ok, got error: {:?}", res.error);
    assert_eq!(res.host, "127.0.0.1");
    assert_eq!(res.port, port);
    assert!(matches!(res.tls_version.as_str(), "TLSv1.3" | "TLSv1.2"));
    assert!(!res.cipher_suite.is_empty());
    assert_eq!(res.alpn.as_deref(), Some("h2"));
    assert_eq!(res.chain.len(), 2);
    assert!(res.chain[0].subject.contains("CN=api.inspect.local"));
    assert!(!res.chain[0].is_ca);
    assert_eq!(res.chain[0].sha256_fingerprint, der::sha256_fingerprint_colon(&leaf_der));
    assert!(res.chain[1].is_ca);
    assert_eq!(res.chain[1].sha256_fingerprint, der::sha256_fingerprint_colon(&ca_der));
}

#[tokio::test]
async fn rejects_empty_host_and_reports_closed_port_gracefully() {
    let err = inspect_tls_certificate(TlsInspectRequest {
        host: "   ".into(),
        port: None,
        timeout_ms: None,
        sni: None,
    })
    .await
    .expect_err("empty host must return InvalidInput");
    assert_eq!(err.code(), "INVALID_INPUT");

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let closed_port = listener.local_addr().expect("addr").port();
    drop(listener);

    let res = inspect_tls_certificate(TlsInspectRequest {
        host: "127.0.0.1".into(),
        port: Some(closed_port),
        timeout_ms: Some(1_000),
        sni: None,
    })
    .await
    .expect("structured error result");
    assert!(!res.ok);
    assert!(res.error.is_some());
    assert!(res.chain.is_empty());
}
