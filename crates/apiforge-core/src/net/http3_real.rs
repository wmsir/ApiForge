use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;
use crate::models::KeyValueItem;
use crate::net::http3_client::{execute_http3_request, Http3RequestSpec};

fn default_get() -> String { "GET".into() }
fn default_timeout_ms() -> u64 { 15_000 }
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealHttp3Request {
    pub url: String,
    #[serde(default = "default_get")]
    pub method: String,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealHttp3Response {
    pub ok: bool,
    pub status: u16,
    pub status_text: String,
    pub duration_ms: u64,
    #[serde(default)]
    pub quic_handshake_ms: Option<u64>,
    pub size_bytes: usize,
    pub headers: Vec<KeyValueItem>,
    pub body: String,
    pub negotiated_protocol: String,
    pub fallback_used: bool,
    #[serde(default)]
    pub alpn: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

fn truncate_hint(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars).collect();
    out.push_str("...");
    out
}

fn validate_method(raw: &str) -> Result<String, ApiForgeError> {
    let trimmed = raw.trim();
    let method = if trimmed.is_empty() { "GET".to_string() } else { trimmed.to_ascii_uppercase() };
    let valid = !method.is_empty()
        && method.len() <= 32
        && method.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'!'));
    if !valid {
        return Err(ApiForgeError::InvalidInput(format!("unsupported HTTP method: {raw}")));
    }
    Ok(method)
}

async fn execute_fallback(
    req: RealHttp3Request, method: String, reason: String,
) -> Result<RealHttp3Response, ApiForgeError> {
    let hint = truncate_hint(&reason, 180);
    let fb = execute_http3_request(Http3RequestSpec {
        url: req.url, method, headers: req.headers, body: req.body,
        timeout_ms: req.timeout_ms, verify_tls: req.verify_tls,
    }).await?;
    Ok(RealHttp3Response {
        ok: fb.ok, status: fb.status, status_text: fb.status_text,
        duration_ms: fb.duration_ms, quic_handshake_ms: fb.quic_rtt_ms,
        size_bytes: fb.size_bytes, headers: fb.headers, body: fb.body,
        negotiated_protocol: fb.negotiated_protocol, fallback_used: true,
        alpn: Some(format!("fallback: {hint}")),
        error: fb.error.or_else(|| Some(format!("HTTP/3 fallback ({hint})"))),
    })
}

#[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
mod desktop_h3 {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use bytes::{Buf, Bytes};
    use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
    use rustls::{ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};
    use rustls_pki_types::{CertificateDer, ServerName, UnixTime};

    use super::{RealHttp3Request, RealHttp3Response};
    use crate::models::KeyValueItem;
    use crate::net::http_client::MAX_RESPONSE_BODY_BYTES;
    use crate::net::redact::redact_header_value;

    #[derive(Debug)]
    struct InsecureH3CertVerifier;

    impl ServerCertVerifier for InsecureH3CertVerifier {
        fn verify_server_cert(
            &self, _ee: &CertificateDer<'_>, _inter: &[CertificateDer<'_>],
            _sn: &ServerName<'_>, _ocsp: &[u8], _now: UnixTime,
        ) -> Result<ServerCertVerified, rustls::Error> {
            Ok(ServerCertVerified::assertion())
        }

        fn verify_tls12_signature(
            &self, _msg: &[u8], _cert: &CertificateDer<'_>, _dss: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            Ok(HandshakeSignatureValid::assertion())
        }

        fn verify_tls13_signature(
            &self, _msg: &[u8], _cert: &CertificateDer<'_>, _dss: &DigitallySignedStruct,
        ) -> Result<HandshakeSignatureValid, rustls::Error> {
            Ok(HandshakeSignatureValid::assertion())
        }

        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            vec![
                SignatureScheme::RSA_PKCS1_SHA256, SignatureScheme::RSA_PKCS1_SHA384,
                SignatureScheme::RSA_PKCS1_SHA512, SignatureScheme::ECDSA_NISTP256_SHA256,
                SignatureScheme::ECDSA_NISTP384_SHA384, SignatureScheme::ECDSA_NISTP521_SHA512,
                SignatureScheme::RSA_PSS_SHA256, SignatureScheme::RSA_PSS_SHA384,
                SignatureScheme::RSA_PSS_SHA512, SignatureScheme::ED25519,
            ]
        }
    }

    pub(super) fn build_h3_tls_config(verify_tls: bool) -> Result<ClientConfig, String> {
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let builder = ClientConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(|e| format!("TLS 1.3 setup failed: {e}"))?;
        let mut cfg = if verify_tls {
            let mut roots = RootCertStore::empty();
            roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            builder.with_root_certificates(roots).with_no_client_auth()
        } else {
            builder.dangerous()
                .with_custom_certificate_verifier(Arc::new(InsecureH3CertVerifier))
                .with_no_client_auth()
        };
        cfg.alpn_protocols = vec![b"h3".to_vec()];
        Ok(cfg)
    }

    fn bind_quic_endpoint(target: SocketAddr) -> Result<quinn::Endpoint, String> {
        let v6 = SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), 0);
        let v4 = SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0);
        let (primary, secondary) = if target.is_ipv6() { (v6, v4) } else { (v4, v6) };
        quinn::Endpoint::client(primary)
            .or_else(|_| quinn::Endpoint::client(secondary))
            .map_err(|e| format!("QUIC UDP endpoint bind failed: {e}"))
    }

    fn build_http_request(
        parsed: &url::Url, method_str: &str, headers: &[KeyValueItem],
    ) -> Result<http::Request<()>, String> {
        let method = http::Method::from_bytes(method_str.as_bytes())
            .map_err(|e| format!("invalid HTTP method: {e}"))?;
        let uri: http::Uri = parsed.as_str().parse()
            .map_err(|e| format!("invalid HTTP/3 URI: {e}"))?;
        let mut rb = http::Request::builder().method(method).uri(uri);
        for h in headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
            let key = h.key.trim();
            if key.eq_ignore_ascii_case("host")
                || key.eq_ignore_ascii_case("connection")
                || key.eq_ignore_ascii_case("transfer-encoding")
            {
                continue;
            }
            if let (Ok(name), Ok(val)) = (
                http::header::HeaderName::from_bytes(key.as_bytes()),
                http::header::HeaderValue::from_str(&h.value),
            ) {
                rb = rb.header(name, val);
            }
        }
        rb.body(()).map_err(|e| format!("failed building HTTP/3 request: {e}"))
    }

    pub(super) async fn execute_quic_h3(
        parsed: &url::Url, method_str: &str, req: &RealHttp3Request,
    ) -> Result<RealHttp3Response, String> {
        let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
        let started = Instant::now();
        let raw_host = parsed.host_str().ok_or_else(|| "missing host in URL".to_string())?;
        let clean_host = raw_host.trim_start_matches('[').trim_end_matches(']');
        let port = parsed.port_or_known_default().unwrap_or(443);

        let addrs: Vec<SocketAddr> =
            tokio::time::timeout(timeout, tokio::net::lookup_host((clean_host, port)))
                .await
                .map_err(|_| "DNS lookup timed out".to_string())?
                .map_err(|e| format!("DNS lookup failed: {e}"))?
                .collect();
        let target = addrs.iter().copied().find(SocketAddr::is_ipv4)
            .or_else(|| addrs.first().copied())
            .ok_or_else(|| "no IP address resolved".to_string())?;

        let tls_cfg = build_h3_tls_config(req.verify_tls)?;
        let quic_crypto = quinn::crypto::rustls::QuicClientConfig::try_from(Arc::new(tls_cfg))
            .map_err(|e| format!("QUIC TLS config failed: {e}"))?;
        let mut endpoint = bind_quic_endpoint(target)?;
        endpoint.set_default_client_config(quinn::ClientConfig::new(Arc::new(quic_crypto)));

        let hs_start = Instant::now();
        let connecting = endpoint.connect(target, clean_host)
            .map_err(|e| format!("QUIC connect failed: {e}"))?;
        let conn = tokio::time::timeout(timeout.min(Duration::from_secs(8)), connecting)
            .await
            .map_err(|_| "QUIC handshake timed out".to_string())?
            .map_err(|e| format!("QUIC handshake failed: {e}"))?;
        let quic_handshake_ms = hs_start.elapsed().as_millis() as u64;

        let negotiated_alpn = conn.handshake_data()
            .and_then(|d| d.downcast::<quinn::crypto::rustls::HandshakeData>().ok())
            .and_then(|hs| hs.protocol)
            .map(|p| String::from_utf8_lossy(&p).into_owned());

        let (mut driver, mut send_request) = tokio::time::timeout(
            timeout, h3::client::new(h3_quinn::Connection::new(conn.clone())),
        )
        .await
        .map_err(|_| "HTTP/3 session init timed out".to_string())?
        .map_err(|e| format!("HTTP/3 session init failed: {e}"))?;

        let driver_task = tokio::spawn(async move {
            let _ = std::future::poll_fn(|cx| driver.poll_close(cx)).await;
        });

        let http_req = build_http_request(parsed, method_str, &req.headers)?;
        let body_bytes = req.body.as_deref().unwrap_or("").as_bytes().to_vec();
        let exchange = async {
            let mut stream = send_request.send_request(http_req).await
                .map_err(|e| format!("HTTP/3 send failed: {e}"))?;
            if !body_bytes.is_empty() {
                stream.send_data(Bytes::from(body_bytes)).await
                    .map_err(|e| format!("HTTP/3 body send failed: {e}"))?;
            }
            stream.finish().await.map_err(|e| format!("HTTP/3 stream finish failed: {e}"))?;
            let resp = stream.recv_response().await
                .map_err(|e| format!("HTTP/3 response read failed: {e}"))?;
            let status_code = resp.status();
            let headers: Vec<KeyValueItem> = resp.headers().iter().map(|(k, v)| {
                let (ks, vs) = (k.as_str().to_string(), v.to_str().unwrap_or("").to_string());
                KeyValueItem { value: redact_header_value(&ks, &vs), key: ks, enabled: true }
            }).collect();
            let mut raw_body = Vec::new();
            while let Some(mut chunk) = stream.recv_data().await
                .map_err(|e| format!("HTTP/3 body read failed: {e}"))?
            {
                let mut capped = false;
                while chunk.has_remaining() {
                    let slice = chunk.chunk();
                    let slen = slice.len();
                    let take = slen.min(MAX_RESPONSE_BODY_BYTES.saturating_sub(raw_body.len()));
                    raw_body.extend_from_slice(&slice[..take]);
                    chunk.advance(slen);
                    if take < slen { capped = true; break; }
                }
                if capped { break; }
            }
            Ok::<(http::StatusCode, Vec<KeyValueItem>, Vec<u8>), String>((status_code, headers, raw_body))
        };

        let res = tokio::time::timeout(timeout, exchange).await;
        conn.close(quinn::VarInt::from_u32(0), b"done");
        driver_task.abort();

        let (status_code, headers, raw_body) = res
            .map_err(|_| "HTTP/3 response timed out".to_string())??;
        let status = status_code.as_u16();
        let size_bytes = raw_body.len();
        let body = String::from_utf8(raw_body)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
        Ok(RealHttp3Response {
            ok: (200..400).contains(&status), status,
            status_text: status_code.canonical_reason().unwrap_or("").to_string(),
            duration_ms: started.elapsed().as_millis() as u64,
            quic_handshake_ms: Some(quic_handshake_ms), size_bytes, headers, body,
            negotiated_protocol: "h3".into(), fallback_used: false,
            alpn: negotiated_alpn.or_else(|| Some("h3".into())), error: None,
        })
    }
}

/// Executes a real QUIC/HTTP/3 request on desktop with automatic fallback to HTTP/2 or HTTP/1.1.
pub async fn execute_real_http3_request(
    req: RealHttp3Request,
) -> Result<RealHttp3Response, ApiForgeError> {
    let parsed = url::Url::parse(req.url.trim())
        .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid HTTP/3 URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiForgeError::InvalidUrl("HTTP/3 URL must use http:// or https://".into()));
    }
    let method = validate_method(&req.method)?;

    #[cfg(not(any(target_os = "android", target_os = "ios", target_env = "ohos")))]
    {
        if parsed.scheme() == "https" {
            match desktop_h3::execute_quic_h3(&parsed, &method, &req).await {
                Ok(resp) => return Ok(resp),
                Err(reason) => return execute_fallback(req, method, reason).await,
            }
        }
        execute_fallback(req, method, "plain http scheme requires TLS for HTTP/3".into()).await
    }

    #[cfg(any(target_os = "android", target_os = "ios", target_env = "ohos"))]
    {
        execute_fallback(req, method, "native QUIC transport unavailable on this platform".into()).await
    }
}

#[cfg(test)]
#[path = "http3_real_tests.rs"]
mod tests;
