use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::{ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};
use rustls_pki_types::{CertificateDer, ServerName, UnixTime};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::TlsConnector;

use crate::error::ApiForgeError;

const PG_SSL_REQUEST: [u8; 8] = [0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f];
const MYSQL_CLIENT_SSL: u32 = 0x0000_0800;
const MYSQL_CHARSET_UTF8MB4: u8 = 45;

/// Unified TCP or TLS stream for database and message-broker protocols.
pub enum DbStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for DbStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_read(cx, buf),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for DbStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_write(cx, buf),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_flush(cx),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            Self::Plain(s) => Pin::new(s).poll_shutdown(cx),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

#[derive(Debug)]
struct InsecureDbCertVerifier;

impl ServerCertVerifier for InsecureDbCertVerifier {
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

pub(crate) fn build_db_tls_config(verify_tls: bool) -> Result<Arc<ClientConfig>, ApiForgeError> {
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| ApiForgeError::Stream(format!("TLS protocol setup failed: {e}")))?;

    let cfg = if verify_tls {
        let mut roots = RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        builder.with_root_certificates(roots).with_no_client_auth()
    } else {
        builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(InsecureDbCertVerifier))
            .with_no_client_auth()
    };
    Ok(Arc::new(cfg))
}

/// Upgrades a connected TCP stream to TLS using WebPKI roots or optional insecure verification.
pub async fn upgrade_to_tls(
    stream: TcpStream, host: &str, verify_tls: bool, timeout: Duration,
) -> Result<DbStream, ApiForgeError> {
    let clean_host = host.trim().trim_start_matches('[').trim_end_matches(']').to_string();
    let server_name = ServerName::try_from(clean_host)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid TLS host name: {e}")))?;
    let cfg = build_db_tls_config(verify_tls)?;
    let tls_stream = tokio::time::timeout(timeout, TlsConnector::from(cfg).connect(server_name, stream))
        .await
        .map_err(|_| ApiForgeError::Stream("TLS handshake timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("TLS handshake failed: {e}")))?;
    Ok(DbStream::Tls(Box::new(tls_stream)))
}

/// Negotiates PostgreSQL STARTTLS via the 8-byte SSLRequest message before upgrading to TLS.
pub async fn negotiate_pg_tls(
    mut stream: TcpStream, host: &str, verify_tls: bool, timeout: Duration,
) -> Result<DbStream, ApiForgeError> {
    tokio::time::timeout(timeout, stream.write_all(&PG_SSL_REQUEST))
        .await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL SSLRequest write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL SSLRequest write failed: {e}")))?;
    let mut reply = [0u8; 1];
    tokio::time::timeout(timeout, stream.read_exact(&mut reply))
        .await
        .map_err(|_| ApiForgeError::Stream("PostgreSQL SSLRequest read timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("PostgreSQL SSLRequest read failed: {e}")))?;
    if reply[0] != b'S' {
        return Err(ApiForgeError::Stream("PostgreSQL server does not support SSL/TLS".into()));
    }
    upgrade_to_tls(stream, host, verify_tls, timeout).await
}

/// Negotiates MySQL SSLRequest (32-byte packet with `CLIENT_SSL`) before upgrading to TLS.
pub async fn negotiate_mysql_tls(
    mut stream: TcpStream, seq: u8, client_caps: u32, max_pkt: u32,
    host: &str, verify_tls: bool, timeout: Duration,
) -> Result<DbStream, ApiForgeError> {
    let mut frame = [0u8; 36];
    frame[0] = 32;
    frame[3] = seq;
    frame[4..8].copy_from_slice(&(client_caps | MYSQL_CLIENT_SSL).to_le_bytes());
    frame[8..12].copy_from_slice(&max_pkt.to_le_bytes());
    frame[12] = MYSQL_CHARSET_UTF8MB4;
    tokio::time::timeout(timeout, stream.write_all(&frame))
        .await
        .map_err(|_| ApiForgeError::Stream("MySQL SSLRequest write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("MySQL SSLRequest write failed: {e}")))?;
    upgrade_to_tls(stream, host, verify_tls, timeout).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls_pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
    use tokio::net::TcpListener;
    use tokio_rustls::TlsAcceptor;

    fn test_tls_acceptor() -> TlsAcceptor {
        let cert = rcgen::generate_simple_self_signed(vec!["localhost".into()]).expect("rcgen");
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let srv_cfg = rustls::ServerConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12]).expect("ver")
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from(cert.cert.der().to_vec())],
                PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(cert.key_pair.serialize_der())),
            ).expect("srv cfg");
        TlsAcceptor::from(Arc::new(srv_cfg))
    }

    #[test]
    fn builds_verified_and_insecure_tls_configs() {
        assert!(build_db_tls_config(true).is_ok());
        assert!(build_db_tls_config(false).is_ok());
        assert!(!InsecureDbCertVerifier.supported_verify_schemes().is_empty());
    }

    #[tokio::test]
    async fn negotiates_pg_ssl_request_accept_and_reject() {
        let rej_srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let rej_port = rej_srv.local_addr().expect("addr").port();
        tokio::spawn(async move {
            let (mut s, _) = rej_srv.accept().await.expect("acc");
            let mut buf = [0u8; 8]; s.read_exact(&mut buf).await.expect("read");
            assert_eq!(buf, PG_SSL_REQUEST);
            s.write_all(b"N").await.expect("reply N");
        });
        let tcp = TcpStream::connect(("127.0.0.1", rej_port)).await.expect("conn");
        let err = negotiate_pg_tls(tcp, "localhost", false, Duration::from_secs(2)).await.err().expect("reject");
        assert!(err.to_string().contains("does not support SSL/TLS"));

        let ok_srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let ok_port = ok_srv.local_addr().expect("addr").port();
        let acceptor = test_tls_acceptor();
        tokio::spawn(async move {
            let (mut s, _) = ok_srv.accept().await.expect("acc");
            let mut buf = [0u8; 8]; s.read_exact(&mut buf).await.expect("read");
            assert_eq!(buf, PG_SSL_REQUEST);
            s.write_all(b"S").await.expect("reply S");
            let mut tls = acceptor.accept(s).await.expect("tls");
            let mut ping = [0u8; 4]; tls.read_exact(&mut ping).await.expect("ping");
            tls.write_all(&ping).await.expect("echo");
        });
        let tcp2 = TcpStream::connect(("127.0.0.1", ok_port)).await.expect("conn");
        let mut db = negotiate_pg_tls(tcp2, "localhost", false, Duration::from_secs(3)).await.expect("pg tls");
        db.write_all(b"PONG").await.expect("write");
        let mut echoed = [0u8; 4]; db.read_exact(&mut echoed).await.expect("read");
        assert_eq!(&echoed, b"PONG");
    }

    #[tokio::test]
    async fn negotiates_mysql_ssl_request_and_upgrades() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        let acceptor = test_tls_acceptor();
        tokio::spawn(async move {
            let (mut s, _) = srv.accept().await.expect("acc");
            let mut hdr_and_body = [0u8; 36]; s.read_exact(&mut hdr_and_body).await.expect("sslreq");
            assert_eq!(&hdr_and_body[..4], &[32, 0, 0, 1]);
            let caps = u32::from_le_bytes(hdr_and_body[4..8].try_into().expect("caps"));
            assert_ne!(caps & MYSQL_CLIENT_SSL, 0);
            let mut tls = acceptor.accept(s).await.expect("tls");
            tls.write_all(b"OK").await.expect("write");
        });
        let tcp = TcpStream::connect(("127.0.0.1", port)).await.expect("conn");
        let mut db = negotiate_mysql_tls(tcp, 1, 0x0200, 16_777_216, "localhost", false, Duration::from_secs(3)).await.expect("mysql tls");
        let mut out = [0u8; 2]; db.read_exact(&mut out).await.expect("read");
        assert_eq!(&out, b"OK");
    }
}
