use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use bytes::Bytes;
use http_body_util::{BodyExt, Full, LengthLimitError, Limited};
use hyper::body::Incoming;
use hyper::header::{HeaderName, HeaderValue};
use hyper::server::conn::http2::Builder as H2ServerBuilder;
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode, Uri};
use hyper_util::rt::{TokioExecutor, TokioIo};
use rustls::ServerConfig;
use rustls_pki_types::{CertificateDer, PrivateKeyDer};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::proxy_http::{ParsedHttpRequest, MAX_REQ_BYTES};
use crate::net::proxy_pipeline::execute_http_pipeline;
use crate::net::proxy_tunnel::ProxyContext;
use crate::net::redact::{sanitize_header_name, sanitize_header_value};

const MAX_H2_RESPONSE_CAPTURE_BYTES: usize = 20 * 1024 * 1024;

/// Builds a TLS `ServerConfig` advertising ALPN `h2` and `http/1.1` for HTTPS MITM inspection.
#[allow(dead_code)]
pub fn build_mitm_server_config_alpn(
    cert_der: CertificateDer<'static>,
    key_der: PrivateKeyDer<'static>,
) -> Result<Arc<ServerConfig>, ApiForgeError> {
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut cfg = ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| ApiForgeError::Server(format!("H2 MITM TLS protocol error: {e}")))?
        .with_no_client_auth()
        .with_single_cert(vec![cert_der], key_der)
        .map_err(|e| ApiForgeError::Server(format!("H2 MITM TLS cert error: {e}")))?;
    cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(Arc::new(cfg))
}

/// Serves multiplexed HTTP/2 MITM requests on an accepted `TlsStream` through the full proxy pipeline.
pub(crate) async fn serve_mitm_h2_stream(
    tls_stream: tokio_rustls::server::TlsStream<TcpStream>,
    host: String,
    port: u16,
    process_name: String,
    ctx: Arc<ProxyContext>,
) {
    let io = TokioIo::new(tls_stream);
    let host = Arc::new(host);
    let process_name = Arc::new(process_name);
    let service = service_fn(move |req: Request<Incoming>| {
        let (host, process_name, ctx) = (Arc::clone(&host), Arc::clone(&process_name), Arc::clone(&ctx));
        async move { Ok::<Response<Full<Bytes>>, Infallible>(handle_h2_request(req, &host, port, &process_name, ctx).await) }
    });
    let _ = H2ServerBuilder::new(TokioExecutor::new()).serve_connection(io, service).await;
}

async fn handle_h2_request(
    req: Request<Incoming>, host: &str, port: u16, process_name: &str, ctx: Arc<ProxyContext>,
) -> Response<Full<Bytes>> {
    let (parts, body) = req.into_parts();
    let mut headers: Vec<(String, String)> = parts.headers.iter().filter_map(|(k, v)| {
        let name = sanitize_header_name(k.as_str());
        (!name.is_empty()).then(|| (name, sanitize_header_value(v.to_str().unwrap_or(""))))
    }).collect();
    let full_url = reconstruct_h2_url(&parts.uri, &headers, host, port);
    if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("host")) {
        headers.push(("host".into(), format_authority(host, port)));
    }
    let body_bytes = match Limited::new(body, MAX_REQ_BYTES).collect().await {
        Ok(collected) => collected.to_bytes().to_vec(),
        Err(err) if err.is::<LengthLimitError>() => {
            return text_response(StatusCode::PAYLOAD_TOO_LARGE, "Request payload exceeds ApiForge 4 MiB proxy limit.");
        }
        Err(_) => return text_response(StatusCode::BAD_REQUEST, "Failed reading HTTP/2 request body."),
    };
    let parsed_req = ParsedHttpRequest {
        method: parts.method.as_str().to_string(),
        target: parts.uri.path_and_query().map(|pq| pq.as_str().to_string()).unwrap_or_else(|| "/".into()),
        headers,
        body: body_bytes,
    };
    let mut sink = MemoryCaptureStream::default();
    execute_http_pipeline(&mut sink, parsed_req, full_url, "h2", false, process_name.to_string(), ctx).await;
    http1_wire_to_h2_response(&sink.buf)
}

pub(crate) fn reconstruct_h2_url(uri: &Uri, headers: &[(String, String)], host: &str, port: u16) -> String {
    if uri.scheme().is_some() && uri.authority().is_some() { return uri.to_string(); }
    let authority = uri.authority().map(|a| a.as_str().to_string())
        .or_else(|| headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("host")).map(|(_, v)| v.trim().to_string()).filter(|v| !v.is_empty()))
        .unwrap_or_else(|| format_authority(host, port));
    let pq = uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
    if pq.starts_with('/') || pq == "*" { format!("https://{authority}{pq}") } else { format!("https://{authority}/{pq}") }
}

fn format_authority(host: &str, port: u16) -> String {
    let clean = host.trim().trim_start_matches('[').trim_end_matches(']');
    let fmt = if clean.contains(':') { format!("[{clean}]") } else { clean.to_string() };
    if port == 443 { fmt } else { format!("{fmt}:{port}") }
}

fn text_response(status: StatusCode, msg: &'static str) -> Response<Full<Bytes>> {
    Response::builder().status(status).header("content-type", "text/plain; charset=utf-8")
        .body(Full::new(Bytes::from_static(msg.as_bytes())))
        .unwrap_or_else(|_| Response::new(Full::new(Bytes::from_static(msg.as_bytes()))))
}

fn is_h2_forbidden_header(lower: &str) -> bool {
    matches!(lower, "connection" | "keep-alive" | "proxy-connection" | "transfer-encoding" | "upgrade")
}

pub(crate) fn http1_wire_to_h2_response(raw: &[u8]) -> Response<Full<Bytes>> {
    let Some(split) = raw.windows(4).position(|w| w == b"\r\n\r\n") else {
        return text_response(StatusCode::BAD_GATEWAY, "Empty upstream HTTP/2 proxy response.");
    };
    let head = String::from_utf8_lossy(&raw[..split]);
    let body = Bytes::copy_from_slice(&raw[split + 4..]);
    let mut lines = head.split("\r\n");
    let status = lines.next().and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok()).and_then(|c| StatusCode::from_u16(c).ok())
        .unwrap_or(StatusCode::BAD_GATEWAY);
    let mut builder = Response::builder().status(status);
    for line in lines {
        let Some((rk, rv)) = line.split_once(':') else { continue };
        let lower = rk.trim().to_ascii_lowercase();
        if lower.is_empty() || is_h2_forbidden_header(&lower) { continue; }
        if let (Ok(n), Ok(v)) = (HeaderName::from_bytes(lower.as_bytes()), HeaderValue::from_str(rv.trim())) {
            builder = builder.header(n, v);
        }
    }
    builder.body(Full::new(body))
        .unwrap_or_else(|_| text_response(StatusCode::BAD_GATEWAY, "Invalid HTTP/2 response."))
}

#[derive(Default)]
struct MemoryCaptureStream { buf: Vec<u8> }

impl AsyncRead for MemoryCaptureStream {
    fn poll_read(self: Pin<&mut Self>, _cx: &mut Context<'_>, _buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for MemoryCaptureStream {
    fn poll_write(mut self: Pin<&mut Self>, _cx: &mut Context<'_>, data: &[u8]) -> Poll<std::io::Result<usize>> {
        let rem = MAX_H2_RESPONSE_CAPTURE_BYTES.saturating_sub(self.buf.len());
        if rem > 0 { self.buf.extend_from_slice(&data[..data.len().min(rem)]); }
        Poll::Ready(Ok(data.len()))
    }
    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<std::io::Result<()>> { Poll::Ready(Ok(())) }
    fn poll_shutdown(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<std::io::Result<()>> { Poll::Ready(Ok(())) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rcgen::generate_simple_self_signed;
    use rustls_pki_types::PrivatePkcs8KeyDer;

    #[test]
    fn builds_alpn_server_config_with_h2_and_http11() {
        let cert = generate_simple_self_signed(vec!["api.example.com".into()]).unwrap();
        let cfg = build_mitm_server_config_alpn(
            CertificateDer::from(cert.cert.der().to_vec()),
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(cert.key_pair.serialize_der())),
        ).unwrap();
        assert_eq!(cfg.alpn_protocols, vec![b"h2".to_vec(), b"http/1.1".to_vec()]);
    }

    #[test]
    fn reconstructs_h2_urls_and_converts_wire_response() {
        let uri1: Uri = "/v1/orders?page=2".parse().unwrap();
        assert_eq!(reconstruct_h2_url(&uri1, &[], "api.example.com", 443), "https://api.example.com/v1/orders?page=2");
        assert_eq!(reconstruct_h2_url(&uri1, &[], "api.example.com", 8443), "https://api.example.com:8443/v1/orders?page=2");
        let uri2: Uri = "https://override.test/ping".parse().unwrap();
        assert_eq!(reconstruct_h2_url(&uri2, &[], "api.example.com", 443), "https://override.test/ping");
        let wire = b"HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nConnection: close\r\nX-Custom: ok\r\n\r\n{\"id\":7}";
        let resp = http1_wire_to_h2_response(wire);
        assert_eq!(resp.status(), StatusCode::CREATED);
        assert!(resp.headers().get("connection").is_none());
        assert_eq!(resp.headers().get("x-custom").unwrap(), "ok");
    }
}
