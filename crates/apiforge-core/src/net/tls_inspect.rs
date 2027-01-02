use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::{ClientConfig, DigitallySignedStruct, ProtocolVersion, SignatureScheme};
use rustls_pki_types::{CertificateDer, ServerName, UnixTime};
use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;

use crate::error::ApiForgeError;

#[path = "tls_inspect_der.rs"]
mod der;

const DEFAULT_TLS_PORT: u16 = 443;
const DEFAULT_TIMEOUT_MS: u64 = 6_000;
const MIN_TIMEOUT_MS: u64 = 500;
const MAX_TIMEOUT_MS: u64 = 15_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsInspectRequest {
    pub host: String,
    #[serde(default)] pub port: Option<u16>,
    #[serde(default)] pub timeout_ms: Option<u64>,
    #[serde(default)] pub sni: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsCertDetail {
    pub subject: String,
    pub issuer: String,
    pub sans: Vec<String>,
    pub not_before: String,
    pub not_after: String,
    pub days_remaining: Option<i64>,
    pub expired: bool,
    pub serial_hex: String,
    pub sha256_fingerprint: String,
    pub signature_algorithm: String,
    pub is_ca: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TlsInspectResult {
    pub ok: bool,
    pub host: String,
    pub port: u16,
    pub tls_version: String,
    pub cipher_suite: String,
    pub alpn: Option<String>,
    pub handshake_ms: u64,
    pub chain: Vec<TlsCertDetail>,
    pub error: Option<String>,
}

/// Read-only verifier recording the peer certificate chain strictly for TLS inspection.
#[derive(Debug)]
struct InspectCertVerifier {
    captured: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl ServerCertVerifier for InspectCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        if let Ok(mut guard) = self.captured.lock() {
            guard.clear();
            guard.push(end_entity.as_ref().to_vec());
            guard.extend(intermediates.iter().map(|c| c.as_ref().to_vec()));
        }
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self, _message: &[u8], _cert: &CertificateDer<'_>, _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self, _message: &[u8], _cert: &CertificateDer<'_>, _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![
            SignatureScheme::RSA_PKCS1_SHA256,
            SignatureScheme::RSA_PKCS1_SHA384,
            SignatureScheme::RSA_PKCS1_SHA512,
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::ECDSA_NISTP521_SHA512,
            SignatureScheme::RSA_PSS_SHA256,
            SignatureScheme::RSA_PSS_SHA384,
            SignatureScheme::RSA_PSS_SHA512,
            SignatureScheme::ED25519,
        ]
    }
}

fn parse_nonzero_port(raw: &str) -> Result<u16, ApiForgeError> {
    let num = raw.parse::<u16>().map_err(|_| ApiForgeError::InvalidInput("invalid port in host".into()))?;
    if num == 0 {
        return Err(ApiForgeError::InvalidInput("TLS inspect port must be between 1 and 65535".into()));
    }
    Ok(num)
}

fn parse_target_host_and_port(
    raw_host: &str,
    explicit_port: Option<u16>,
) -> Result<(String, u16), ApiForgeError> {
    let trimmed = raw_host.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("TLS inspect host is required".into()));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(ApiForgeError::InvalidInput("TLS inspect host contains invalid characters".into()));
    }
    if explicit_port == Some(0) {
        return Err(ApiForgeError::InvalidInput("TLS inspect port must be between 1 and 65535".into()));
    }

    let (host, parsed_port) = if trimmed.contains("://") {
        let parsed = url::Url::parse(trimmed)
            .map_err(|e| ApiForgeError::InvalidInput(format!("invalid TLS inspect URL: {e}")))?;
        let h = parsed.host_str().ok_or_else(|| ApiForgeError::InvalidInput("URL is missing a host".into()))?;
        (h.trim_start_matches('[').trim_end_matches(']').to_string(), parsed.port())
    } else if let Some(rest) = trimmed.strip_prefix('[') {
        let (ipv6, tail) = rest.split_once(']')
            .ok_or_else(|| ApiForgeError::InvalidInput("unclosed IPv6 bracket in host".into()))?;
        let p = if let Some(p_str) = tail.strip_prefix(':') { Some(parse_nonzero_port(p_str)?) }
        else if tail.is_empty() { None }
        else { return Err(ApiForgeError::InvalidInput("unexpected trailing characters after host".into())); };
        (ipv6.to_string(), p)
    } else if let Some((h, p_str)) = trimmed.rsplit_once(':') {
        if !h.contains(':') { (h.to_string(), Some(parse_nonzero_port(p_str)?)) }
        else { (trimmed.to_string(), None) }
    } else {
        (trimmed.to_string(), None)
    };

    if host.is_empty() || host.contains('/') {
        return Err(ApiForgeError::InvalidInput("invalid TLS inspect host".into()));
    }
    Ok((host, explicit_port.or(parsed_port).unwrap_or(DEFAULT_TLS_PORT)))
}

fn format_protocol_version(ver: Option<ProtocolVersion>) -> String {
    match ver {
        Some(ProtocolVersion::TLSv1_3) => "TLSv1.3".into(),
        Some(ProtocolVersion::TLSv1_2) => "TLSv1.2".into(),
        Some(ProtocolVersion::TLSv1_1) => "TLSv1.1".into(),
        Some(ProtocolVersion::TLSv1_0) => "TLSv1.0".into(),
        Some(other) => format!("{other:?}"),
        None => "Unknown".into(),
    }
}

fn failure_result(
    host: String, port: u16, started: Instant, chain: Vec<TlsCertDetail>, error: String,
) -> TlsInspectResult {
    TlsInspectResult {
        ok: false, host, port,
        tls_version: String::new(), cipher_suite: String::new(), alpn: None,
        handshake_ms: started.elapsed().as_millis() as u64, chain, error: Some(error),
    }
}

fn parse_captured(captured: &Mutex<Vec<Vec<u8>>>) -> Vec<TlsCertDetail> {
    captured.lock().map(|g| g.iter().map(|c| der::parse_x509_der(c)).collect()).unwrap_or_default()
}

/// Connects to a remote TLS endpoint, completes a read-only handshake, and returns
/// negotiated TLS metadata plus parsed X.509 certificate details for the full chain.
pub async fn inspect_tls_certificate(
    req: TlsInspectRequest,
) -> Result<TlsInspectResult, ApiForgeError> {
    let (host, port) = parse_target_host_and_port(&req.host, req.port)?;
    let sni_raw = req.sni.as_deref().map(str::trim).filter(|s| !s.is_empty())
        .unwrap_or(&host).trim_start_matches('[').trim_end_matches(']').to_string();
    let server_name = ServerName::try_from(sni_raw)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid TLS SNI / host name: {e}")))?;

    let timeout = Duration::from_millis(
        req.timeout_ms.unwrap_or(DEFAULT_TIMEOUT_MS).clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
    );
    let started = Instant::now();

    let tcp = match tokio::time::timeout(timeout, TcpStream::connect((host.as_str(), port))).await {
        Ok(Ok(stream)) => stream,
        Ok(Err(err)) => {
            return Ok(failure_result(host, port, started, Vec::new(), format!("TCP connection failed: {err}")));
        }
        Err(_) => {
            let msg = format!("TCP connection timed out after {} ms", timeout.as_millis());
            return Ok(failure_result(host, port, started, Vec::new(), msg));
        }
    };

    let captured = Arc::new(Mutex::new(Vec::<Vec<u8>>::new()));
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut cfg = match ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions() {
        Ok(builder) => builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(InspectCertVerifier { captured: Arc::clone(&captured) }))
            .with_no_client_auth(),
        Err(err) => {
            return Ok(failure_result(host, port, started, Vec::new(), format!("TLS client config failed: {err}")));
        }
    };
    cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];

    let remaining = timeout.saturating_sub(started.elapsed()).max(Duration::from_millis(200));
    let connector = TlsConnector::from(Arc::new(cfg));
    let tls_stream = match tokio::time::timeout(remaining, connector.connect(server_name, tcp)).await {
        Ok(Ok(stream)) => stream,
        Ok(Err(err)) => {
            return Ok(failure_result(host, port, started, parse_captured(&captured), format!("TLS handshake failed: {err}")));
        }
        Err(_) => {
            let msg = format!("TLS handshake timed out after {} ms", timeout.as_millis());
            return Ok(failure_result(host, port, started, parse_captured(&captured), msg));
        }
    };

    let (_, conn) = tls_stream.get_ref();
    let tls_version = format_protocol_version(conn.protocol_version());
    let cipher_suite = conn.negotiated_cipher_suite()
        .map(|s| format!("{:?}", s.suite())).unwrap_or_else(|| "Unknown".into());
    let alpn = conn.alpn_protocol().map(|p| String::from_utf8_lossy(p).into_owned());
    let chain = match conn.peer_certificates() {
        Some(certs) if !certs.is_empty() => certs.iter().map(|c| der::parse_x509_der(c.as_ref())).collect(),
        _ => parse_captured(&captured),
    };

    Ok(TlsInspectResult {
        ok: true, host, port, tls_version, cipher_suite, alpn,
        handshake_ms: started.elapsed().as_millis() as u64, chain, error: None,
    })
}

#[cfg(test)]
#[path = "tls_inspect_tests.rs"]
mod tests;
