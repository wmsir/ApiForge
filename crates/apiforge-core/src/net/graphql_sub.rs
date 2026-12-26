use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::oneshot;
use tokio::task::AbortHandle;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, connect_async_tls_with_config, Connector::Rustls as TlsWsConnector};

use crate::error::ApiForgeError;
use crate::models::KeyValueItem;
use crate::net::grpc_bidi::build_grpc_tls_config;
use crate::net::redact::now_ms;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const ACK_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_SUB_EVENTS: usize = 500;
const SUB_OP_ID: &str = "1";

fn default_protocol() -> String { "graphql-transport-ws".into() }
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphqlSubOpenRequest {
    pub url: String,
    pub query: String,
    #[serde(default)] pub variables_json: String,
    #[serde(default)] pub operation_name: String,
    #[serde(default)] pub headers: Vec<KeyValueItem>,
    #[serde(default)] pub init_payload_json: String,
    #[serde(default = "default_protocol")] pub protocol: String,
    #[serde(default = "default_true")] pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphqlSubEvent {
    pub id: String,
    pub event_type: String,
    pub payload_json: String,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphqlSubStatus {
    pub session_id: String,
    pub connected: bool,
    pub protocol: String,
    pub url: String,
    pub event_count: usize,
    #[serde(default)] pub error: Option<String>,
}

struct SubSession {
    status: GraphqlSubStatus,
    events: VecDeque<GraphqlSubEvent>,
    close_tx: Option<oneshot::Sender<()>>,
    abort: Option<AbortHandle>,
}

impl SubSession {
    fn push_event(&mut self, event_type: &str, payload: Value) {
        if self.events.len() >= MAX_SUB_EVENTS { self.events.pop_front(); }
        self.status.event_count = self.status.event_count.saturating_add(1);
        self.events.push_back(GraphqlSubEvent {
            id: uuid::Uuid::new_v4().to_string(),
            event_type: event_type.to_string(),
            payload_json: serde_json::to_string(&payload).unwrap_or_else(|_| "{}".into()),
            timestamp_ms: now_ms(),
        });
    }
}

/// Manages live GraphQL Subscription WebSocket sessions (`graphql-transport-ws` & legacy `graphql-ws`).
#[derive(Default)]
pub struct GraphqlSubService {
    sessions: Arc<Mutex<HashMap<String, Arc<Mutex<SubSession>>>>>,
}

fn build_sub_payload(req: &GraphqlSubOpenRequest) -> Result<Value, ApiForgeError> {
    let vars = if req.variables_json.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str::<Value>(req.variables_json.trim())
            .map_err(|e| ApiForgeError::InvalidInput(format!("invalid GraphQL variables JSON: {e}")))?
    };
    let mut obj = serde_json::Map::new();
    obj.insert("query".into(), Value::String(req.query.trim().into()));
    obj.insert("variables".into(), vars);
    if !req.operation_name.trim().is_empty() {
        obj.insert("operationName".into(), Value::String(req.operation_name.trim().into()));
    }
    Ok(Value::Object(obj))
}

impl GraphqlSubService {
    pub async fn open(&self, req: GraphqlSubOpenRequest) -> Result<GraphqlSubStatus, ApiForgeError> {
        let url_str = req.url.trim();
        let parsed = url::Url::parse(url_str).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid GraphQL WS URL: {e}")))?;
        let is_wss = match parsed.scheme() {
            "ws" => false, "wss" => true,
            _ => return Err(ApiForgeError::InvalidUrl("GraphQL subscription URL must use ws:// or wss://".into())),
        };
        if req.query.trim().is_empty() { return Err(ApiForgeError::InvalidInput("GraphQL subscription query is required".into())); }
        let sub_payload = build_sub_payload(&req)?;
        let init_payload: Option<Value> = if req.init_payload_json.trim().is_empty() {
            None
        } else {
            Some(serde_json::from_str(req.init_payload_json.trim())
                .map_err(|e| ApiForgeError::InvalidInput(format!("invalid connection_init payload JSON: {e}")))?)
        };
        let is_legacy = req.protocol.trim().eq_ignore_ascii_case("graphql-ws");
        let protocol = if is_legacy { "graphql-ws" } else { "graphql-transport-ws" };

        let mut ws_req = url_str.into_client_request()
            .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid WebSocket request: {e}")))?;
        if let Ok(pv) = HeaderValue::from_str(protocol) {
            ws_req.headers_mut().insert(HeaderName::from_static("sec-websocket-protocol"), pv);
        }
        for h in req.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
            if let (Ok(n), Ok(v)) = (HeaderName::from_bytes(h.key.trim().as_bytes()), HeaderValue::from_str(&h.value)) {
                ws_req.headers_mut().insert(n, v);
            }
        }

        let (ws_stream, _) = if is_wss && !req.verify_tls {
            let tls_cfg = build_grpc_tls_config(false, "", "", "", &[])?;
            tokio::time::timeout(CONNECT_TIMEOUT, connect_async_tls_with_config(ws_req, None, false, Some(TlsWsConnector(tls_cfg))))
                .await.map_err(|_| ApiForgeError::Stream("GraphQL WS TLS connect timed out".into()))?
                .map_err(|e| ApiForgeError::Stream(format!("GraphQL WS connect failed: {e}")))?
        } else {
            tokio::time::timeout(CONNECT_TIMEOUT, connect_async(ws_req))
                .await.map_err(|_| ApiForgeError::Stream("GraphQL WS connect timed out".into()))?
                .map_err(|e| ApiForgeError::Stream(format!("GraphQL WS connect failed: {e}")))?
        };

        let (mut write, mut read) = ws_stream.split();
        let init_msg = match init_payload {
            Some(p) => json!({ "type": "connection_init", "payload": p }),
            None => json!({ "type": "connection_init" }),
        };
        write.send(Message::Text(init_msg.to_string().into())).await
            .map_err(|e| ApiForgeError::Stream(format!("failed sending connection_init: {e}")))?;

        let ack_wait = async {
            while let Some(item) = read.next().await {
                let msg = item.map_err(|e| ApiForgeError::Stream(format!("GraphQL WS handshake error: {e}")))?;
                match msg {
                    Message::Text(txt) => {
                        let v: Value = serde_json::from_str(&txt).unwrap_or(Value::Null);
                        match v.get("type").and_then(Value::as_str).unwrap_or("") {
                            "connection_ack" => return Ok(()),
                            "ka" => continue,
                            "ping" => { let _ = write.send(Message::Text(r#"{"type":"pong"}"#.into())).await; }
                            "connection_error" => return Err(ApiForgeError::Stream(format!("GraphQL connection_error: {}", v.get("payload").unwrap_or(&v)))),
                            _ => {}
                        }
                    }
                    Message::Close(_) => return Err(ApiForgeError::Stream("GraphQL WS closed before connection_ack".into())),
                    _ => {}
                }
            }
            Err(ApiForgeError::Stream("GraphQL WS stream ended before connection_ack".into()))
        };
        tokio::time::timeout(ACK_TIMEOUT, ack_wait).await
            .map_err(|_| ApiForgeError::Stream("timed out waiting for GraphQL connection_ack".into()))??;

        let sub_msg = json!({ "id": SUB_OP_ID, "type": if is_legacy { "start" } else { "subscribe" }, "payload": sub_payload });
        write.send(Message::Text(sub_msg.to_string().into())).await
            .map_err(|e| ApiForgeError::Stream(format!("failed sending GraphQL subscribe: {e}")))?;

        let session_id = uuid::Uuid::new_v4().to_string();
        let status = GraphqlSubStatus {
            session_id: session_id.clone(), connected: true, protocol: protocol.into(),
            url: url_str.into(), event_count: 0, error: None,
        };
        let (close_tx, mut close_rx) = oneshot::channel::<()>();
        let sess = Arc::new(Mutex::new(SubSession {
            status: status.clone(), events: VecDeque::new(), close_tx: Some(close_tx), abort: None,
        }));
        let sess_bg = Arc::clone(&sess);
        let stop_frame = if is_legacy { r#"{"id":"1","type":"stop"}"# } else { r#"{"id":"1","type":"complete"}"# };

        let abort = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut close_rx => {
                        let _ = write.send(Message::Text(stop_frame.into())).await;
                        let _ = write.send(Message::Close(None)).await;
                        break;
                    }
                    incoming = read.next() => match incoming {
                        Some(Ok(Message::Text(txt))) => {
                            let v: Value = serde_json::from_str(&txt).unwrap_or_else(|_| json!({ "raw": txt.as_str() }));
                            let kind = v.get("type").and_then(Value::as_str).unwrap_or("next");
                            if kind == "ping" { let _ = write.send(Message::Text(r#"{"type":"pong"}"#.into())).await; continue; }
                            if kind == "ka" || kind == "pong" { continue; }
                            let normalized = if kind == "data" { "next".to_string() } else { kind.to_string() };
                            let payload = v.get("payload").cloned().unwrap_or(v);
                            if let Ok(mut s) = sess_bg.lock() {
                                if normalized == "error" { s.status.error = Some(payload.to_string()); }
                                s.push_event(&normalized, payload);
                                if normalized == "complete" { s.status.connected = false; break; }
                            }
                        }
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Err(err)) => {
                            if let Ok(mut s) = sess_bg.lock() {
                                s.status.error = Some(err.to_string());
                                s.push_event("error", json!({ "message": err.to_string() }));
                            }
                            break;
                        }
                        _ => {}
                    }
                }
            }
            if let Ok(mut s) = sess_bg.lock() { s.status.connected = false; }
        }).abort_handle();

        if let Ok(mut s) = sess.lock() { s.abort = Some(abort); }
        if let Ok(mut map) = self.sessions.lock() { map.insert(session_id, sess); }
        Ok(status)
    }

    pub fn poll(&self, session_id: &str) -> Vec<GraphqlSubEvent> {
        let sess = self.sessions.lock().ok().and_then(|m| m.get(session_id).cloned());
        let Some(sess) = sess else { return Vec::new(); };
        sess.lock().map(|mut s| s.events.drain(..).collect()).unwrap_or_default()
    }

    pub fn status(&self, session_id: &str) -> Option<GraphqlSubStatus> {
        let sess = self.sessions.lock().ok().and_then(|m| m.get(session_id).cloned())?;
        sess.lock().ok().map(|s| s.status.clone())
    }

    pub fn close(&self, session_id: &str) -> bool {
        let removed = self.sessions.lock().ok().and_then(|mut m| m.remove(session_id));
        if let Some(sess) = removed {
            if let Ok(mut s) = sess.lock() {
                s.status.connected = false;
                if let Some(tx) = s.close_tx.take() { let _ = tx.send(()); }
                else if let Some(ab) = s.abort.take() { ab.abort(); }
            }
            return true;
        }
        false
    }

    pub fn close_all(&self) {
        let ids: Vec<String> = self.sessions.lock().map(|m| m.keys().cloned().collect()).unwrap_or_default();
        for id in ids { self.close(&id); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;
    use tokio_tungstenite::accept_hdr_async;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

    async fn spawn_mock_gql_ws(expected_proto: &'static str, legacy: bool) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.expect("acc");
            let ws = accept_hdr_async(stream, move |req: &Request, mut resp: Response| {
                let got = req.headers().get("sec-websocket-protocol").and_then(|v| v.to_str().ok()).unwrap_or("");
                assert_eq!(got, expected_proto);
                resp.headers_mut().insert("sec-websocket-protocol", HeaderValue::from_static(expected_proto));
                Ok(resp)
            }).await.expect("ws accept");
            let (mut w, mut r) = ws.split();
            if let Some(Ok(Message::Text(t))) = r.next().await { assert!(t.contains("connection_init")); }
            let _ = w.send(Message::Text(r#"{"type":"connection_ack"}"#.into())).await;
            if let Some(Ok(Message::Text(t))) = r.next().await { assert!(t.contains(if legacy { "start" } else { "subscribe" })); }
            let ev_ty = if legacy { "data" } else { "next" };
            let _ = w.send(Message::Text(format!(r#"{{"id":"1","type":"{ev_ty}","payload":{{"data":{{"tick":42}}}}}}"#).into())).await;
            let _ = w.send(Message::Text(r#"{"id":"1","type":"complete"}"#.into())).await;
        });
        port
    }

    #[tokio::test]
    async fn streams_modern_and_legacy_graphql_subscriptions() {
        let svc = GraphqlSubService::default();
        for (proto, legacy) in [("graphql-transport-ws", false), ("graphql-ws", true)] {
            let port = spawn_mock_gql_ws(proto, legacy).await;
            let st = svc.open(GraphqlSubOpenRequest {
                url: format!("ws://127.0.0.1:{port}/graphql"), query: "subscription { tick }".into(),
                variables_json: "{}".into(), operation_name: "OnTick".into(), headers: vec![],
                init_payload_json: r#"{"auth":"ok"}"#.into(), protocol: proto.into(), verify_tls: true,
            }).await.expect("open");
            assert!(st.connected && st.protocol == proto);
            tokio::time::sleep(Duration::from_millis(80)).await;
            let events = svc.poll(&st.session_id);
            assert!(events.iter().any(|e| e.event_type == "next" && e.payload_json.contains("42")));
            assert!(events.iter().any(|e| e.event_type == "complete"));
            assert!(svc.close(&st.session_id));
        }
        svc.close_all();
    }
}
