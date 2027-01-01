use super::*;
use crate::net::db_oracle_tns::{build_tns_data_packet, TNS_TYPE_CONNECT};
use tokio::net::TcpListener;

#[test]
fn builds_ttc8_data_types_auth_and_oall8_frames_and_extracts_ora_errors() {
    let dt = build_ttc_data_types_packet();
    let dhdr = parse_tns_packet_header(&dt).expect("dt hdr");
    assert_eq!((dhdr.packet_type, dt[10]), (TNS_TYPE_DATA, TTC_CODE_DATA_TYPES));
    assert_eq!(parse_ttc_data_types_reply(&dt), Some((CHARSET_AL32UTF8, CHARSET_AL16UTF16)));

    let osess = build_ttc_auth_frame("scott", "FREEPDB1", true).expect("osesskey");
    assert_eq!((osess[4], osess[10], osess[11]), (TNS_TYPE_DATA, TTC_CODE_FUNCTION, TTC_FN_OSESSKEY));
    let oauth = build_ttc_auth_frame("scott", "FREEPDB1", false).expect("oauth");
    assert_eq!((oauth[4], oauth[10], oauth[11]), (TNS_TYPE_DATA, TTC_CODE_FUNCTION, TTC_FN_OAUTH));
    assert!(build_ttc_auth_frame("  ", "ORCL", true).is_err());

    let oall8 = build_oall8_sql_frame("SELECT 1 FROM DUAL", 3, 250).expect("oall8");
    assert_eq!(
        (oall8[4], oall8[10], oall8[11], oall8[12]),
        (TNS_TYPE_DATA, TTC_CODE_FUNCTION, TTC_FN_OALL8, 3)
    );
    assert!(build_oall8_sql_frame("   ", 1, 10).is_err());

    let ora = parse_ora_error(b"\x00\x04ORA-01017: invalid username/password; logon denied\0")
        .expect("ora-01017");
    assert_eq!(ora.code, "ORA-01017");
    assert_eq!(ora.numeric_code, 1017);
    assert!(ora.message.contains("logon denied"));

    let tns_err = parse_ora_error(b"(DESCRIPTION=(ERR=12514)(VSNNUM=318767104))").expect("12514");
    assert_eq!(tns_err.code, "ORA-12514");
    assert_eq!(tns_err.numeric_code, 12514);
}

#[tokio::test]
async fn completes_ttc8_protocol_datatypes_auth_challenge_and_reports_structured_diag() {
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("accept");
        let (h, _) = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("conn");
        assert_eq!(h.packet_type, TNS_TYPE_CONNECT);
        let mut acc = vec![0u8; 24];
        acc[1] = 24;
        acc[4] = TNS_TYPE_ACCEPT;
        acc[8..10].copy_from_slice(&314u16.to_be_bytes());
        s.write_all(&acc).await.expect("acc");

        let (_, pf) = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("proto");
        assert_eq!(pf[10], TTC_CODE_PROTOCOL);
        let mut preply = vec![TTC_CODE_PROTOCOL, 6, 0];
        preply.extend_from_slice(b"Oracle Database 23ai Free\0");
        s.write_all(&build_tns_data_packet(0, &preply).expect("p")).await.expect("write p");

        let (_, df) = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("dt");
        assert_eq!(df[10], TTC_CODE_DATA_TYPES);
        let mut dreply = vec![TTC_CODE_DATA_TYPES];
        dreply.extend_from_slice(&CHARSET_AL32UTF8.to_le_bytes());
        dreply.extend_from_slice(&CHARSET_AL16UTF16.to_le_bytes());
        s.write_all(&build_tns_data_packet(0, &dreply).expect("d")).await.expect("write d");

        let (_, af) = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("auth");
        assert_eq!((af[10], af[11]), (TTC_CODE_FUNCTION, TTC_FN_OSESSKEY));
        let challenge = b"\x08AUTH_SESSKEY=CAFEBABE\0AUTH_VFR_DATA=1234";
        s.write_all(&build_tns_data_packet(0, challenge).expect("c")).await.expect("write c");
    });

    let resp = execute_oracle_native_sql(OracleNativeSqlRequest {
        host: "127.0.0.1".into(),
        port,
        service_name: "FREEPDB1".into(),
        username: "scott".into(),
        password: "tiger".into(),
        sql: "SELECT 1 FROM DUAL".into(),
        timeout_ms: 3_000,
        use_ords_fallback: false,
    })
    .await
    .expect("native sql");

    assert!(!resp.ok);
    assert_eq!(resp.result["ttcVersion"], json!(6));
    assert_eq!(resp.result["dataTypesNegotiated"], json!(true));
    assert_eq!(resp.result["charsetId"], json!(CHARSET_AL32UTF8));
    assert_eq!(resp.result["authChallenge"], json!(true));
    assert!(resp.result["oall8FrameBytes"].as_u64().unwrap_or(0) > 20);
    assert!(resp.error.as_deref().unwrap_or("").contains("O5LOGON"));
}

#[tokio::test]
async fn executes_native_oall8_roundtrip_and_parses_ora_refuse_errors() {
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("accept");
        let _ = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("conn");
        let mut acc = vec![0u8; 24];
        acc[1] = 24;
        acc[4] = TNS_TYPE_ACCEPT;
        s.write_all(&acc).await.expect("acc");

        let _ = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("proto");
        s.write_all(&build_tns_data_packet(0, b"\x01\x06\x00Oracle 19c\0").expect("p"))
            .await
            .expect("wp");
        let _ = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("dt");
        let mut dt_rep = vec![TTC_CODE_DATA_TYPES];
        dt_rep.extend_from_slice(&CHARSET_AL32UTF8.to_le_bytes());
        dt_rep.extend_from_slice(&CHARSET_AL16UTF16.to_le_bytes());
        s.write_all(&build_tns_data_packet(0, &dt_rep).expect("d"))
            .await
            .expect("wd");
        let _ = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("auth");
        s.write_all(&build_tns_data_packet(0, &[TTC_CODE_RETURN_STATUS, 0x00]).expect("a"))
            .await
            .expect("wa");
        let (_, sf) = read_tns_frame(&mut s, Duration::from_secs(2)).await.expect("oall8");
        assert_eq!((sf[10], sf[11]), (TTC_CODE_FUNCTION, TTC_FN_OALL8));
        let mut rows_pkt = vec![TTC_CODE_RETURN_STATUS];
        rows_pkt.extend_from_slice(br#"{"columns":["OK"],"rows":[{"OK":1}]}"#);
        s.write_all(&build_tns_data_packet(0, &rows_pkt).expect("r"))
            .await
            .expect("wr");
    });

    let resp = execute_oracle_native_sql(OracleNativeSqlRequest {
        host: "127.0.0.1".into(),
        port,
        service_name: "ORCL".into(),
        username: "app".into(),
        password: "pw".into(),
        sql: "SELECT 1 AS OK FROM DUAL".into(),
        timeout_ms: 3_000,
        use_ords_fallback: false,
    })
    .await
    .expect("oall8 ok");
    assert!(resp.ok);
    assert_eq!(resp.result["mode"], json!("ttc8-native"));
    assert_eq!(resp.result["payload"]["rows"][0]["OK"], json!(1));
}
