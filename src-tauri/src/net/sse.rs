use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT};
use tokio::sync::watch;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, StreamFrame};
use crate::net::redact::now_ms;

#[derive(Default)]
pub struct SseManager {
    sessions: Mutex<HashMap<String, watch::Sender<bool>>>,
}

impl SseManager {
    pub async fn connect<F>(
        self: &Arc<Self>,
        url: &str,
        method: &str,
        headers: &[KeyValueItem],
        body: Option<String>,
        on_frame: F,
    ) -> Result<String, ApiForgeError>
    where
        F: Fn(StreamFrame) + Send + Sync + 'static,
    {
        let client = reqwest::Client::builder()
            .user_agent(concat!("ApiForge-SSE/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|e| ApiForgeError::Stream(e.to_string()))?;

        let http_method = reqwest::Method::from_bytes(method.trim().to_ascii_uppercase().as_bytes())
            .unwrap_or(reqwest::Method::GET);

        let mut hdrs = HeaderMap::new();
        hdrs.insert(ACCEPT, HeaderValue::from_static("text/event-stream"));
        for h in headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(h.key.trim().as_bytes()),
                HeaderValue::from_str(&h.value),
            ) {
                hdrs.insert(name, val);
            }
        }

        let mut req = client.request(http_method, url.trim()).headers(hdrs);
        if let Some(b) = body {
            if !b.is_empty() {
                req = req.body(b);
            }
        }

        let response = req
            .send()
            .await
            .map_err(|e| ApiForgeError::Stream(format!("SSE connect failed: {e}")))?;
        let status = response.status();
        if !status.is_success() {
            return Err(ApiForgeError::Stream(format!("SSE server returned HTTP {status}")));
        }

        let session_id = uuid::Uuid::new_v4().to_string();
        let (cancel_tx, mut cancel_rx) = watch::channel(false);
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(session_id.clone(), cancel_tx);
        }

        let callback = Arc::new(on_frame);
        callback(StreamFrame {
            id: uuid::Uuid::new_v4().to_string(),
            session_id: session_id.clone(),
            protocol: "sse".into(),
            direction: "sys".into(),
            event_type: "connected".into(),
            payload: format!("Subscribed to SSE stream ({url})"),
            timestamp_ms: now_ms(),
        });

        let sid = session_id.clone();
        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            let mut stream = response.bytes_stream();
            let mut buffer = String::new();
            let mut event_name = String::from("message");
            let mut event_id = String::new();
            let mut data_lines: Vec<String> = Vec::new();

            loop {
                tokio::select! {
                    _ = cancel_rx.changed() => {
                        if *cancel_rx.borrow() {
                            break;
                        }
                    }
                    chunk = stream.next() => {
                        match chunk {
                            Some(Ok(bytes)) => {
                                buffer.push_str(&String::from_utf8_lossy(&bytes));
                                while let Some(nl) = buffer.find('\n') {
                                    let line = buffer[..nl].trim_end_matches('\r').to_string();
                                    buffer.drain(..=nl);
                                    if line.is_empty() {
                                        if !data_lines.is_empty() {
                                            let ev_label = if event_id.is_empty() {
                                                event_name.clone()
                                            } else {
                                                format!("{event_name}#{event_id}")
                                            };
                                            callback(StreamFrame {
                                                id: uuid::Uuid::new_v4().to_string(),
                                                session_id: sid.clone(),
                                                protocol: "sse".into(),
                                                direction: "in".into(),
                                                event_type: ev_label,
                                                payload: data_lines.join("\n"),
                                                timestamp_ms: now_ms(),
                                            });
                                            data_lines.clear();
                                            event_name = "message".into();
                                        }
                                    } else if let Some(rest) = line.strip_prefix("event:") {
                                        event_name = rest.trim().to_string();
                                    } else if let Some(rest) = line.strip_prefix("id:") {
                                        event_id = rest.trim().to_string();
                                    } else if let Some(rest) = line.strip_prefix("data:") {
                                        data_lines.push(rest.strip_prefix(' ').unwrap_or(rest).to_string());
                                    }
                                }
                            }
                            Some(Err(err)) => {
                                callback(StreamFrame {
                                    id: uuid::Uuid::new_v4().to_string(),
                                    session_id: sid.clone(),
                                    protocol: "sse".into(),
                                    direction: "sys".into(),
                                    event_type: "error".into(),
                                    payload: err.to_string(),
                                    timestamp_ms: now_ms(),
                                });
                                break;
                            }
                            None => break,
                        }
                    }
                }
            }

            if !data_lines.is_empty() {
                callback(StreamFrame {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: sid.clone(),
                    protocol: "sse".into(),
                    direction: "in".into(),
                    event_type: event_name,
                    payload: data_lines.join("\n"),
                    timestamp_ms: now_ms(),
                });
            }
            if let Ok(mut map) = mgr.sessions.lock() {
                map.remove(&sid);
            }
            callback(StreamFrame {
                id: uuid::Uuid::new_v4().to_string(),
                session_id: sid,
                protocol: "sse".into(),
                direction: "sys".into(),
                event_type: "disconnected".into(),
                payload: "SSE stream closed".into(),
                timestamp_ms: now_ms(),
            });
        });

        Ok(session_id)
    }

    pub fn disconnect(&self, session_id: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            if let Some(tx) = map.remove(session_id) {
                let _ = tx.send(true);
            }
        }
    }

    pub fn disconnect_all(&self) {
        if let Ok(mut map) = self.sessions.lock() {
            for (_, tx) in map.drain() {
                let _ = tx.send(true);
            }
        }
    }
}
