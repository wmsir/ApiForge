use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};
use tokio_tungstenite::tungstenite::Message;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, StreamFrame};
use crate::net::redact::now_ms;

enum WsCommand {
    SendText(String),
    Close,
}

#[derive(Default)]
pub struct WebSocketManager {
    sessions: Mutex<HashMap<String, mpsc::UnboundedSender<WsCommand>>>,
}

impl WebSocketManager {
    pub async fn connect<F>(
        self: &Arc<Self>,
        url: &str,
        headers: &[KeyValueItem],
        on_frame: F,
    ) -> Result<String, ApiForgeError>
    where
        F: Fn(StreamFrame) + Send + Sync + 'static,
    {
        let mut req = url
            .trim()
            .into_client_request()
            .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid WebSocket URL: {e}")))?;

        for h in headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(h.key.trim().as_bytes()),
                HeaderValue::from_str(&h.value),
            ) {
                req.headers_mut().insert(name, val);
            }
        }

        let (ws_stream, _) = tokio_tungstenite::connect_async(req)
            .await
            .map_err(|e| ApiForgeError::Stream(format!("WebSocket connect failed: {e}")))?;

        let session_id = uuid::Uuid::new_v4().to_string();
        let (tx, mut rx) = mpsc::unbounded_channel::<WsCommand>();
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(session_id.clone(), tx);
        }

        let callback = Arc::new(on_frame);
        callback(StreamFrame {
            id: uuid::Uuid::new_v4().to_string(),
            session_id: session_id.clone(),
            protocol: "ws".into(),
            direction: "sys".into(),
            event_type: "connected".into(),
            payload: format!("Connected to {url}"),
            timestamp_ms: now_ms(),
        });

        let sid = session_id.clone();
        let mgr = Arc::clone(self);
        tokio::spawn(async move {
            let (mut write, mut read) = ws_stream.split();
            loop {
                tokio::select! {
                    cmd = rx.recv() => {
                        match cmd {
                            Some(WsCommand::SendText(text)) => {
                                if write.send(Message::Text(text.clone().into())).await.is_err() {
                                    break;
                                }
                                callback(StreamFrame {
                                    id: uuid::Uuid::new_v4().to_string(),
                                    session_id: sid.clone(),
                                    protocol: "ws".into(),
                                    direction: "out".into(),
                                    event_type: "text".into(),
                                    payload: text,
                                    timestamp_ms: now_ms(),
                                });
                            }
                            Some(WsCommand::Close) | None => {
                                let _ = write.send(Message::Close(None)).await;
                                break;
                            }
                        }
                    }
                    incoming = read.next() => {
                        match incoming {
                            Some(Ok(Message::Text(txt))) => {
                                callback(StreamFrame {
                                    id: uuid::Uuid::new_v4().to_string(),
                                    session_id: sid.clone(),
                                    protocol: "ws".into(),
                                    direction: "in".into(),
                                    event_type: "text".into(),
                                    payload: txt.to_string(),
                                    timestamp_ms: now_ms(),
                                });
                            }
                            Some(Ok(Message::Binary(bin))) => {
                                callback(StreamFrame {
                                    id: uuid::Uuid::new_v4().to_string(),
                                    session_id: sid.clone(),
                                    protocol: "ws".into(),
                                    direction: "in".into(),
                                    event_type: "binary".into(),
                                    payload: format!("<{} bytes binary frame>", bin.len()),
                                    timestamp_ms: now_ms(),
                                });
                            }
                            Some(Ok(Message::Close(_))) | None => break,
                            Some(Err(err)) => {
                                callback(StreamFrame {
                                    id: uuid::Uuid::new_v4().to_string(),
                                    session_id: sid.clone(),
                                    protocol: "ws".into(),
                                    direction: "sys".into(),
                                    event_type: "error".into(),
                                    payload: err.to_string(),
                                    timestamp_ms: now_ms(),
                                });
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
            if let Ok(mut map) = mgr.sessions.lock() {
                map.remove(&sid);
            }
            callback(StreamFrame {
                id: uuid::Uuid::new_v4().to_string(),
                session_id: sid,
                protocol: "ws".into(),
                direction: "sys".into(),
                event_type: "disconnected".into(),
                payload: "WebSocket closed".into(),
                timestamp_ms: now_ms(),
            });
        });

        Ok(session_id)
    }

    pub fn send(&self, session_id: &str, payload: String) -> Result<(), ApiForgeError> {
        let map = self.sessions.lock().map_err(|_| ApiForgeError::Stream("lock poisoned".into()))?;
        let tx = map
            .get(session_id)
            .ok_or_else(|| ApiForgeError::Stream("WebSocket session not found".into()))?;
        tx.send(WsCommand::SendText(payload))
            .map_err(|_| ApiForgeError::Stream("WebSocket session already closed".into()))
    }

    pub fn disconnect(&self, session_id: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            if let Some(tx) = map.remove(session_id) {
                let _ = tx.send(WsCommand::Close);
            }
        }
    }

    pub fn disconnect_all(&self) {
        if let Ok(mut map) = self.sessions.lock() {
            for (_, tx) in map.drain() {
                let _ = tx.send(WsCommand::Close);
            }
        }
    }
}
