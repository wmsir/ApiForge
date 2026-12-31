use super::*;
use crate::net::db_client::db_mongo::{decode_bson_doc, encode_bson_map};
use crate::net::kafka_wire::crc32_ieee;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn build_v0_record(offset: i64, key: &str, val: &str) -> Vec<u8> {
    let mut inner = vec![0u8, 0u8];
    inner.extend_from_slice(&(key.len() as i32).to_be_bytes());
    inner.extend_from_slice(key.as_bytes());
    inner.extend_from_slice(&(val.len() as i32).to_be_bytes());
    inner.extend_from_slice(val.as_bytes());
    let mut out = Vec::new();
    out.extend_from_slice(&offset.to_be_bytes());
    out.extend_from_slice(&((4 + inner.len()) as i32).to_be_bytes());
    out.extend_from_slice(&crc32_ieee(&inner).to_be_bytes());
    out.extend_from_slice(&inner);
    out
}

async fn write_kafka_frame(s: &mut tokio::net::TcpStream, corr_id: i32, payload: &[u8]) {
    let len = (4 + payload.len()) as i32;
    s.write_all(&len.to_be_bytes()).await.expect("len");
    s.write_all(&corr_id.to_be_bytes()).await.expect("corr");
    s.write_all(payload).await.expect("body");
}

#[tokio::test]
async fn tails_and_regex_filters_kafka_messages_over_loopback() {
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("accept");
        let mut len_b = [0u8; 4];
        // 1. ListOffsets (api_key=2)
        s.read_exact(&mut len_b).await.expect("l1");
        let mut req1 = vec![0u8; i32::from_be_bytes(len_b) as usize];
        s.read_exact(&mut req1).await.expect("r1");
        let corr1 = i32::from_be_bytes([req1[4], req1[5], req1[6], req1[7]]);
        let mut lo_rep = Vec::new();
        lo_rep.extend_from_slice(&1i32.to_be_bytes());
        lo_rep.extend_from_slice(&6i16.to_be_bytes());
        lo_rep.extend_from_slice(b"orders");
        lo_rep.extend_from_slice(&1i32.to_be_bytes());
        lo_rep.extend_from_slice(&0i32.to_be_bytes());
        lo_rep.extend_from_slice(&0i16.to_be_bytes());
        lo_rep.extend_from_slice(&1i32.to_be_bytes());
        lo_rep.extend_from_slice(&10i64.to_be_bytes());
        write_kafka_frame(&mut s, corr1, &lo_rep).await;

        // 2. Fetch (api_key=1)
        s.read_exact(&mut len_b).await.expect("l2");
        let mut req2 = vec![0u8; i32::from_be_bytes(len_b) as usize];
        s.read_exact(&mut req2).await.expect("r2");
        let corr2 = i32::from_be_bytes([req2[4], req2[5], req2[6], req2[7]]);
        let mut mset = Vec::new();
        mset.extend_from_slice(&build_v0_record(10, "k1", r#"{"level":"info"}"#));
        mset.extend_from_slice(&build_v0_record(11, "k2", r#"{"level":"error","code":500}"#));
        mset.extend_from_slice(&build_v0_record(12, "k3", r#"{"level":"error","code":503}"#));
        let mut f_rep = Vec::new();
        f_rep.extend_from_slice(&1i32.to_be_bytes());
        f_rep.extend_from_slice(&6i16.to_be_bytes());
        f_rep.extend_from_slice(b"orders");
        f_rep.extend_from_slice(&1i32.to_be_bytes());
        f_rep.extend_from_slice(&0i32.to_be_bytes());
        f_rep.extend_from_slice(&0i16.to_be_bytes());
        f_rep.extend_from_slice(&13i64.to_be_bytes());
        f_rep.extend_from_slice(&(mset.len() as i32).to_be_bytes());
        f_rep.extend_from_slice(&mset);
        write_kafka_frame(&mut s, corr2, &f_rep).await;
    });

    let resp = execute_kafka_tail(KafkaTailRequest {
        host: "127.0.0.1".into(), port, topic: "orders".into(), partition: 0,
        max_messages: 10, filter_regex: r#""level":"error""#.into(), use_tls: false,
        sasl_mechanism: String::new(), username: String::new(), password: String::new(), timeout_ms: 3000,
    }).await.expect("tail");
    assert!(resp.ok);
    assert_eq!((resp.fetched_count, resp.matched_count, resp.latest_offset, resp.lag_estimate), (3, 2, Some(12), 0));
    assert_eq!(resp.messages[0].offset, 11);
    assert_eq!(resp.messages[1].offset, 12);

    assert!(execute_kafka_tail(KafkaTailRequest {
        host: "127.0.0.1".into(), port, topic: "orders".into(), partition: 0,
        max_messages: 5, filter_regex: "[invalid".into(), use_tls: false,
        sasl_mechanism: String::new(), username: String::new(), password: String::new(), timeout_ms: 3000,
    }).await.is_err());
}

#[tokio::test]
async fn validates_and_executes_mongo_aggregate_over_op_msg() {
    assert!(validate_mongo_pipeline("{}").is_err());
    assert!(validate_mongo_pipeline("[123]").is_err());
    assert_eq!(validate_mongo_pipeline(r#"[{"$match":{"ok":true}}]"#).expect("valid").len(), 1);

    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = srv.accept().await.expect("accept");
        let mut hdr = [0u8; 16];
        s.read_exact(&mut hdr).await.expect("hdr");
        let total = i32::from_le_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as usize;
        let mut body = vec![0u8; total - 16];
        s.read_exact(&mut body).await.expect("body");
        let mut pos = 5usize;
        let cmd = decode_bson_doc(&body, &mut pos, 0).expect("cmd");
        assert_eq!(cmd["aggregate"], json!("events"));
        assert_eq!(cmd["pipeline"][0]["$match"]["status"], json!("paid"));

        let mut rep_map = Map::new();
        rep_map.insert("cursor".into(), json!({ "firstBatch": [{ "_id": "paid", "total": 42 }] }));
        rep_map.insert("ok".into(), json!(1.0));
        let bson = encode_bson_map(&rep_map, 0).expect("enc");
        let mut frame = Vec::with_capacity(21 + bson.len());
        for n in [(21 + bson.len()) as i32, 10, 4, 2013, 0] { frame.extend_from_slice(&n.to_le_bytes()); }
        frame.push(0u8);
        frame.extend_from_slice(&bson);
        s.write_all(&frame).await.expect("write");
    });

    let resp = execute_mongo_aggregate(MongoAggregateRequest {
        host: "127.0.0.1".into(), port, database: "shop".into(), collection: "events".into(),
        pipeline_json: r#"[{"$match":{"status":"paid"}},{"$group":{"_id":"$status","total":{"$sum":"$amount"}}}]"#.into(),
        username: String::new(), password: String::new(), use_tls: false, timeout_ms: 3000,
    }).await.expect("agg");
    assert!(resp.ok);
    assert_eq!(resp.result["cursor"]["firstBatch"][0]["total"], json!(42));
}
