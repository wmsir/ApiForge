use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rustls::{ClientConfig, RootCertStore};
use rustls_pki_types::ServerName;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::sync::mpsc;
use tokio_rustls::TlsConnector;

use crate::error::ApiForgeError;
use crate::net::redact::now_ms;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const READ_BUF_BYTES: usize = 16 * 1024;
const UDP_BUF_BYTES: usize = 65_535;

fn default_utf8() -> String { "utf8".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocketFrame {
    pub id: String,
    pub session_id: String,
    pub protocol: String,
    pub direction: String,
    pub encoding: String,
    pub payload: String,
    pub hex: String,
    pub size_bytes: usize,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocketConnectRequest {
    pub protocol: String,
    pub host: String,
    pub port: u16,
    #[serde(default)]
    pub tls_server_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocketSendRequest {
    pub session_id: String,
    pub payload: String,
    #[serde(default = "default_utf8")]
    pub encoding: String,
}

enum SocketCommand {
    Send { bytes: Vec<u8>, encoding: String, raw_payload: String },
    Close,
}

#[derive(Default)]
pub struct SocketManager {
    sessions: Mutex<HashMap<String, mpsc::UnboundedSender<SocketCommand>>>,
}

fn format_hex_spaced(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(bytes.len().saturating_mul(3));
    for (idx, &b) in bytes.iter().enumerate() {
        if idx > 0 { out.push(' '); }
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn parse_payload_bytes(payload: &str, encoding: &str) -> Result<Vec<u8>, ApiForgeError> {
    if !encoding.eq_ignore_ascii_case("hex") { return Ok(payload.as_bytes().to_vec()); }
    let cleaned: String = payload.replace("0x", "").replace("0X", "")
        .chars().filter(|c| !c.is_whitespace() && !matches!(c, ':' | '-' | ',')).collect();
    if !cleaned.len().is_multiple_of(2) {
        return Err(ApiForgeError::InvalidInput("hex payload must have an even number of digits".into()));
    }
    let mut bytes = Vec::with_capacity(cleaned.len() / 2);
    for idx in (0..cleaned.len()).step_by(2) {
        let byte = u8::from_str_radix(&cleaned[idx..idx + 2], 16)
            .map_err(|_| ApiForgeError::InvalidInput("invalid hex byte in socket payload".into()))?;
        bytes.push(byte);
    }
    Ok(bytes)
}

fn make_frame(sid: &str, proto: &str, dir: &str, enc: &str, payload: String, raw: &[u8]) -> SocketFrame {
    SocketFrame {
        id: uuid::Uuid::new_v4().to_string(),
        session_id: sid.to_string(),
        protocol: proto.to_string(),
        direction: dir.to_string(),
        encoding: enc.to_string(),
        payload,
        hex: format_hex_spaced(raw),
        size_bytes: raw.len(),
        timestamp_ms: now_ms(),
    }
}

fn build_tls_client_config() -> Result<Arc<ClientConfig>, ApiForgeError> {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let cfg = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| ApiForgeError::Stream(format!("TLS protocol setup failed: {e}")))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(cfg))
}

async fn run_stream_loop<S, F>(
    stream: S, mut rx: mpsc::UnboundedReceiver<SocketCommand>, mgr: Arc<SocketManager>,
    sid: String, proto: String, cb: Arc<F>,
) where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    F: Fn(SocketFrame) + Send + Sync + 'static,
{
    let (mut reader, mut writer) = tokio::io::split(stream);
    let mut buf = vec![0u8; READ_BUF_BYTES];
    loop {
        tokio::select! {
            cmd = rx.recv() => match cmd {
                Some(SocketCommand::Send { bytes, encoding, raw_payload }) => {
                    if let Err(err) = writer.write_all(&bytes).await {
                        cb(make_frame(&sid, &proto, "system", "utf8", format!("Write error: {err}"), &[]));
                        break;
                    }
                    let _ = writer.flush().await;
                    cb(make_frame(&sid, &proto, "out", &encoding, raw_payload, &bytes));
                }
                Some(SocketCommand::Close) | None => { let _ = writer.shutdown().await; break; }
            },
            read_res = reader.read(&mut buf) => match read_res {
                Ok(0) => break,
                Ok(n) => {
                    let slice = &buf[..n];
                    cb(make_frame(&sid, &proto, "in", "utf8", String::from_utf8_lossy(slice).into_owned(), slice));
                }
                Err(err) => {
                    cb(make_frame(&sid, &proto, "system", "utf8", format!("Read error: {err}"), &[]));
                    break;
                }
            }
        }
    }
    if let Ok(mut map) = mgr.sessions.lock() { map.remove(&sid); }
    cb(make_frame(&sid, &proto, "system", "utf8", "Socket disconnected".into(), &[]));
}

impl SocketManager {
    pub async fn connect<F>(self: &Arc<Self>, req: SocketConnectRequest, on_frame: F) -> Result<String, ApiForgeError>
    where
        F: Fn(SocketFrame) + Send + Sync + 'static,
    {
        let proto = req.protocol.trim().to_ascii_lowercase();
        let host = req.host.trim().to_string();
        if host.is_empty() || req.port == 0 {
            return Err(ApiForgeError::InvalidInput("host and port are required".into()));
        }
        if !matches!(proto.as_str(), "tcp" | "tls" | "udp") {
            return Err(ApiForgeError::InvalidInput(format!("unsupported socket protocol: {proto}")));
        }
        let session_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = mpsc::unbounded_channel::<SocketCommand>();
        let cb = Arc::new(on_frame);

        match proto.as_str() {
            "tcp" => {
                let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host.as_str(), req.port)))
                    .await.map_err(|_| ApiForgeError::Stream("TCP connection timed out".into()))?
                    .map_err(|e| ApiForgeError::Stream(format!("TCP connect failed: {e}")))?;
                if let Ok(mut map) = self.sessions.lock() { map.insert(session_id.clone(), tx); }
                cb(make_frame(&session_id, &proto, "system", "utf8", format!("Connected (tcp) to {host}:{}", req.port), &[]));
                tokio::spawn(run_stream_loop(stream, rx, Arc::clone(self), session_id.clone(), proto, cb));
            }
            "tls" => {
                let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host.as_str(), req.port)))
                    .await.map_err(|_| ApiForgeError::Stream("TLS TCP connection timed out".into()))?
                    .map_err(|e| ApiForgeError::Stream(format!("TLS TCP connect failed: {e}")))?;
                let sni = req.tls_server_name.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(&host).to_string();
                let server_name = ServerName::try_from(sni)
                    .map_err(|e| ApiForgeError::InvalidInput(format!("invalid TLS server name: {e}")))?;
                let tls_stream = tokio::time::timeout(CONNECT_TIMEOUT, TlsConnector::from(build_tls_client_config()?).connect(server_name, tcp))
                    .await.map_err(|_| ApiForgeError::Stream("TLS handshake timed out".into()))?
                    .map_err(|e| ApiForgeError::Stream(format!("TLS handshake failed: {e}")))?;
                if let Ok(mut map) = self.sessions.lock() { map.insert(session_id.clone(), tx); }
                cb(make_frame(&session_id, &proto, "system", "utf8", format!("Connected (tls) to {host}:{}", req.port), &[]));
                tokio::spawn(run_stream_loop(tls_stream, rx, Arc::clone(self), session_id.clone(), proto, cb));
            }
            _ => {
                let bind_addr = if host.contains(':') { "[::]:0" } else { "0.0.0.0:0" };
                let sock = UdpSocket::bind(bind_addr).await.map_err(|e| ApiForgeError::Stream(format!("UDP bind failed: {e}")))?;
                sock.connect((host.as_str(), req.port)).await.map_err(|e| ApiForgeError::Stream(format!("UDP connect failed: {e}")))?;
                if let Ok(mut map) = self.sessions.lock() { map.insert(session_id.clone(), tx); }
                cb(make_frame(&session_id, &proto, "system", "utf8", format!("Connected (udp) to {host}:{}", req.port), &[]));
                let (mgr, sid, mut udp_rx) = (Arc::clone(self), session_id.clone(), rx);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; UDP_BUF_BYTES];
                    loop {
                        tokio::select! {
                            cmd = udp_rx.recv() => match cmd {
                                Some(SocketCommand::Send { bytes, encoding, raw_payload }) => {
                                    if let Err(err) = sock.send(&bytes).await {
                                        cb(make_frame(&sid, &proto, "system", "utf8", format!("UDP send error: {err}"), &[]));
                                        break;
                                    }
                                    cb(make_frame(&sid, &proto, "out", &encoding, raw_payload, &bytes));
                                }
                                Some(SocketCommand::Close) | None => break,
                            },
                            recv_res = sock.recv(&mut buf) => match recv_res {
                                Ok(n) => {
                                    let sl = &buf[..n];
                                    cb(make_frame(&sid, &proto, "in", "utf8", String::from_utf8_lossy(sl).into_owned(), sl));
                                }
                                Err(err) => {
                                    cb(make_frame(&sid, &proto, "system", "utf8", format!("UDP recv error: {err}"), &[]));
                                    break;
                                }
                            }
                        }
                    }
                    if let Ok(mut map) = mgr.sessions.lock() { map.remove(&sid); }
                    cb(make_frame(&sid, &proto, "system", "utf8", "Socket disconnected".into(), &[]));
                });
            }
        }
        Ok(session_id)
    }

    pub fn send(&self, req: SocketSendRequest) -> Result<(), ApiForgeError> {
        let encoding = if req.encoding.eq_ignore_ascii_case("hex") { "hex".to_string() } else { "utf8".to_string() };
        let bytes = parse_payload_bytes(&req.payload, &encoding)?;
        let map = self.sessions.lock().map_err(|_| ApiForgeError::Stream("socket lock poisoned".into()))?;
        let tx = map.get(&req.session_id).ok_or_else(|| ApiForgeError::Stream("socket session not found".into()))?;
        tx.send(SocketCommand::Send { bytes, encoding, raw_payload: req.payload })
            .map_err(|_| ApiForgeError::Stream("socket session already closed".into()))
    }

    pub fn disconnect(&self, session_id: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            if let Some(tx) = map.remove(session_id) { let _ = tx.send(SocketCommand::Close); }
        }
    }

    pub fn disconnect_all(&self) {
        if let Ok(mut map) = self.sessions.lock() {
            for (_, tx) in map.drain() { let _ = tx.send(SocketCommand::Close); }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn tcp_loopback_echo_roundtrip_utf8_and_hex() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let echo_srv = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                while let Ok(n) = sock.read(&mut buf).await {
                    if n == 0 || sock.write_all(&buf[..n]).await.is_err() { break; }
                }
            }
        });
        let mgr = Arc::new(SocketManager::default());
        let frames = Arc::new(Mutex::new(Vec::<SocketFrame>::new()));
        let sink = Arc::clone(&frames);
        let sid = mgr.connect(
            SocketConnectRequest { protocol: "tcp".into(), host: "127.0.0.1".into(), port, tls_server_name: None },
            move |f| { if let Ok(mut v) = sink.lock() { v.push(f); } },
        ).await.expect("connect");
        mgr.send(SocketSendRequest { session_id: sid.clone(), payload: "PING".into(), encoding: "utf8".into() }).expect("utf8");
        mgr.send(SocketSendRequest { session_id: sid.clone(), payload: "48 69".into(), encoding: "hex".into() }).expect("hex");
        tokio::time::sleep(Duration::from_millis(120)).await;
        mgr.disconnect(&sid);
        tokio::time::sleep(Duration::from_millis(60)).await;
        let captured = frames.lock().expect("lock").clone();
        let inbound: String = captured.iter().filter(|f| f.direction == "in").map(|f| f.payload.as_str()).collect();
        assert!(inbound.contains("PING") && inbound.contains("Hi"));
        assert!(captured.iter().any(|f| f.direction == "in" && f.hex.contains("50 49 4E 47")));
        let _ = echo_srv.await;
    }
}
