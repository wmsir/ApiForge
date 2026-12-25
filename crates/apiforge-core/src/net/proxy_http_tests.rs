use super::*;
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};

#[test]
fn validates_connect_authority_targets() {
    assert_eq!(validate_connect_target("example.com:443"), Some(("example.com".into(), 443)));
    assert_eq!(validate_connect_target("127.0.0.1:8443"), Some(("127.0.0.1".into(), 8443)));
    assert_eq!(validate_connect_target("[::1]:443"), Some(("::1".into(), 443)));
    assert_eq!(validate_connect_target("example.com"), None);
    assert_eq!(validate_connect_target("example.com:0"), None);
    assert_eq!(validate_connect_target("https://example.com:443"), None);
    assert_eq!(validate_connect_target("evil.com:443/path"), None);
}

#[test]
fn matches_exact_and_wildcard_excluded_hosts() {
    let rules = vec![
        "fwpt.cn".to_string(),
        "*.local".to_string(),
        "*.corp.example.com".to_string(),
    ];
    assert!(is_host_excluded("fwpt.cn", &rules));
    assert!(is_host_excluded("FWPT.CN.", &rules));
    assert!(!is_host_excluded("api.fwpt.cn", &rules));
    assert!(is_host_excluded("printer.local", &rules));
    assert!(is_host_excluded("a.b.corp.example.com", &rules));
    assert!(!is_host_excluded("mylocal", &rules));
    assert!(!is_host_excluded("127.0.0.1", &rules));
}

#[tokio::test]
async fn rejects_te_cl_smuggling_non_digit_cl_and_oversized_trailers() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");

    let payloads: Vec<Vec<u8>> = vec![
        b"POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\nContent-Length: 4\r\n\r\n0\r\n\r\n".to_vec(),
        b"POST / HTTP/1.1\r\nHost: x\r\nContent-Length: +5\r\n\r\nhello".to_vec(),
        {
            let mut p = b"POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n".to_vec();
            for _ in 0..2500 {
                p.extend_from_slice(b"X: 12345678\r\n");
            }
            p.extend_from_slice(b"\r\n");
            p
        },
    ];

    let sender = tokio::spawn(async move {
        for payload in payloads {
            let mut client = TcpStream::connect(addr).await.expect("connect");
            let _ = client.write_all(&payload).await;
            let _ = client.shutdown().await;
        }
    });

    for _ in 0..3 {
        let (mut sock, _) = listener.accept().await.expect("accept");
        let outcome = read_http_request(&mut sock).await;
        assert!(matches!(outcome, ReadHttpOutcome::BadRequest(_)));
    }
    let _ = sender.await;
}
