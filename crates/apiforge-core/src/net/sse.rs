use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, CONTENT_TYPE};
use tokio::sync::watch;

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, StreamFrame};
use crate::net::http_client::shared_client;
use crate::net::redact::now_ms;

const MAX_SSE_BUFFER_BYTES: usize = 2 * 1024 * 1024;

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
        self.connect_with_redirects(url, method, headers, body, true, on_frame)
            .await
    }

    pub async fn connect_with_redirects<F>(
        self: &Arc<Self>,
        url: &str,
        method: &str,
        headers: &[KeyValueItem],
        body: Option<String>,
        follow_redirects: bool,
        on_frame: F,
    ) -> Result<String, ApiForgeError>
    where
        F: Fn(StreamFrame) + Send + Sync + 'static,
    {
        let client = shared_client(follow_redirects)?;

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

        if let Some(ref b) = body {
            if should_infer_json_content_type(b) && !hdrs.contains_key(CONTENT_TYPE) {
                hdrs.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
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
            let mut buffer: Vec<u8> = Vec::with_capacity(4096);
            let mut event_name = String::from("message");
            let mut event_id = String::new();
            let mut data_lines: Vec<String> = Vec::new();
            let mut pending_data_bytes = 0usize;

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
                                if buffer.len().saturating_add(bytes.len()) > MAX_SSE_BUFFER_BYTES {
                                    emit_sys_frame(
                                        &callback,
                                        &sid,
                                        "error",
                                        "SSE line buffer exceeded 2 MiB safety limit".into(),
                                    );
                                    break;
                                }
                                buffer.extend_from_slice(&bytes);
                                let mut cursor = 0usize;
                                let mut overflow = false;
                                while let Some(rel) = buffer[cursor..].iter().position(|&b| b == b'\n') {
                                    let nl = cursor + rel;
                                    let raw_line = &buffer[cursor..nl];
                                    let trimmed = raw_line.strip_suffix(b"\r").unwrap_or(raw_line);
                                    let line = String::from_utf8_lossy(trimmed);
                                    cursor = nl + 1;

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
                                            pending_data_bytes = 0;
                                            event_name = "message".into();
                                        }
                                    } else if let Some(rest) = line.strip_prefix("event:") {
                                        event_name = rest.trim().to_string();
                                    } else if let Some(rest) = line.strip_prefix("id:") {
                                        event_id = rest.trim().to_string();
                                    } else if let Some(rest) = line.strip_prefix("data:") {
                                        let piece = rest.strip_prefix(' ').unwrap_or(rest);
                                        pending_data_bytes = pending_data_bytes.saturating_add(piece.len());
                                        if pending_data_bytes > MAX_SSE_BUFFER_BYTES {
                                            emit_sys_frame(
                                                &callback,
                                                &sid,
                                                "error",
                                                "SSE event payload exceeded 2 MiB safety limit".into(),
                                            );
                                            overflow = true;
                                            break;
                                        }
                                        data_lines.push(piece.to_string());
                                    }
                                }
                                if cursor > 0 {
                                    buffer.drain(..cursor);
                                }
                                if overflow {
                                    data_lines.clear();
                                    break;
                                }
                            }
                            Some(Err(err)) => {
                                emit_sys_frame(&callback, &sid, "error", err.to_string());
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
            emit_sys_frame(&callback, &sid, "disconnected", "SSE stream closed".into());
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

fn should_infer_json_content_type(body: &str) -> bool {
    let trimmed = body.trim();
    trimmed.starts_with('{') || trimmed.starts_with('[')
}

fn emit_sys_frame<F: Fn(StreamFrame)>(
    callback: &Arc<F>,
    sid: &str,
    event_type: &str,
    payload: String,
) {
    callback(StreamFrame {
        id: uuid::Uuid::new_v4().to_string(),
        session_id: sid.to_string(),
        protocol: "sse".into(),
        direction: "sys".into(),
        event_type: event_type.into(),
        payload,
        timestamp_ms: now_ms(),
    });
}

#[cfg(test)]
mod tests {
    use super::should_infer_json_content_type;

    #[test]
    fn infers_json_content_type_for_json_payloads_only() {
        assert!(should_infer_json_content_type(r#"{"model":"gpt","stream":true}"#));
        assert!(should_infer_json_content_type("  [1, 2, 3] "));
        assert!(!should_infer_json_content_type(""));
        assert!(!should_infer_json_content_type("plain text payload"));
    }
}
