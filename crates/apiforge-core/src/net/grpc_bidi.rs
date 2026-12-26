use std::collections::HashMap;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::BodyExt;
use hyper::body::{Body, Frame, Incoming};
use hyper::client::conn::http2::SendRequest;
use hyper::header::{HeaderName, HeaderValue};
use hyper::{Method, Request, Version};
use hyper_util::rt::{TokioExecutor, TokioIo};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::{ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};
use rustls_pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio::task::AbortHandle;
use tokio_rustls::TlsConnector;

use crate::error::ApiForgeError;
use crate::models::KeyValueItem;
use crate::net::grpc_advanced::{decompress_grpc_frame, resolve_proto_imports, GrpcStreamFrame};
use crate::net::grpc_client::encode_grpc_frame;
use crate::net::proto_codec::{decode_proto_to_json, encode_json_to_proto, parse_proto_schema, ProtoSchema};
use crate::net::redact::now_ms;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_BIDI_FRAME_BYTES: usize = 16 * 1024 * 1024;
const MAX_BIDI_BUFFER_BYTES: usize = 32 * 1024 * 1024;
const MAX_PEM_BYTES: u64 = 2 * 1024 * 1024;

type FrameResult = Result<Frame<Bytes>, std::io::Error>;
type SessionMap = Arc<Mutex<HashMap<String, BidiSession>>>;
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcBidiOpenRequest {
    pub endpoint: String,
    #[serde(default)] pub proto_source: String,
    #[serde(default)] pub proto_imports: HashMap<String, String>,
    pub service_name: String,
    pub method_name: String,
    #[serde(default)] pub metadata: Vec<KeyValueItem>,
    #[serde(default = "default_true")] pub verify_tls: bool,
    #[serde(default)] pub client_cert_path: String,
    #[serde(default)] pub client_key_path: String,
    #[serde(default)] pub ca_cert_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcBidiSendRequest { pub session_id: String, #[serde(default)] pub message_json: String }

struct ChannelBody { rx: mpsc::UnboundedReceiver<FrameResult> }
impl Body for ChannelBody {
    type Data = Bytes;
    type Error = std::io::Error;
    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<FrameResult>> { self.rx.poll_recv(cx) }
}

struct BidiSession {
    body_tx: Option<mpsc::UnboundedSender<FrameResult>>,
    schema: ProtoSchema, input_type: Option<String>,
    conn_abort: AbortHandle, reader_abort: AbortHandle,
}

struct ReaderCtx {
    schema: ProtoSchema, output_type: Option<String>,
    sessions: SessionMap, session_id: String, conn_abort: AbortHandle,
}

#[derive(Debug)]
struct NoCertVerifier { schemes: Vec<SignatureScheme> }
impl ServerCertVerifier for NoCertVerifier {
    fn verify_server_cert(&self, _e: &CertificateDer<'_>, _i: &[CertificateDer<'_>], _s: &ServerName<'_>, _o: &[u8], _n: UnixTime) -> Result<ServerCertVerified, rustls::Error> { Ok(ServerCertVerified::assertion()) }
    fn verify_tls12_signature(&self, _m: &[u8], _c: &CertificateDer<'_>, _d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> { Ok(HandshakeSignatureValid::assertion()) }
    fn verify_tls13_signature(&self, _m: &[u8], _c: &CertificateDer<'_>, _d: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> { Ok(HandshakeSignatureValid::assertion()) }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> { self.schemes.clone() }
}

fn read_pem_file(path_str: &str, label: &str) -> Result<Vec<u8>, ApiForgeError> {
    let trimmed = path_str.trim();
    if trimmed.is_empty() { return Err(ApiForgeError::InvalidInput(format!("{label} path is required"))); }
    let meta = std::fs::metadata(Path::new(trimmed)).map_err(|e| ApiForgeError::InvalidInput(format!("cannot read {label}: {e}")))?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_PEM_BYTES {
        return Err(ApiForgeError::InvalidInput(format!("{label} must be a non-empty file <= 2 MiB")));
    }
    std::fs::read(trimmed).map_err(|e| ApiForgeError::InvalidInput(format!("failed reading {label}: {e}")))
}

pub(crate) fn build_grpc_tls_config(
    verify_tls: bool, ca_cert_path: &str, client_cert_path: &str, client_key_path: &str, alpn: &[&[u8]],
) -> Result<Arc<ClientConfig>, ApiForgeError> {
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let schemes = provider.signature_verification_algorithms.supported_schemes();
    let builder = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| ApiForgeError::Stream(format!("gRPC TLS protocol setup failed: {e}")))?;
    let wants_auth = if verify_tls {
        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        if !ca_cert_path.trim().is_empty() {
            let raw = read_pem_file(ca_cert_path, "CA certificate PEM")?;
            let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(&raw)
                .collect::<Result<_, _>>().map_err(|e| ApiForgeError::InvalidInput(format!("invalid CA PEM: {e}")))?;
            if certs.is_empty() || roots.add_parsable_certificates(certs).0 == 0 {
                return Err(ApiForgeError::InvalidInput("CA certificate PEM contains no valid certificates".into()));
            }
        }
        builder.with_root_certificates(roots)
    } else {
        builder.dangerous().with_custom_certificate_verifier(Arc::new(NoCertVerifier { schemes }))
    };
    let mut cfg = if !client_cert_path.trim().is_empty() || !client_key_path.trim().is_empty() {
        let cert_raw = read_pem_file(client_cert_path, "client certificate PEM")?;
        let key_raw = read_pem_file(client_key_path, "client private key PEM")?;
        let chain: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(&cert_raw)
            .collect::<Result<_, _>>().map_err(|e| ApiForgeError::InvalidInput(format!("invalid client cert PEM: {e}")))?;
        if chain.is_empty() { return Err(ApiForgeError::InvalidInput("client certificate PEM has no certificates".into())); }
        let key = PrivateKeyDer::from_pem_slice(&key_raw).map_err(|e| ApiForgeError::InvalidInput(format!("invalid client key PEM: {e}")))?;
        wants_auth.with_client_auth_cert(chain, key).map_err(|e| ApiForgeError::InvalidInput(format!("gRPC mTLS identity failed: {e}")))?
    } else {
        wants_auth.with_no_client_auth()
    };
    cfg.alpn_protocols = alpn.iter().map(|p| p.to_vec()).collect();
    Ok(Arc::new(cfg))
}

fn encode_bidi_message(schema: &ProtoSchema, input_type: Option<&str>, message_json: &str) -> Result<Vec<u8>, ApiForgeError> {
    let trimmed = if message_json.trim().is_empty() { "{}" } else { message_json.trim() };
    let val: Value = serde_json::from_str(trimmed).map_err(|e| ApiForgeError::InvalidInput(format!("invalid gRPC message JSON: {e}")))?;
    let wire = match input_type { Some(ty) if !ty.is_empty() => encode_json_to_proto(schema, ty, &val)?, _ => Vec::new() };
    Ok(encode_grpc_frame(&wire))
}

fn build_grpc_h2_request(uri: &str, metadata: &[KeyValueItem], body: ChannelBody) -> Result<Request<ChannelBody>, ApiForgeError> {
    let mut builder = Request::builder()
        .method(Method::POST).uri(uri).version(Version::HTTP_2)
        .header("content-type", "application/grpc").header("te", "trailers")
        .header("grpc-accept-encoding", "gzip, identity").header("user-agent", concat!("ApiForge/", env!("CARGO_PKG_VERSION")));
    for item in metadata.iter().filter(|m| m.enabled && !m.key.trim().is_empty()) {
        let lower = item.key.trim().to_ascii_lowercase();
        if lower.starts_with(':') || matches!(lower.as_str(), "host" | "connection" | "transfer-encoding" | "keep-alive" | "upgrade") { continue; }
        if let (Ok(n), Ok(v)) = (HeaderName::from_bytes(lower.as_bytes()), HeaderValue::from_str(&item.value)) { builder = builder.header(n, v); }
    }
    builder.body(body).map_err(|e| ApiForgeError::Http(format!("failed to build gRPC HTTP/2 request: {e}")))
}

async fn handshake_h2<T: AsyncRead + AsyncWrite + Unpin + Send + 'static>(stream: T) -> Result<(SendRequest<ChannelBody>, AbortHandle), ApiForgeError> {
    let (mut sender, conn) = tokio::time::timeout(
        CONNECT_TIMEOUT, hyper::client::conn::http2::handshake(TokioExecutor::new(), TokioIo::new(stream)),
    )
    .await.map_err(|_| ApiForgeError::Stream("gRPC HTTP/2 handshake timed out".into()))?
    .map_err(|e| ApiForgeError::Stream(format!("gRPC HTTP/2 handshake failed: {e}")))?;
    let conn_abort = tokio::spawn(async move { let _ = conn.await; }).abort_handle();
    if let Err(err) = sender.ready().await {
        conn_abort.abort();
        return Err(ApiForgeError::Stream(format!("gRPC HTTP/2 connection not ready: {err}")));
    }
    Ok((sender, conn_abort))
}

async fn run_bidi_reader<F: Fn(GrpcStreamFrame) + Send + Sync + 'static>(
    mut sender: SendRequest<ChannelBody>, request: Request<ChannelBody>, ctx: ReaderCtx, on_frame: Arc<F>,
) {
    if let Ok(resp) = sender.send_request(request).await {
        let mut body: Incoming = resp.into_body();
        let (sc_opt, out_ty) = ((!ctx.schema.messages.is_empty()).then_some(&ctx.schema), ctx.output_type.as_deref());
        let (mut pending, mut idx) = (Vec::<u8>::new(), 0usize);
        'outer: while let Some(Ok(frame)) = body.frame().await {
            let Some(data) = frame.data_ref() else { continue };
            if pending.len().saturating_add(data.len()) > MAX_BIDI_BUFFER_BYTES { break; }
            pending.extend_from_slice(data);
            while pending.len() >= 5 {
                let (flag, len) = (pending[0], u32::from_be_bytes([pending[1], pending[2], pending[3], pending[4]]) as usize);
                if len > MAX_BIDI_FRAME_BYTES { break 'outer; }
                if pending.len() < 5usize.saturating_add(len) { break; }
                let raw: Vec<u8> = pending.drain(..5 + len).collect();
                if (flag & 0x80) != 0 { continue; }
                let Ok(msg) = decompress_grpc_frame(flag, &raw[5..]) else { break 'outer; };
                let dec = if msg.is_empty() { Value::Object(Default::default()) } else { decode_proto_to_json(&msg, sc_opt, out_ty) };
                on_frame(GrpcStreamFrame {
                    index: idx, payload_json: serde_json::to_string(&dec).unwrap_or_else(|_| "{}".into()),
                    size_bytes: msg.len(), timestamp_ms: now_ms(),
                });
                idx += 1;
            }
        }
    }
    drop(sender);
    ctx.conn_abort.abort();
    if let Ok(mut map) = ctx.sessions.lock() { map.remove(&ctx.session_id); }
}

/// Manages interactive bidirectional gRPC HTTP/2 streaming sessions.
#[derive(Default)]
pub struct GrpcBidiManager { sessions: SessionMap }

impl GrpcBidiManager {
    pub async fn open<F: Fn(GrpcStreamFrame) + Send + Sync + 'static>(&self, req: GrpcBidiOpenRequest, on_frame: F) -> Result<String, ApiForgeError> {
        let ep = req.endpoint.trim().trim_end_matches('/');
        let parsed = url::Url::parse(ep).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid gRPC endpoint: {e}")))?;
        let is_tls = match parsed.scheme() { "http" => false, "https" => true, _ => return Err(ApiForgeError::InvalidUrl("gRPC endpoint must use http:// or https://".into())) };
        let host = parsed.host_str().filter(|h| !h.is_empty()).ok_or_else(|| ApiForgeError::InvalidUrl("gRPC endpoint is missing host".into()))?;
        let (svc, meth) = (req.service_name.trim(), req.method_name.trim());
        if svc.is_empty() || meth.is_empty() { return Err(ApiForgeError::InvalidInput("serviceName and methodName are required".into())); }

        let port = parsed.port_or_known_default().unwrap_or(if is_tls { 443 } else { 80 });
        let connect_host = host.trim_start_matches('[').trim_end_matches(']');
        let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((connect_host, port)))
            .await.map_err(|_| ApiForgeError::Stream("gRPC TCP connection timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("gRPC TCP connect failed: {e}")))?;

        let (sender, conn_abort) = if is_tls {
            let sni = ServerName::try_from(connect_host.to_string()).map_err(|e| ApiForgeError::InvalidInput(format!("invalid gRPC TLS host: {e}")))?;
            let tls_cfg = build_grpc_tls_config(req.verify_tls, &req.ca_cert_path, &req.client_cert_path, &req.client_key_path, &[b"h2".as_slice()])?;
            let tls = tokio::time::timeout(CONNECT_TIMEOUT, TlsConnector::from(tls_cfg).connect(sni, tcp))
                .await.map_err(|_| ApiForgeError::Stream("gRPC TLS handshake timed out".into()))?
                .map_err(|e| ApiForgeError::Stream(format!("gRPC TLS handshake failed: {e}")))?;
            handshake_h2(tls).await?
        } else { handshake_h2(tcp).await? };

        let schema = parse_proto_schema(&resolve_proto_imports(&req.proto_source, &req.proto_imports));
        let full_svc = if !schema.package.is_empty() && !svc.contains('.') { format!("{}.{svc}", schema.package) } else { svc.into() };
        let short_svc = svc.rsplit('.').next().unwrap_or(svc);
        let matched = schema.services.iter().find(|s| s.name == svc || s.name == short_svc).and_then(|s| s.methods.iter().find(|m| m.name == meth));
        let (input_type, output_type) = (matched.map(|m| m.input_type.clone()), matched.map(|m| m.output_type.clone()));

        let authority = match parsed.port() { Some(p) => format!("{host}:{p}"), None => host.to_string() };
        let uri = format!("{}://{authority}/{full_svc}/{meth}", parsed.scheme());
        let (body_tx, body_rx) = mpsc::unbounded_channel::<FrameResult>();
        let request = match build_grpc_h2_request(&uri, &req.metadata, ChannelBody { rx: body_rx }) {
            Ok(r) => r, Err(err) => { conn_abort.abort(); return Err(err); }
        };

        let session_id = uuid::Uuid::new_v4().to_string();
        let Ok(mut map) = self.sessions.lock() else { conn_abort.abort(); return Err(ApiForgeError::Stream("gRPC bidi lock poisoned".into())); };
        let reader_ctx = ReaderCtx { schema: schema.clone(), output_type, sessions: Arc::clone(&self.sessions), session_id: session_id.clone(), conn_abort: conn_abort.clone() };
        let reader_abort = tokio::spawn(run_bidi_reader(sender, request, reader_ctx, Arc::new(on_frame))).abort_handle();
        map.insert(session_id.clone(), BidiSession { body_tx: Some(body_tx), schema, input_type, conn_abort, reader_abort });
        Ok(session_id)
    }

    pub fn send(&self, req: GrpcBidiSendRequest) -> Result<(), ApiForgeError> {
        let map = self.sessions.lock().map_err(|_| ApiForgeError::Stream("gRPC bidi lock poisoned".into()))?;
        let sess = map.get(&req.session_id).ok_or_else(|| ApiForgeError::Stream("gRPC bidi session not found".into()))?;
        let tx = sess.body_tx.as_ref().ok_or_else(|| ApiForgeError::Stream("gRPC client stream already half-closed".into()))?;
        let framed = encode_bidi_message(&sess.schema, sess.input_type.as_deref(), &req.message_json)?;
        tx.send(Ok(Frame::data(Bytes::from(framed)))).map_err(|_| ApiForgeError::Stream("gRPC bidi session already closed".into()))
    }

    /// Drops the client body sender so the server sees `END_STREAM` while server frames keep flowing.
    pub fn half_close(&self, session_id: &str) -> Result<(), ApiForgeError> {
        let mut map = self.sessions.lock().map_err(|_| ApiForgeError::Stream("gRPC bidi lock poisoned".into()))?;
        map.get_mut(session_id).ok_or_else(|| ApiForgeError::Stream("gRPC bidi session not found".into()))?.body_tx.take();
        Ok(())
    }

    pub fn close(&self, session_id: &str) {
        if let Ok(mut map) = self.sessions.lock() { if let Some(s) = map.remove(session_id) { s.reader_abort.abort(); s.conn_abort.abort(); } }
    }

    pub fn close_all(&self) {
        if let Ok(mut map) = self.sessions.lock() { for (_, s) in map.drain() { s.reader_abort.abort(); s.conn_abort.abort(); } }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn validates_bidi_encoding_mtls_errors_and_lifecycle() {
        let proto = "package chat; service Chat { rpc Talk(stream Msg) returns (stream Msg); } message Msg { string text = 1; }";
        let schema = parse_proto_schema(proto);
        let framed = encode_bidi_message(&schema, Some("Msg"), r#"{"text":"hi"}"#).expect("encode");
        let len = u32::from_be_bytes([framed[1], framed[2], framed[3], framed[4]]) as usize;
        assert_eq!((framed[0], len), (0, framed.len() - 5));
        assert_eq!(decode_proto_to_json(&framed[5..], Some(&schema), Some("Msg"))["text"], "hi");
        assert!(encode_bidi_message(&schema, Some("Msg"), "{bad json").is_err());

        let mgr = GrpcBidiManager::default();
        let bad = GrpcBidiOpenRequest {
            endpoint: "ftp://invalid".into(), proto_source: proto.into(), proto_imports: HashMap::new(),
            service_name: "Chat".into(), method_name: "Talk".into(), metadata: vec![], verify_tls: true,
            client_cert_path: String::new(), client_key_path: String::new(), ca_cert_path: String::new(),
        };
        assert!(mgr.open(bad, |_| {}).await.is_err());
        assert!(mgr.send(GrpcBidiSendRequest { session_id: "missing".into(), message_json: "{}".into() }).is_err());
        assert!(mgr.half_close("missing").is_err());
        assert!(build_grpc_tls_config(true, "", "", "", &[b"h2".as_slice()]).is_ok() && build_grpc_tls_config(false, "", "", "", &[b"h2".as_slice()]).is_ok());
        let dir = tempfile::tempdir().expect("tmp");
        let generated = rcgen::generate_simple_self_signed(vec!["localhost".into()]).expect("rcgen");
        let (cp, kp) = (dir.path().join("c.pem"), dir.path().join("k.pem"));
        std::fs::write(&cp, generated.cert.pem()).expect("cert");
        std::fs::write(&kp, generated.key_pair.serialize_pem()).expect("key");
        let (cs, ks) = (cp.display().to_string(), kp.display().to_string());
        assert!(build_grpc_tls_config(true, &cs, &cs, &ks, &[b"h2".as_slice()]).is_ok());
        assert!(build_grpc_tls_config(true, "", &cs, "", &[b"h2".as_slice()]).is_err());
        mgr.close_all();
    }
}
