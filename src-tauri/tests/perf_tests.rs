use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use apiforge_lib::net::proxy::ProxyService;
use apiforge_lib::net::sse::SseManager;

#[tokio::test]
async fn proxy_streams_large_upstream_response_and_caps_capture_preview() {
    let upstream = TcpListener::bind("127.0.0.1:0").await.expect("bind upstream");
    let up_port = upstream.local_addr().expect("addr").port();
    const TOTAL_BYTES: usize = 256 * 1024;

    let server_task = tokio::spawn(async move {
        if let Ok((mut sock, _)) = upstream.accept().await {
            let mut req_buf = [0u8; 2048];
            let _ = sock.read(&mut req_buf).await;
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {TOTAL_BYTES}\r\nConnection: close\r\n\r\n"
            );
            let _ = sock.write_all(head.as_bytes()).await;
            let block = vec![b'X'; 16 * 1024];
            let mut sent = 0;
            while sent < TOTAL_BYTES {
                let take = (TOTAL_BYTES - sent).min(block.len());
                if sock.write_all(&block[..take]).await.is_err() {
                    break;
                }
                sent += take;
            }
        }
    });

    let proxy = ProxyService::default();
    let status = proxy.start(0, |_| {}).await.expect("start proxy");

    let client = reqwest::Client::builder()
        .proxy(
            reqwest::Proxy::http(format!("http://127.0.0.1:{}", status.port))
                .expect("proxy url"),
        )
        .build()
        .expect("client");

    let resp = client
        .get(format!("http://127.0.0.1:{up_port}/large.bin"))
        .send()
        .await
        .expect("proxy request");
    assert_eq!(resp.status().as_u16(), 200);
    let body = resp.bytes().await.expect("proxy body");
    assert_eq!(body.len(), TOTAL_BYTES);
    assert!(body.iter().all(|&b| b == b'X'));

    let _ = server_task.await;
    let entries = proxy.list_entries();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].size_bytes, TOTAL_BYTES);
    assert_eq!(entries[0].response_body_preview.len(), 8 * 1024);

    proxy.stop();
}

#[tokio::test]
async fn sse_preserves_multibyte_utf8_across_tcp_chunk_boundaries() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind sse");
    let addr = listener.local_addr().expect("addr");

    let server_task = tokio::spawn(async move {
        if let Ok((mut sock, _)) = listener.accept().await {
            let mut req_buf = [0u8; 2048];
            let _ = sock.read(&mut req_buf).await;
            let head = concat!(
                "HTTP/1.1 200 OK\r\n",
                "Content-Type: text/event-stream\r\n",
                "Cache-Control: no-cache\r\n",
                "Connection: close\r\n\r\n"
            );
            let _ = sock.write_all(head.as_bytes()).await;
            let event_bytes = "event: token\ndata: 棱镜接口性能加速\n\n".as_bytes();
            // Deliberately split inside a 3-byte Chinese UTF-8 sequence.
            let split_at = "event: token\ndata: ".len() + 2;
            let _ = sock.write_all(&event_bytes[..split_at]).await;
            let _ = sock.flush().await;
            tokio::time::sleep(Duration::from_millis(25)).await;
            let _ = sock.write_all(&event_bytes[split_at..]).await;
            let _ = sock.flush().await;
        }
    });

    let mgr = Arc::new(SseManager::default());
    let received = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
    let rec_cb = Arc::clone(&received);

    let _sid = mgr
        .connect(&format!("http://{addr}/events"), "GET", &[], None, move |frame| {
            if frame.direction == "in" {
                if let Ok(mut list) = rec_cb.lock() {
                    list.push((frame.event_type, frame.payload));
                }
            }
        })
        .await
        .expect("sse connect");

    for _ in 0..40 {
        if !received.lock().expect("lock").is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let _ = server_task.await;
    let items = received.lock().expect("lock").clone();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].0, "token");
    assert_eq!(items[0].1, "棱镜接口性能加速");
}
