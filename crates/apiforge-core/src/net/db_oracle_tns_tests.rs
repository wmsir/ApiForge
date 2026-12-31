use super::*;
use tokio::net::TcpListener;

#[test]
fn builds_and_parses_tns_connect_data_and_redirect_packets() {
    let conn = build_tns_connect_packet("oracle.internal", 1521, "FREEPDB1").expect("connect");
    let hdr = parse_tns_packet_header(&conn).expect("hdr");
    assert_eq!((hdr.packet_type, hdr.packet_type_name.as_str(), usize::from(hdr.length)), (TNS_TYPE_CONNECT, "Connect", conn.len()));
    assert_eq!(u16::from_be_bytes([conn[8], conn[9]]), 314);
    assert!(build_tns_connect_packet("bad)host", 1521, "ORCL").is_err());

    let data = build_tns_data_packet(0x0000, b"\x01\x06hello").expect("data");
    let dhdr = parse_tns_packet_header(&data).expect("dhdr");
    assert_eq!((dhdr.packet_type, dhdr.packet_type_name.as_str(), usize::from(dhdr.length)), (TNS_TYPE_DATA, "Data", 17));
    assert_eq!(&data[10..], b"\x01\x06hello");

    let redir = parse_tns_redirect_address("(ADDRESS=(PROTOCOL=TCP)(HOST=127.0.0.1)(PORT=1522))");
    assert_eq!(redir, Some(("127.0.0.1".into(), 1522)));
}

#[tokio::test]
async fn negotiates_redirect_accept_ttc_and_returns_ords_diagnostic() {
    let target = TcpListener::bind("127.0.0.1:0").await.expect("bind target");
    let target_port = target.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = target.accept().await.expect("accept target");
        let (h, _) = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("conn");
        assert_eq!(h.packet_type, TNS_TYPE_CONNECT);
        let mut acc = vec![0u8; 24];
        acc[1] = 24; acc[4] = TNS_TYPE_ACCEPT;
        acc[8..10].copy_from_slice(&314u16.to_be_bytes());
        acc[12..14].copy_from_slice(&8192u16.to_be_bytes());
        acc[14..16].copy_from_slice(&65_535u16.to_be_bytes());
        s.write_all(&acc).await.expect("acc");

        let (th, tf) = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("ttc");
        assert_eq!((th.packet_type, tf[10]), (TNS_TYPE_DATA, 0x01));
        let mut payload = vec![0x01, 0x06, 0x00];
        payload.extend_from_slice(b"Oracle Database 23ai Free\0");
        let rep = build_tns_data_packet(0x0000, &payload).expect("rep");
        s.write_all(&rep).await.expect("write ttc");
    });

    let redir_srv = TcpListener::bind("127.0.0.1:0").await.expect("bind redir");
    let redir_port = redir_srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = redir_srv.accept().await.expect("accept redir");
        let _ = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("conn1");
        let addr = format!("(ADDRESS=(PROTOCOL=TCP)(HOST=127.0.0.1)(PORT={target_port}))");
        let total = (10 + addr.len()) as u16;
        let mut pkt = Vec::with_capacity(usize::from(total));
        pkt.extend_from_slice(&total.to_be_bytes());
        pkt.extend_from_slice(&[0, 0, TNS_TYPE_REDIRECT, 0, 0, 0]);
        pkt.extend_from_slice(&(addr.len() as u16).to_be_bytes());
        pkt.extend_from_slice(addr.as_bytes());
        s.write_all(&pkt).await.expect("write redir");
    });

    let resp = execute_oracle_tns_probe_and_query(OracleTnsRequest {
        host: "127.0.0.1".into(), port: redir_port, service_name: "FREEPDB1".into(),
        username: "scott".into(), password: String::new(), sql: "SELECT 1 FROM DUAL".into(),
        timeout_ms: 3000,
    }).await.expect("probe");
    assert!(!resp.ok);
    assert_eq!(resp.result["tnsPacketType"], json!("Accept"));
    assert_eq!(resp.result["ttcVersion"], json!(6));
    assert_eq!(resp.result["serverBanner"], json!("Oracle Database 23ai Free"));
    assert_eq!(resp.result["requiresOrdsForSql"], json!(true));
    assert!(resp.error.as_deref().unwrap_or("").contains("ORDS"));
}

#[tokio::test]
async fn reports_refuse_packet_cleanly() {
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("accept");
        let _ = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("conn");
        let msg = b"(ERR=12514)";
        let total = (12 + msg.len()) as u16;
        let mut pkt = Vec::with_capacity(usize::from(total));
        pkt.extend_from_slice(&total.to_be_bytes());
        pkt.extend_from_slice(&[0, 0, TNS_TYPE_REFUSE, 0, 0, 0, 34, 0]);
        pkt.extend_from_slice(&(msg.len() as u16).to_be_bytes());
        pkt.extend_from_slice(msg);
        s.write_all(&pkt).await.expect("refuse");
    });

    let resp = execute_oracle_tns_probe_and_query(OracleTnsRequest {
        host: "127.0.0.1".into(), port, service_name: "BADSVC".into(),
        username: String::new(), password: String::new(), sql: String::new(), timeout_ms: 3000,
    }).await.expect("refuse resp");
    assert!(!resp.ok);
    assert_eq!(resp.result["tnsPacketType"], json!("Refuse"));
    assert!(resp.error.as_deref().unwrap_or("").contains("12514"));
}
