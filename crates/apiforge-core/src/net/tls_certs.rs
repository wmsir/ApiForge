use std::path::Path;
use std::time::Duration;

use reqwest::redirect::Policy;
use reqwest::{Certificate, Client, Identity};
use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

const MAX_PEM_BYTES: u64 = 2 * 1024 * 1024;
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCertConfig {
    pub id: String,
    pub label: String,
    pub host_pattern: String,
    pub cert_pem_path: String,
    pub key_pem_path: String,
    #[serde(default)]
    pub ca_pem_path: String,
    #[serde(default)]
    pub p12_path: String,
    #[serde(default)]
    pub p12_passphrase: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn normalize_host(raw: &str) -> String {
    raw.trim().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase()
}

fn parse_host_pattern(pattern: &str) -> Option<(String, Option<u16>)> {
    let mut s = pattern.trim();
    if let Some(rest) = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")) { s = rest; }
    if let Some((before_slash, _)) = s.split_once('/') { s = before_slash; }
    s = s.trim();
    if s.is_empty() { return None; }
    if let Some(rest) = s.strip_prefix('[') {
        let (ipv6, tail) = rest.split_once(']')?;
        let port = if let Some(p) = tail.strip_prefix(':') { Some(p.parse::<u16>().ok()?) }
        else if tail.is_empty() { None } else { return None };
        return Some((ipv6.to_ascii_lowercase(), port));
    }
    if let Some((h, p)) = s.rsplit_once(':') {
        if !h.contains(':') {
            let port = p.parse::<u16>().ok()?;
            let host = normalize_host(h);
            return (!host.is_empty()).then_some((host, Some(port)));
        }
    }
    let host = normalize_host(s);
    (!host.is_empty()).then_some((host, None))
}

/// Matches the most specific enabled client certificate for `(host, port)`.
/// Supports exact `host`, `host:port`, `*.domain`, and `*.domain:port`.
pub fn match_client_cert<'a>(
    certs: &'a [ClientCertConfig], host: &str, port: Option<u16>,
) -> Option<&'a ClientCertConfig> {
    let target_host = normalize_host(host);
    if target_host.is_empty() { return None; }
    let mut best: Option<(u8, &'a ClientCertConfig)> = None;
    for cert in certs.iter().filter(|c| c.enabled) {
        let Some((pat_host, pat_port)) = parse_host_pattern(&cert.host_pattern) else { continue; };
        if let Some(expected_port) = pat_port {
            if port != Some(expected_port) { continue; }
        }
        let rank = if pat_host == target_host {
            if pat_port.is_some() { 4 } else { 3 }
        } else if let Some(suffix) = pat_host.strip_prefix("*.") {
            let sub = !suffix.is_empty()
                && target_host.len() > suffix.len() + 1
                && target_host.ends_with(suffix)
                && target_host.as_bytes()[target_host.len() - suffix.len() - 1] == b'.';
            if sub { if pat_port.is_some() { 2 } else { 1 } } else { 0 }
        } else {
            0
        };
        if rank > 0 && best.is_none_or(|(best_rank, _)| rank > best_rank) {
            best = Some((rank, cert));
        }
    }
    best.map(|(_, cert)| cert)
}

fn read_validated_pem(path_str: &str, label: &str) -> Result<Vec<u8>, ApiForgeError> {
    let trimmed = path_str.trim();
    if trimmed.is_empty() { return Err(ApiForgeError::InvalidInput(format!("{label} path is required"))); }
    let path = Path::new(trimmed);
    let meta = std::fs::metadata(path)
        .map_err(|e| ApiForgeError::InvalidInput(format!("cannot read {label} '{trimmed}': {e}")))?;
    if !meta.is_file() { return Err(ApiForgeError::InvalidInput(format!("{label} must be a regular file"))); }
    if meta.len() == 0 { return Err(ApiForgeError::InvalidInput(format!("{label} file is empty"))); }
    if meta.len() > MAX_PEM_BYTES { return Err(ApiForgeError::InvalidInput(format!("{label} exceeds 2 MiB size limit"))); }
    let bytes = std::fs::read(path)
        .map_err(|e| ApiForgeError::InvalidInput(format!("failed reading {label}: {e}")))?;
    if bytes.len() as u64 > MAX_PEM_BYTES {
        return Err(ApiForgeError::InvalidInput(format!("{label} exceeds 2 MiB size limit")));
    }
    Ok(bytes)
}

/// Builds an HTTP client configured with a PEM or PKCS#12 client identity and optional custom root CA.
pub fn build_mtls_client(
    cert: &ClientCertConfig, follow_redirects: bool, verify_tls: bool,
) -> Result<Client, ApiForgeError> {
    build_mtls_client_inner(cert, follow_redirects, verify_tls, false)
}

/// Builds a direct (`no_proxy`) mTLS HTTP client for the MITM proxy to prevent proxy loops.
pub fn build_mtls_proxy_client(cert: &ClientCertConfig) -> Result<Client, ApiForgeError> {
    build_mtls_client_inner(cert, true, true, true)
}

fn build_mtls_client_inner(
    cert: &ClientCertConfig, follow_redirects: bool, verify_tls: bool, no_proxy: bool,
) -> Result<Client, ApiForgeError> {
    let combined = if !cert.p12_path.trim().is_empty() {
        crate::net::p12_loader::load_pkcs12_as_pem(Path::new(cert.p12_path.trim()), &cert.p12_passphrase)?
    } else {
        let cert_pem = read_validated_pem(&cert.cert_pem_path, "client certificate PEM")?;
        let key_pem = read_validated_pem(&cert.key_pem_path, "client private key PEM")?;
        let mut buf = Vec::with_capacity(cert_pem.len() + key_pem.len() + 1);
        buf.extend_from_slice(&cert_pem);
        buf.push(b'\n');
        buf.extend_from_slice(&key_pem);
        buf
    };

    let identity = Identity::from_pem(&combined)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid client PEM identity: {e}")))?;
    let policy = if follow_redirects { Policy::limited(10) } else { Policy::none() };
    let mut builder = Client::builder()
        .use_rustls_tls()
        .redirect(policy)
        .pool_idle_timeout(POOL_IDLE_TIMEOUT)
        .user_agent(concat!("ApiForge/", env!("CARGO_PKG_VERSION")))
        .identity(identity);
    if no_proxy { builder = builder.no_proxy(); }

    if !cert.ca_pem_path.trim().is_empty() {
        let ca_pem = read_validated_pem(&cert.ca_pem_path, "custom CA PEM")?;
        let bundle = Certificate::from_pem_bundle(&ca_pem)
            .map_err(|e| ApiForgeError::InvalidInput(format!("invalid custom CA PEM: {e}")))?;
        if bundle.is_empty() {
            return Err(ApiForgeError::InvalidInput("custom CA PEM contains no certificates".into()));
        }
        let ca_cert = Certificate::from_pem(&ca_pem)
            .map_err(|e| ApiForgeError::InvalidInput(format!("invalid custom CA PEM: {e}")))?;
        builder = builder.add_root_certificate(ca_cert);
    }
    if !verify_tls { builder = builder.danger_accept_invalid_certs(true); }
    builder.build().map_err(|e| ApiForgeError::Http(format!("failed to create mTLS HTTP client: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_cert(id: &str, pattern: &str, enabled: bool) -> ClientCertConfig {
        ClientCertConfig {
            id: id.into(), label: id.into(), host_pattern: pattern.into(),
            cert_pem_path: String::new(), key_pem_path: String::new(), ca_pem_path: String::new(),
            p12_path: String::new(), p12_passphrase: String::new(), enabled,
        }
    }

    #[test]
    fn matches_exact_port_and_wildcard_host_patterns() {
        let certs = vec![
            mk_cert("wild", "*.corp.internal", true),
            mk_cert("exact", "api.corp.internal", true),
            mk_cert("port", "api.corp.internal:8443", true),
            mk_cert("off", "disabled.example.com", false),
        ];
        assert_eq!(match_client_cert(&certs, "api.corp.internal", Some(8443)).map(|c| c.id.as_str()), Some("port"));
        assert_eq!(match_client_cert(&certs, "API.CORP.INTERNAL", Some(443)).map(|c| c.id.as_str()), Some("exact"));
        assert_eq!(match_client_cert(&certs, "auth.corp.internal", Some(443)).map(|c| c.id.as_str()), Some("wild"));
        assert!(match_client_cert(&certs, "corp.internal", Some(443)).is_none());
        assert!(match_client_cert(&certs, "evilcorp.internal", Some(443)).is_none());
        assert!(match_client_cert(&certs, "disabled.example.com", Some(443)).is_none());
    }

    #[test]
    fn validates_pem_files_and_builds_mtls_client() {
        let dir = tempfile::tempdir().expect("tmp");
        assert!(build_mtls_client(&mk_cert("m", "example.com", true), true, true).is_err());

        let dir_str = dir.path().display().to_string();
        assert!(build_mtls_client(&ClientCertConfig { cert_pem_path: dir_str.clone(), key_pem_path: dir_str, ..mk_cert("d", "x", true) }, true, true).is_err());

        let bad = dir.path().join("bad.pem");
        std::fs::write(&bad, b"not a pem").expect("write bad");
        let bad_s = bad.display().to_string();
        assert!(build_mtls_client(&ClientCertConfig { cert_pem_path: bad_s.clone(), key_pem_path: bad_s.clone(), ..mk_cert("b", "x", true) }, true, true).is_err());

        let big = dir.path().join("big.pem");
        std::fs::write(&big, vec![b'A'; (MAX_PEM_BYTES as usize) + 16]).expect("write big");
        assert!(build_mtls_client(&ClientCertConfig { cert_pem_path: big.display().to_string(), key_pem_path: bad_s, ..mk_cert("big", "x", true) }, true, true).is_err());

        let generated = rcgen::generate_simple_self_signed(vec!["localhost".into()]).expect("rcgen");
        let (cert_p, key_p) = (dir.path().join("client.pem"), dir.path().join("client-key.pem"));
        std::fs::write(&cert_p, generated.cert.pem()).expect("write cert");
        std::fs::write(&key_p, generated.key_pair.serialize_pem()).expect("write key");
        let ok = ClientCertConfig {
            cert_pem_path: cert_p.display().to_string(), key_pem_path: key_p.display().to_string(),
            ca_pem_path: cert_p.display().to_string(), ..mk_cert("ok", "localhost", true)
        };
        assert!(build_mtls_client(&ok, true, true).is_ok());
    }
}
