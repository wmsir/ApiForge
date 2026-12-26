use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::{
    amqp_method_id, encode_stomp_frame, execute_amqp_action, execute_stomp_action, push_longstr,
    push_shortstr, read_amqp_frame, read_stomp_frame, write_amqp_frame, write_amqp_method,
    AmqpActionRequest, StompActionRequest, AMQP_HEADER,
};
use crate::net::db_tls::DbStream;

async fn amqp_mock_handshake(s: &mut DbStream, t: Duration) {
    let mut h = [0u8; 8]; s.read_exact(&mut h).await.expect("hdr"); assert_eq!(&h, AMQP_HEADER);
    let mut st = vec![0, 9, 0, 0, 0, 0]; push_longstr(&mut st, b"PLAIN"); push_longstr(&mut st, b"en_US");
    write_amqp_method(s, 0, 10, 10, &st, t).await.expect("start");
    assert_eq!(amqp_method_id(&read_amqp_frame(s, t).await.expect("sok").2).expect("id"), (10, 11));
    write_amqp_method(s, 0, 10, 30, &[0, 16, 0, 2, 0, 0, 0, 0], t).await.expect("tune");
    assert_eq!(amqp_method_id(&read_amqp_frame(s, t).await.expect("tok").2).expect("id"), (10, 31));
    assert_eq!(amqp_method_id(&read_amqp_frame(s, t).await.expect("op").2).expect("id"), (10, 40));
    write_amqp_method(s, 0, 10, 41, &[0], t).await.expect("openok");
    assert_eq!(amqp_method_id(&read_amqp_frame(s, t).await.expect("ch").2).expect("id"), (20, 10));
    write_amqp_method(s, 1, 20, 11, &[0, 0, 0, 0], t).await.expect("chok");
}

#[tokio::test]
async fn executes_amqp_declare_publish_get_and_stomp_send_subscribe() {
    let asrv = TcpListener::bind("127.0.0.1:0").await.expect("bind amqp");
    let aport = asrv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let t = Duration::from_secs(2);
        let (tcp1, _) = asrv.accept().await.expect("acc1"); let mut s1 = DbStream::Plain(tcp1);
        amqp_mock_handshake(&mut s1, t).await;
        assert_eq!(amqp_method_id(&read_amqp_frame(&mut s1, t).await.expect("decl").2).expect("id"), (50, 10));
        let mut dok = Vec::new(); push_shortstr(&mut dok, "jobs"); dok.extend_from_slice(&5u32.to_be_bytes()); dok.extend_from_slice(&2u32.to_be_bytes());
        write_amqp_method(&mut s1, 1, 50, 11, &dok, t).await.expect("declok");

        let (tcp2, _) = asrv.accept().await.expect("acc2"); let mut s2 = DbStream::Plain(tcp2);
        amqp_mock_handshake(&mut s2, t).await;
        assert_eq!(amqp_method_id(&read_amqp_frame(&mut s2, t).await.expect("get").2).expect("id"), (60, 70));
        let mut gok = 1u64.to_be_bytes().to_vec(); gok.push(0); push_shortstr(&mut gok, ""); push_shortstr(&mut gok, "jobs"); gok.extend_from_slice(&3u32.to_be_bytes());
        write_amqp_method(&mut s2, 1, 60, 71, &gok, t).await.expect("getok");
        let mut ch = vec![0, 60, 0, 0]; ch.extend_from_slice(&11u64.to_be_bytes()); ch.extend_from_slice(&[0, 0]);
        write_amqp_frame(&mut s2, 2, 1, &ch, t).await.expect("chdr");
        write_amqp_frame(&mut s2, 3, 1, b"hello-amqp!", t).await.expect("body");
    });

    let base_a = AmqpActionRequest { host: "127.0.0.1".into(), port: aport, vhost: "/".into(), username: "u".into(), password: "p".into(), use_tls: false, verify_tls: true, queue: "jobs".into(), exchange: String::new(), routing_key: String::new(), action: "declare".into(), payload: String::new(), timeout_ms: 3000 };
    let dr = execute_amqp_action(base_a.clone()).await.expect("declare");
    assert!(dr.ok && dr.message_count == Some(5) && dr.queue == "jobs");
    let gr = execute_amqp_action(AmqpActionRequest { action: "get".into(), ..base_a }).await.expect("get");
    assert!(gr.ok && gr.payload.as_deref() == Some("hello-amqp!") && gr.message_count == Some(3));

    let ssrv = TcpListener::bind("127.0.0.1:0").await.expect("bind stomp");
    let sport = ssrv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (tcp1, _) = ssrv.accept().await.expect("s1"); let mut s1 = DbStream::Plain(tcp1); let mut b1 = Vec::new();
        assert_eq!(read_stomp_frame(&mut s1, &mut b1, Duration::from_secs(2)).await.expect("c").expect("cf").command, "CONNECT");
        s1.write_all(&encode_stomp_frame("CONNECTED", &[("version", "1.2")], "")).await.expect("conn");
        let sent = read_stomp_frame(&mut s1, &mut b1, Duration::from_secs(2)).await.expect("snd").expect("sf");
        assert_eq!((sent.command.as_str(), sent.body.as_str()), ("SEND", "ping-stomp"));

        let (tcp2, _) = ssrv.accept().await.expect("s2"); let mut s2 = DbStream::Plain(tcp2); let mut b2 = Vec::new();
        assert_eq!(read_stomp_frame(&mut s2, &mut b2, Duration::from_secs(2)).await.expect("c2").expect("cf2").command, "CONNECT");
        s2.write_all(&encode_stomp_frame("CONNECTED", &[("version", "1.2")], "")).await.expect("conn2");
        assert_eq!(read_stomp_frame(&mut s2, &mut b2, Duration::from_secs(2)).await.expect("sub").expect("sf2").command, "SUBSCRIBE");
        s2.write_all(&encode_stomp_frame("MESSAGE", &[("destination", "/topic/ev"), ("content-length", "9")], "stomp-msg")).await.expect("msg");
    });

    let base_s = StompActionRequest { host: "127.0.0.1".into(), port: sport, login: "g".into(), passcode: "g".into(), use_tls: false, verify_tls: true, destination: "/topic/ev".into(), action: "send".into(), payload: "ping-stomp".into(), content_type: "text/plain".into(), timeout_ms: 1500, max_frames: 1 };
    assert!(execute_stomp_action(base_s.clone()).await.expect("stomp send").ok);
    let sub_r = execute_stomp_action(StompActionRequest { action: "subscribe".into(), ..base_s }).await.expect("stomp sub");
    assert!(sub_r.ok && sub_r.server_version == "1.2" && sub_r.frames.len() == 1 && sub_r.frames[0].body == "stomp-msg");
}
