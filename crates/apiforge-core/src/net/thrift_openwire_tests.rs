use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;

fn build_thrift_reply(method: &str, msg_type: u32, payload_fields: &[u8], framed: bool) -> Vec<u8> {
    let mut msg = Vec::new();
    msg.extend_from_slice(&(THRIFT_VERSION_1 | msg_type).to_be_bytes());
    msg.extend_from_slice(&(method.len() as u32).to_be_bytes());
    msg.extend_from_slice(method.as_bytes());
    msg.extend_from_slice(&1i32.to_be_bytes());
    msg.extend_from_slice(payload_fields);
    msg.push(0); // STOP
    if framed {
        let mut frame = Vec::with_capacity(4 + msg.len());
        frame.extend_from_slice(&(msg.len() as u32).to_be_bytes());
        frame.extend_from_slice(&msg);
        frame
    } else {
        msg
    }
}

#[tokio::test]
async fn executes_framed_thrift_reply_and_exception_over_loopback() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = listener.accept().await.expect("accept");
        let mut len_b = [0u8; 4];
        s.read_exact(&mut len_b).await.expect("len");
        let mut req_buf = vec![0u8; u32::from_be_bytes(len_b) as usize];
        s.read_exact(&mut req_buf).await.expect("body");
        assert_eq!(&req_buf[..4], &(THRIFT_VERSION_1 | THRIFT_TYPE_CALL).to_be_bytes());

        let mut fields = Vec::new();
        fields.push(11); // STRING
        fields.extend_from_slice(&0i16.to_be_bytes());
        fields.extend_from_slice(&4u32.to_be_bytes());
        fields.extend_from_slice(b"pong");
        fields.push(8); // I32
        fields.extend_from_slice(&1i16.to_be_bytes());
        fields.extend_from_slice(&42i32.to_be_bytes());
        let reply = build_thrift_reply("ping", THRIFT_TYPE_REPLY, &fields, true);
        s.write_all(&reply).await.expect("write");
    });

    let res = execute_thrift_call(ThriftCallRequest {
        host: "127.0.0.1".into(),
        port,
        method_name: "ping".into(),
        framed: true,
        use_tls: false,
        verify_tls: true,
        args_json: r#"{"1":"hello","2":123,"3":true}"#.into(),
        timeout_ms: 3_000,
    })
    .await
    .expect("thrift ok");
    assert!(res.ok);
    assert_eq!(res.reply_type, "REPLY");
    assert_eq!(res.payload.get("0").and_then(Value::as_str), Some("pong"));
    assert_eq!(res.payload.get("1").and_then(Value::as_i64), Some(42));

    let ex_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ex");
    let ex_port = ex_listener.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (mut s, _) = ex_listener.accept().await.expect("accept");
        let mut len_b = [0u8; 4];
        s.read_exact(&mut len_b).await.expect("len");
        let mut req_buf = vec![0u8; u32::from_be_bytes(len_b) as usize];
        s.read_exact(&mut req_buf).await.expect("body");
        let mut fields = Vec::new();
        fields.push(11);
        fields.extend_from_slice(&1i16.to_be_bytes());
        fields.extend_from_slice(&11u32.to_be_bytes());
        fields.extend_from_slice(b"bad method!");
        let reply = build_thrift_reply("bad", THRIFT_TYPE_EXCEPTION, &fields, true);
        s.write_all(&reply).await.expect("write");
    });

    let ex = execute_thrift_call(ThriftCallRequest {
        host: "127.0.0.1".into(),
        port: ex_port,
        method_name: "bad".into(),
        framed: true,
        use_tls: false,
        verify_tls: true,
        args_json: String::new(),
        timeout_ms: 3_000,
    })
    .await
    .expect("thrift ex");
    assert!(!ex.ok);
    assert_eq!(ex.reply_type, "EXCEPTION");
    assert_eq!(ex.error.as_deref(), Some("bad method!"));
}

#[tokio::test]
async fn executes_openwire_probe_and_send_over_loopback() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = listener.local_addr().expect("addr").port();
    tokio::spawn(async move {
        for _ in 0..2 {
            let (mut s, _) = listener.accept().await.expect("accept");
            let mut lbuf = [0u8; 4];
            s.read_exact(&mut lbuf).await.expect("wf len");
            let mut wf = vec![0u8; u32::from_be_bytes(lbuf) as usize];
            s.read_exact(&mut wf).await.expect("wf body");
            assert_eq!(wf[0], 1);
            assert_eq!(&wf[1..9], b"ActiveMQ");

            let mut srv = vec![1u8];
            srv.extend_from_slice(b"ActiveMQ");
            srv.extend_from_slice(&12u32.to_be_bytes());
            srv.extend_from_slice(b"\x00\x00\x00\x16ProviderVersion\x095.18.3");
            let mut framed = Vec::with_capacity(4 + srv.len());
            framed.extend_from_slice(&(srv.len() as u32).to_be_bytes());
            framed.extend_from_slice(&srv);
            s.write_all(&framed).await.expect("write wf");
        }
    });

    let probe = execute_openwire_action(OpenWireActionRequest {
        host: "127.0.0.1".into(),
        port,
        username: String::new(),
        password: String::new(),
        action: "probe".into(),
        destination: String::new(),
        payload: String::new(),
        use_tls: false,
        verify_tls: true,
        timeout_ms: 3_000,
    })
    .await
    .expect("probe");
    assert!(probe.ok);
    assert_eq!(probe.wire_format_version, 12);
    assert_eq!(probe.broker_version, "5.18.3");

    let send = execute_openwire_action(OpenWireActionRequest {
        host: "127.0.0.1".into(),
        port,
        username: "admin".into(),
        password: "secret".into(),
        action: "send".into(),
        destination: "queue://orders".into(),
        payload: "{\"orderId\":99}".into(),
        use_tls: false,
        verify_tls: true,
        timeout_ms: 3_000,
    })
    .await
    .expect("send");
    assert!(send.ok);
    assert!(send.summary.contains("queue://orders"));
}
