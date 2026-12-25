use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};
use tokio_tungstenite::tungstenite::Message;

use crate::error::ApiForgeError;
use crate::models::KeyValueItem;
use crate::net::redact::now_ms;

fn default_ns() -> String { "/".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocketIoConnectRequest {
    pub url: String,
    #[serde(default = "default_ns")] pub namespace: String,
    #[serde(default)] pub auth_json: String,
    #[serde(default)] pub headers: Vec<KeyValueItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocketIoEmitRequest {
    pub session_id: String,
    pub event: String,
    #[serde(default)] pub payload_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocketIoFrame {
    pub id: String, pub session_id: String, pub direction: String, pub namespace: String,
    pub event: String, pub payload: String, pub packet_type: String,
    pub size_bytes: usize, pub timestamp_ms: u64,
}

enum SioCmd { Emit { event: String, payload_json: String }, Close }

#[derive(Default)]
pub struct SocketIoManager {
    sessions: Arc<Mutex<HashMap<String, mpsc::UnboundedSender<SioCmd>>>>,
}

/// Normalizes a Socket.IO namespace (`""` or `"/"` -> `"/"`, `"chat"` -> `"/chat"`).
pub fn normalize_namespace(ns: &str) -> String {
    let t = ns.trim();
    if t.is_empty() || t == "/" { return "/".to_string(); }
    let with_lead = if t.starts_with('/') { t.to_string() } else { format!("/{t}") };
    let trimmed = with_lead.trim_end_matches('/');
    if trimmed.is_empty() { "/".to_string() } else { trimmed.to_string() }
}

/// Converts an HTTP(S) or WS(S) base URL into an Engine.IO v4 WebSocket endpoint URL.
pub fn normalize_socketio_url(raw_url: &str) -> Result<String, ApiForgeError> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() { return Err(ApiForgeError::InvalidUrl("Socket.IO URL is required".into())); }
    let mut parsed = url::Url::parse(trimmed)
        .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid Socket.IO URL: {e}")))?;
    match parsed.scheme() {
        "http" => { let _ = parsed.set_scheme("ws"); }
        "https" => { let _ = parsed.set_scheme("wss"); }
        "ws" | "wss" => {}
        other => return Err(ApiForgeError::InvalidUrl(format!("unsupported Socket.IO scheme: {other}"))),
    }
    if parsed.path().is_empty() || parsed.path() == "/" { parsed.set_path("/socket.io/"); }
    let preserved: Vec<(String, String)> = parsed.query_pairs()
        .filter(|(k, _)| k != "EIO" && k != "transport")
        .map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    {
        let mut qp = parsed.query_pairs_mut();
        qp.clear();
        for (k, v) in preserved { qp.append_pair(&k, &v); }
        qp.append_pair("EIO", "4");
        qp.append_pair("transport", "websocket");
    }
    Ok(parsed.to_string())
}

/// Encodes a Socket.IO CONNECT packet (`40[ns,][auth]`).
pub fn encode_sio_connect(namespace: &str, auth_json: &str) -> Result<String, ApiForgeError> {
    let ns = normalize_namespace(namespace);
    let auth_part = if auth_json.trim().is_empty() {
        String::new()
    } else {
        let v: Value = serde_json::from_str(auth_json.trim())
            .map_err(|e| ApiForgeError::InvalidInput(format!("invalid Socket.IO authJson: {e}")))?;
        serde_json::to_string(&v)?
    };
    Ok(if ns == "/" { format!("40{auth_part}") } else { format!("40{ns},{auth_part}") })
}

/// Encodes a Socket.IO EVENT packet (`42[ns,]["event", payload]`).
pub fn encode_sio_event(namespace: &str, event: &str, payload_json: &str) -> Result<String, ApiForgeError> {
    let ev = event.trim();
    if ev.is_empty() { return Err(ApiForgeError::InvalidInput("Socket.IO event name is required".into())); }
    let ns = normalize_namespace(namespace);
    let arr = if payload_json.trim().is_empty() {
        serde_json::to_string(&json!([ev]))?
    } else {
        let val = serde_json::from_str::<Value>(payload_json.trim())
            .unwrap_or_else(|_| Value::String(payload_json.to_string()));
        serde_json::to_string(&json!([ev, val]))?
    };
    Ok(if ns == "/" { format!("42{arr}") } else { format!("42{ns},{arr}") })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedSioPacket {
    pub direction: String, pub namespace: String, pub event: String, pub payload: String,
    pub packet_type: String, pub pong_reply: Option<String>, pub send_connect: bool,
}

/// Decodes a raw Engine.IO v4 / Socket.IO v5 text packet.
pub fn decode_eio_packet(raw: &str, default_ns: &str) -> Option<DecodedSioPacket> {
    let mut chars = raw.chars();
    let eio_type = chars.next()?;
    let rest = chars.as_str();
    let ns = normalize_namespace(default_ns);
    let sys = |event: &str, ptype: &str, pong: Option<String>, conn: bool| DecodedSioPacket {
        direction: "sys".into(), namespace: ns.clone(), event: event.into(),
        payload: rest.to_string(), packet_type: ptype.into(), pong_reply: pong, send_connect: conn,
    };
    match eio_type {
        '0' => Some(sys("eio:open", "open", None, true)),
        '1' => Some(sys("eio:close", "close", None, false)),
        '2' => Some(sys("ping", "ping", Some(format!("3{rest}")), false)),
        '3' => Some(sys("pong", "pong", None, false)),
        '4' => decode_sio_inner(rest, &ns),
        _ => None,
    }
}

fn decode_sio_inner(sio: &str, default_ns: &str) -> Option<DecodedSioPacket> {
    let mut chars = sio.chars();
    let sio_type = chars.next()?;
    let mut rest = chars.as_str();
    if matches!(sio_type, '5' | '6') {
        rest = rest.split_once('-').map_or(rest, |(_, after)| after);
    }
    let ns = if rest.starts_with('/') {
        match rest.split_once(',') {
            Some((n, after)) => { rest = after; n.to_string() }
            None => { let n = rest.to_string(); rest = ""; n }
        }
    } else {
        default_ns.to_string()
    };
    let ack_len = rest.bytes().take_while(u8::is_ascii_digit).count();
    rest = &rest[ack_len..];

    let (dir, ptype, event, payload) = match sio_type {
        '0' => ("sys", "connect", "connect".to_string(), rest.to_string()),
        '1' => ("sys", "disconnect", "disconnect".to_string(), rest.to_string()),
        '2' | '5' => {
            let (ev, pay) = parse_event_array(rest);
            ("in", "event", ev, pay)
        }
        '3' | '6' => ("in", "ack", "ack".to_string(), rest.to_string()),
        '4' => ("sys", "error", "connect_error".to_string(), rest.to_string()),
        _ => ("in", "unknown", "message".to_string(), rest.to_string()),
    };
    Some(DecodedSioPacket {
        direction: dir.into(), namespace: ns, event, payload,
        packet_type: ptype.into(), pong_reply: None, send_connect: false,
    })
}

fn parse_event_array(rest: &str) -> (String, String) {
    if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(rest) {
        let ev = arr.first().and_then(Value::as_str).unwrap_or("message").to_string();
        let pay = match arr.len() {
            0 | 1 => String::new(),
            2 => match &arr[1] { Value::String(s) => s.clone(), v => v.to_string() },
            _ => Value::Array(arr[1..].to_vec()).to_string(),
        };
        (ev, pay)
    } else {
        ("message".to_string(), rest.to_string())
    }
}

fn frame_from(sid: &str, dir: &str, ns: &str, ev_type: (&str, &str), payload: String, size_bytes: usize) -> SocketIoFrame {
    SocketIoFrame {
        id: uuid::Uuid::new_v4().to_string(), session_id: sid.to_string(), direction: dir.to_string(),
        namespace: ns.to_string(), event: ev_type.0.to_string(), payload,
        packet_type: ev_type.1.to_string(), size_bytes, timestamp_ms: now_ms(),
    }
}

impl SocketIoManager {
    pub async fn connect<F: Fn(SocketIoFrame) + Send + Sync + 'static>(
        &self, req: SocketIoConnectRequest, on_frame: F,
    ) -> Result<String, ApiForgeError> {
        let ws_url = normalize_socketio_url(&req.url)?;
        let ns = normalize_namespace(&req.namespace);
        let connect_pkt = encode_sio_connect(&ns, &req.auth_json)?;

        let mut ws_req = ws_url.as_str().into_client_request()
            .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid Socket.IO request: {e}")))?;
        for h in req.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
            if let (Ok(name), Ok(val)) = (HeaderName::from_bytes(h.key.trim().as_bytes()), HeaderValue::from_str(&h.value)) {
                ws_req.headers_mut().insert(name, val);
            }
        }
        let (ws_stream, _) = tokio_tungstenite::connect_async_with_config(ws_req, None, false)
            .await.map_err(|e| ApiForgeError::Stream(format!("Socket.IO connect failed: {e}")))?;

        let session_id = uuid::Uuid::new_v4().to_string();
        let (tx, mut rx) = mpsc::unbounded_channel::<SioCmd>();
        if let Ok(mut map) = self.sessions.lock() { map.insert(session_id.clone(), tx); }

        let (cb, sid, sessions) = (Arc::new(on_frame), session_id.clone(), Arc::clone(&self.sessions));
        tokio::spawn(async move {
            let (mut write, mut read) = ws_stream.split();
            loop {
                tokio::select! {
                    cmd = rx.recv() => match cmd {
                        Some(SioCmd::Emit { event, payload_json }) => {
                            if let Ok(wire) = encode_sio_event(&ns, &event, &payload_json) {
                                let sz = wire.len();
                                if write.send(Message::Text(wire.into())).await.is_err() { break; }
                                cb(frame_from(&sid, "out", &ns, (&event, "event"), payload_json, sz));
                            }
                        }
                        Some(SioCmd::Close) | None => {
                            let disc = if ns == "/" { "41".to_string() } else { format!("41{ns},") };
                            let _ = write.send(Message::Text(disc.into())).await;
                            let _ = write.send(Message::Close(None)).await;
                            break;
                        }
                    },
                    incoming = read.next() => match incoming {
                        Some(Ok(Message::Text(txt))) => {
                            let s = txt.as_str();
                            if let Some(pkt) = decode_eio_packet(s, &ns) {
                                if let Some(pong) = pkt.pong_reply {
                                    if write.send(Message::Text(pong.into())).await.is_err() { break; }
                                }
                                if pkt.send_connect && write.send(Message::Text(connect_pkt.clone().into())).await.is_err() { break; }
                                cb(frame_from(&sid, &pkt.direction, &pkt.namespace, (&pkt.event, &pkt.packet_type), pkt.payload, s.len()));
                            }
                        }
                        Some(Ok(Message::Ping(d))) => { let _ = write.send(Message::Pong(d)).await; }
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Err(e)) => { cb(frame_from(&sid, "sys", &ns, ("error", "error"), e.to_string(), 0)); break; }
                        _ => {}
                    }
                }
            }
            if let Ok(mut map) = sessions.lock() { map.remove(&sid); }
            cb(frame_from(&sid, "sys", &ns, ("disconnect", "disconnect"), "Socket.IO closed".into(), 0));
        });
        Ok(session_id)
    }

    pub fn emit(&self, req: SocketIoEmitRequest) -> Result<(), ApiForgeError> {
        let event = req.event.trim().to_string();
        if event.is_empty() { return Err(ApiForgeError::InvalidInput("Socket.IO event name is required".into())); }
        let map = self.sessions.lock().map_err(|_| ApiForgeError::Stream("lock poisoned".into()))?;
        let tx = map.get(&req.session_id).ok_or_else(|| ApiForgeError::Stream("Socket.IO session not found".into()))?;
        tx.send(SioCmd::Emit { event, payload_json: req.payload_json })
            .map_err(|_| ApiForgeError::Stream("Socket.IO session already closed".into()))
    }

    pub fn disconnect(&self, session_id: &str) {
        let tx = self.sessions.lock().ok().and_then(|mut map| map.remove(session_id));
        if let Some(tx) = tx { let _ = tx.send(SioCmd::Close); }
    }

    pub fn disconnect_all(&self) {
        if let Ok(mut map) = self.sessions.lock() {
            for (_, tx) in map.drain() { let _ = tx.send(SioCmd::Close); }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_urls_and_encodes_packets() {
        assert_eq!(normalize_socketio_url("https://chat.example.com").expect("u1"),
            "wss://chat.example.com/socket.io/?EIO=4&transport=websocket");
        assert_eq!(normalize_socketio_url("http://127.0.0.1:3000/custom?token=1").expect("u2"),
            "ws://127.0.0.1:3000/custom?token=1&EIO=4&transport=websocket");
        assert_eq!(encode_sio_connect("/", "").expect("c1"), "40");
        assert_eq!(encode_sio_connect("admin", r#"{"key":"v"}"#).expect("c2"), r#"40/admin,{"key":"v"}"#);
        assert_eq!(encode_sio_event("/", "chat", r#"{"msg":"hi"}"#).expect("e1"), r#"42["chat",{"msg":"hi"}]"#);
        assert_eq!(encode_sio_event("/room", "ping", "").expect("e2"), r#"42/room,["ping"]"#);
    }

    #[test]
    fn decodes_eio_and_sio_packets() {
        let open = decode_eio_packet(r#"0{"sid":"abc"}"#, "/").expect("open");
        assert!(open.send_connect && open.packet_type == "open");
        assert_eq!(decode_eio_packet("2", "/").expect("ping").pong_reply.as_deref(), Some("3"));
        let ev = decode_eio_packet(r#"42/chat,["msg",{"id":9}]"#, "/").expect("ev");
        assert_eq!((ev.namespace.as_str(), ev.event.as_str(), ev.payload.as_str()), ("/chat", "msg", r#"{"id":9}"#));
        assert_eq!(decode_eio_packet(r#"44{"message":"denied"}"#, "/").expect("err").packet_type, "error");
    }
}
