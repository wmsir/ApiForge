use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::kafka_sasl::{push_bytes, push_i32s, push_str};
use super::{crc32_ieee, execute_kafka_action, fetch_kafka_schema_registry, KafkaActionRequest};

fn frame_resp(corr_id: i32, payload: &[u8]) -> Vec<u8> {
    let mut out = ((4 + payload.len()) as i32).to_be_bytes().to_vec();
    out.extend_from_slice(&corr_id.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

async fn read_req(s: &mut TcpStream) -> (i16, i32, Vec<u8>) {
    let mut sz = [0u8; 4];
    s.read_exact(&mut sz).await.expect("sz");
    let mut b = vec![0u8; i32::from_be_bytes(sz) as usize];
    s.read_exact(&mut b).await.expect("body");
    (i16::from_be_bytes([b[0], b[1]]), i32::from_be_bytes([b[4], b[5], b[6], b[7]]), b)
}

#[tokio::test]
async fn authenticates_sasl_plain_lists_groups_and_consumes_over_loopback() {
    assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("acc");
        let (k1, c1, _) = read_req(&mut s).await; assert_eq!(k1, 17);
        let mut hs = 0i16.to_be_bytes().to_vec(); push_i32s(&mut hs, &[1]); push_str(&mut hs, "PLAIN");
        s.write_all(&frame_resp(c1, &hs)).await.expect("hs");

        let (k2, c2, b2) = read_req(&mut s).await; assert_eq!(k2, 36);
        assert!(b2.windows(12).any(|w| w == b"\0alice\0pw123"));
        let mut au = 0i16.to_be_bytes().to_vec(); au.extend_from_slice(&(-1i16).to_be_bytes()); push_bytes(&mut au, Some(&[]));
        s.write_all(&frame_resp(c2, &au)).await.expect("au");

        let (k3, c3, _) = read_req(&mut s).await; assert_eq!(k3, 16);
        let mut lg = 0i16.to_be_bytes().to_vec(); push_i32s(&mut lg, &[1]); push_str(&mut lg, "billing-cg"); push_str(&mut lg, "consumer");
        s.write_all(&frame_resp(c3, &lg)).await.expect("lg");
    });
    let req = KafkaActionRequest {
        host: "127.0.0.1".into(), port, action: "groups".into(), topic: String::new(), partition: 0,
        key: String::new(), payload: String::new(), offset: -2, max_messages: 10, use_tls: false, verify_tls: true,
        timeout_ms: 3000, username: "alice".into(), password: "pw123".into(), sasl_mechanism: "PLAIN".into(), group_id: String::new(),
    };
    let resp = execute_kafka_action(req).await.expect("groups");
    assert!(resp.ok && resp.groups == json!([{ "groupId": "billing-cg", "protocolType": "consumer" }]));
}

#[tokio::test]
async fn authenticates_sasl_scram_sha256_over_loopback() {
    use crate::net::db_client::db_mongo::scram_sha256_client_final;
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("acc");
        let (k1, c1, _) = read_req(&mut s).await; assert_eq!(k1, 17);
        let mut hs = 0i16.to_be_bytes().to_vec(); push_i32s(&mut hs, &[1]); push_str(&mut hs, "SCRAM-SHA-256");
        s.write_all(&frame_resp(c1, &hs)).await.expect("hs");
        let (k2, c2, b2) = read_req(&mut s).await; assert_eq!(k2, 36);
        let cf = String::from_utf8_lossy(&b2[22..]).into_owned();
        let bare = cf.strip_prefix("n,,").expect("bare");
        let cn = bare.split(',').find_map(|x| x.strip_prefix("r=")).expect("cn");
        let sf = format!("r={cn}srv,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096");
        let (_, sig) = scram_sha256_client_final("secret", cn, bare, &sf).expect("scram");
        let mut a1 = 0i16.to_be_bytes().to_vec(); a1.extend_from_slice(&(-1i16).to_be_bytes()); push_bytes(&mut a1, Some(sf.as_bytes()));
        s.write_all(&frame_resp(c2, &a1)).await.expect("a1");
        let (k3, c3, _) = read_req(&mut s).await; assert_eq!(k3, 36);
        let mut a2 = 0i16.to_be_bytes().to_vec(); a2.extend_from_slice(&(-1i16).to_be_bytes()); push_bytes(&mut a2, Some(format!("v={sig}").as_bytes()));
        s.write_all(&frame_resp(c3, &a2)).await.expect("a2");
        let (k4, c4, _) = read_req(&mut s).await; assert_eq!(k4, 16);
        let mut lg = 0i16.to_be_bytes().to_vec(); push_i32s(&mut lg, &[0]);
        s.write_all(&frame_resp(c4, &lg)).await.expect("lg");
    });
    let req = KafkaActionRequest {
        host: "127.0.0.1".into(), port, action: "groups".into(), topic: String::new(), partition: 0,
        key: String::new(), payload: String::new(), offset: -2, max_messages: 10, use_tls: false, verify_tls: true,
        timeout_ms: 3000, username: "bob".into(), password: "secret".into(), sasl_mechanism: "SCRAM-SHA-256".into(), group_id: String::new(),
    };
    let resp = execute_kafka_action(req).await.expect("scram groups");
    assert!(resp.ok && resp.groups == json!([]));
}

#[tokio::test]
async fn executes_offset_fetch_commit_and_schema_registry_over_loopback() {
    let ksrv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let kport = ksrv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        for _ in 0..2 {
            let (mut s, _) = ksrv.accept().await.expect("acc");
            let (key, cid, _) = read_req(&mut s).await;
            let mut p = Vec::new();
            push_i32s(&mut p, &[1]); push_str(&mut p, "orders"); push_i32s(&mut p, &[1, 0]);
            if key == 9 {
                p.extend_from_slice(&420i64.to_be_bytes()); push_str(&mut p, "ckpt"); p.extend_from_slice(&0i16.to_be_bytes());
            } else {
                assert_eq!(key, 8);
                p.extend_from_slice(&0i16.to_be_bytes());
            }
            s.write_all(&frame_resp(cid, &p)).await.expect("reply");
        }
    });
    let base = KafkaActionRequest {
        host: "127.0.0.1".into(), port: kport, action: "offset_fetch".into(), topic: "orders".into(), partition: 0,
        key: String::new(), payload: "meta".into(), offset: 421, max_messages: 10, use_tls: false, verify_tls: true,
        timeout_ms: 3000, username: String::new(), password: String::new(), sasl_mechanism: String::new(), group_id: "cg-1".into(),
    };
    let fetched = execute_kafka_action(base.clone()).await.expect("offset_fetch");
    assert!(fetched.ok && fetched.base_offset == Some(420));
    let committed = execute_kafka_action(KafkaActionRequest { action: "offset_commit".into(), ..base }).await.expect("offset_commit");
    assert!(committed.ok && committed.base_offset == Some(421));

    let hsrv = TcpListener::bind("127.0.0.1:0").await.expect("http bind");
    let hport = hsrv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = hsrv.accept().await.expect("http acc");
        let mut buf = [0u8; 512]; let _ = s.read(&mut buf).await;
        let body = r#"{"subject":"orders-value","version":3,"id":12,"schema":"{\"type\":\"record\"}"}"#;
        let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        s.write_all(resp.as_bytes()).await.expect("http write");
    });
    let sr = fetch_kafka_schema_registry(&format!("http://127.0.0.1:{hport}"), "orders-value", "latest").await.expect("sr");
    assert_eq!((&sr["subject"], &sr["version"], &sr["id"]), (&json!("orders-value"), &json!(3), &json!(12)));
}
