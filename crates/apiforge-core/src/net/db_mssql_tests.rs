use std::sync::Arc;
use std::time::{Duration, Instant};

use rustls_pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use serde_json::json;
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

use super::db_mssql_types::{decode_tds_value, decode_utf16le, utf16le_bytes, TdsCol};
use super::{build_login7_payload, execute_mssql_query, obfuscate_tds_password, read_tds_msg, write_tds_msg, TdsTlsStream};
use crate::net::db_client::DbQueryRequest;

fn col(tid: u8, scale: u8) -> TdsCol { TdsCol { name: "c".into(), type_id: tid, max_len: 0, scale } }

fn mock_login_and_row() -> (Vec<u8>, Vec<u8>) {
    let prog = utf16le_bytes("SQL Server");
    let mut ack = vec![0xAD];
    ack.extend_from_slice(&((10 + prog.len()) as u16).to_le_bytes());
    ack.extend_from_slice(&[1, 0x74, 0, 0, 4, (prog.len() / 2) as u8]); ack.extend_from_slice(&prog);
    ack.extend_from_slice(&[16, 0, 0, 1, 0xFD, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    let (c1, c2, nv) = (utf16le_bytes("id"), utf16le_bytes("name"), utf16le_bytes("ApiForge"));
    let mut q = vec![0x81, 2, 0, 0, 0, 0, 0, 0, 0, 0x38, (c1.len() / 2) as u8];
    q.extend_from_slice(&c1); q.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0xE7, 100, 0, 0, 0, 0, 0, 0, (c2.len() / 2) as u8]);
    q.extend_from_slice(&c2); q.push(0xD1); q.extend_from_slice(&42i32.to_le_bytes());
    q.extend_from_slice(&(nv.len() as u16).to_le_bytes()); q.extend_from_slice(&nv);
    q.extend_from_slice(&[0xFD, 0x10, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    (ack, q)
}

#[test]
fn obfuscates_password_and_frames_login7() {
    assert_eq!(obfuscate_tds_password("Ab"), vec![0xB1, 0xA5, 0x83, 0xA5]);
    let l7 = build_login7_payload("host", "sa", "secret", "srv", "appdb");
    assert_eq!((u32::from_le_bytes(l7[0..4].try_into().expect("len")) as usize, u32::from_le_bytes(l7[4..8].try_into().expect("ver"))), (l7.len(), 0x7400_0004));
    let (off, len) = (usize::from(u16::from_le_bytes([l7[68], l7[69]])), usize::from(u16::from_le_bytes([l7[70], l7[71]])) * 2);
    assert_eq!(decode_utf16le(&l7[off..off + len]), "appdb");
}

#[test]
fn decodes_extended_tds_dates_money_and_xml() {
    let (mut p, d_1970) = (0, 719_162u32.to_le_bytes());
    assert_eq!(decode_tds_value(&col(0x28, 0), &[3, d_1970[0], d_1970[1], d_1970[2]], &mut p), Some(json!("1970-01-01")));
    let (mut pt, ticks) = (0, (3661u64 * 1000 + 250).to_le_bytes());
    assert_eq!(decode_tds_value(&col(0x29, 3), &[4, ticks[0], ticks[1], ticks[2], ticks[3]], &mut pt), Some(json!("01:01:01.250")));
    let (mut pd2, d_2024) = (0, 738_944u32.to_le_bytes());
    let dt2 = [7, ticks[0], ticks[1], ticks[2], ticks[3], d_2024[0], d_2024[1], d_2024[2]];
    assert_eq!(decode_tds_value(&col(0x2A, 3), &dt2, &mut pd2), Some(json!("2024-02-29T01:01:01.250")));
    let (mut pdo, off) = (0, 480i16.to_le_bytes());
    let dto = [9, ticks[0], ticks[1], ticks[2], ticks[3], d_2024[0], d_2024[1], d_2024[2], off[0], off[1]];
    assert_eq!(decode_tds_value(&col(0x2B, 3), &dto, &mut pdo), Some(json!("2024-02-29T09:01:01.250+08:00")));
    let (mut psd, mut sd) = (0, Vec::new()); sd.extend_from_slice(&0u16.to_le_bytes()); sd.extend_from_slice(&90u16.to_le_bytes());
    assert_eq!(decode_tds_value(&col(0x3A, 0), &sd, &mut psd), Some(json!("1900-01-01T01:30:00")));
    let (mut pdt, mut dt) = (0, vec![8]); dt.extend_from_slice(&25_567i32.to_le_bytes()); dt.extend_from_slice(&300u32.to_le_bytes());
    assert_eq!(decode_tds_value(&col(0x6F, 0), &dt, &mut pdt), Some(json!("1970-01-01T00:00:01.000")));
    let (mut pm, mut m) = (0, Vec::new()); m.extend_from_slice(&(-1i32).to_le_bytes()); m.extend_from_slice(&(-123_456i64 as u32).to_le_bytes());
    assert_eq!(decode_tds_value(&col(0x3C, 0), &m, &mut pm), Some(json!("-12.3456")));
    let mut psm = 0;
    assert_eq!(decode_tds_value(&col(0x7A, 0), &50_025i32.to_le_bytes(), &mut psm), Some(json!("5.0025")));
    let (mut pmn, mut mn) = (0, vec![4]); mn.extend_from_slice(&(-500i32).to_le_bytes());
    assert_eq!(decode_tds_value(&col(0x6E, 0), &mn, &mut pmn), Some(json!("-0.0500")));
    let xml_b = utf16le_bytes("\u{feff}<root>ok</root>");
    let mut plp = Vec::new();
    plp.extend_from_slice(&(xml_b.len() as u64).to_le_bytes()); plp.extend_from_slice(&(xml_b.len() as u32).to_le_bytes());
    plp.extend_from_slice(&xml_b); plp.extend_from_slice(&0u32.to_le_bytes());
    let mut px = 0;
    assert_eq!(decode_tds_value(&col(0xF1, 0), &plp, &mut px), Some(json!("<root>ok</root>")));
}

#[tokio::test]
async fn executes_forced_tds_tls_handshake_over_loopback() {
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".into()]).expect("rcgen");
    #[allow(deprecated)]
    let mut sc = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_protocol_versions(&[&rustls::version::TLS12]).expect("tls12").with_no_client_auth()
        .with_single_cert(vec![CertificateDer::from(cert.cert.der().to_vec())], PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(cert.key_pair.serialize_der()))).expect("cert");
    sc.send_tls13_tickets = 0;
    let acceptor = TlsAcceptor::from(Arc::new(sc));
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("accept");
        let t = Duration::from_secs(3);
        let _ = read_tds_msg(&mut s, t).await.expect("prelogin");
        write_tds_msg(&mut s, 0x04, &[0x00, 0, 11, 0, 6, 0x01, 0, 17, 0, 1, 0xFF, 16, 0, 4, 1, 0, 0, 0x03], t).await.expect("pre");
        let mut tls = acceptor.accept(TdsTlsStream::new(s)).await.expect("tds tls accept");
        tls.get_mut().0.finish_handshake();
        let (ack, q) = mock_login_and_row();
        let _ = read_tds_msg(&mut tls, t).await.expect("login7");
        write_tds_msg(&mut tls, 0x04, &ack, t).await.expect("ack");
        let _ = read_tds_msg(&mut tls, t).await.expect("batch");
        write_tds_msg(&mut tls, 0x04, &q, t).await.expect("rows");
    });
    let req = DbQueryRequest { engine: "mssql".into(), host: "localhost".into(), port, username: "sa".into(), password: "pw".into(), database: "master".into(), command: "SELECT 42 AS id, N'ApiForge' AS name".into(), timeout_ms: 3000, use_tls: true, verify_tls: false, ssh_tunnel_id: String::new() };
    let resp = execute_mssql_query(&req, port, Duration::from_secs(3), Instant::now()).await.expect("mssql tls");
    assert!(resp.ok && resp.banner.contains("[TLS]") && resp.result["rows"] == json!([{ "id": 42, "name": "ApiForge" }]));
}

#[tokio::test]
async fn authenticates_ntlmv2_sspi_and_parses_multiple_result_sets() {
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("accept");
        let t = Duration::from_secs(3);
        let _ = read_tds_msg(&mut s, t).await.expect("prelogin");
        write_tds_msg(&mut s, 0x04, &[0x00, 0, 11, 0, 6, 0x01, 0, 17, 0, 1, 0xFF, 16, 0, 4, 1, 0, 0, 0x02], t).await.expect("pre");
        let l7 = read_tds_msg(&mut s, t).await.expect("login7");
        assert_ne!(l7[25] & 0x80, 0);
        let sspi_off = usize::from(u16::from_le_bytes([l7[78], l7[79]]));
        let sspi_len = usize::from(u16::from_le_bytes([l7[80], l7[81]]));
        assert!(sspi_len >= 32 && &l7[sspi_off..sspi_off + 8] == b"NTLMSSP\0");
        let mut t2 = vec![0u8; 48];
        t2[..8].copy_from_slice(b"NTLMSSP\0"); t2[8..12].copy_from_slice(&2u32.to_le_bytes()); t2[24..32].copy_from_slice(&[9, 8, 7, 6, 5, 4, 3, 2]);
        let mut sspi_tok = vec![0xED]; sspi_tok.extend_from_slice(&(t2.len() as u16).to_le_bytes()); sspi_tok.extend_from_slice(&t2);
        write_tds_msg(&mut s, 0x04, &sspi_tok, t).await.expect("challenge");
        let t3 = read_tds_msg(&mut s, t).await.expect("sspi t3");
        assert_eq!((&t3[..8], u32::from_le_bytes([t3[8], t3[9], t3[10], t3[11]])), (b"NTLMSSP\0".as_slice(), 3));
        let (ack, q1) = mock_login_and_row();
        write_tds_msg(&mut s, 0x04, &ack, t).await.expect("ack");
        let _ = read_tds_msg(&mut s, t).await.expect("batch");
        let mut multi = q1.clone();
        multi.extend_from_slice(&q1);
        write_tds_msg(&mut s, 0x04, &multi, t).await.expect("multi");
    });
    let req = DbQueryRequest {
        engine: "mssql".into(), host: "127.0.0.1".into(), port, username: r"CORP\alice".into(),
        password: "pw".into(), database: "master".into(), command: "EXEC sp_multi".into(),
        timeout_ms: 3000, use_tls: false, verify_tls: false, ssh_tunnel_id: String::new(),
    };
    let resp = execute_mssql_query(&req, port, Duration::from_secs(3), Instant::now()).await.expect("mssql ntlm");
    assert!(resp.ok);
    assert_eq!(resp.result["resultSets"].as_array().expect("rs").len(), 2);
}
