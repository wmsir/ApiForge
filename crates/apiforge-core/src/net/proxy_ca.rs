use std::collections::HashMap;
use std::net::{IpAddr, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use rcgen::{
    BasicConstraints, Certificate, CertificateParams, DistinguishedName, DnType,
    ExtendedKeyUsagePurpose, IsCa, KeyPair, KeyUsagePurpose, SanType,
};
use rustls::ServerConfig;
use rustls_pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};

use crate::error::ApiForgeError;
use crate::license::write_atomic;
use crate::models_proxy::CaCertInfo;
use crate::net::aws_sigv4::sha256;

const CA_COMMON_NAME: &str = "ApiForge Local MITM Root CA";
const CA_CERT_FILE: &str = "apiforge-root-ca.pem";
const CA_KEY_FILE: &str = "apiforge-root-ca-key.pem";
const MAX_LEAF_CACHE: usize = 256;

struct CaBundle {
    ca_cert: Certificate,
    ca_key: KeyPair,
    ca_pem: String,
    ca_der: Vec<u8>,
    fingerprint: String,
    cert_path: PathBuf,
}

pub struct ProxyCaManager {
    cert_dir: PathBuf,
    bundle: Mutex<Option<CaBundle>>,
    leaf_cache: Mutex<HashMap<String, Arc<ServerConfig>>>,
}

impl ProxyCaManager {
    pub fn new(config_dir: Option<PathBuf>) -> Self {
        let cert_dir = config_dir
            .unwrap_or_else(crate::state::fallback_user_data_dir)
            .join("certs");
        Self {
            cert_dir,
            bundle: Mutex::new(None),
            leaf_cache: Mutex::new(HashMap::new()),
        }
    }

    fn ensure_loaded(&self) -> Result<(), ApiForgeError> {
        let mut guard = self
            .bundle
            .lock()
            .map_err(|_| ApiForgeError::Server("CA lock poisoned".into()))?;
        if guard.is_some() {
            return Ok(());
        }
        let loaded = load_or_create_ca(&self.cert_dir)?;
        *guard = Some(loaded);
        Ok(())
    }

    pub fn ca_pem(&self) -> Result<String, ApiForgeError> {
        self.ensure_loaded()?;
        let guard = self
            .bundle
            .lock()
            .map_err(|_| ApiForgeError::Server("CA lock poisoned".into()))?;
        Ok(guard
            .as_ref()
            .map(|b| b.ca_pem.clone())
            .unwrap_or_default())
    }

    pub fn ca_info(&self, proxy_port: u16) -> Result<CaCertInfo, ApiForgeError> {
        self.ensure_loaded()?;
        let guard = self
            .bundle
            .lock()
            .map_err(|_| ApiForgeError::Server("CA lock poisoned".into()))?;
        let b = guard
            .as_ref()
            .ok_or_else(|| ApiForgeError::Server("CA not initialized".into()))?;
        let lan_ip = detect_lan_ip();
        let port = if proxy_port == 0 { 8899 } else { proxy_port };
        Ok(CaCertInfo {
            common_name: CA_COMMON_NAME.to_string(),
            sha256_fingerprint: b.fingerprint.clone(),
            pem: b.ca_pem.clone(),
            cert_path: b.cert_path.display().to_string(),
            not_after: "10 years from issue".to_string(),
            lan_ip: lan_ip.clone(),
            download_url: format!("http://{lan_ip}:{port}/apiforge-ca.crt"),
        })
    }

    pub fn regenerate(&self, proxy_port: u16) -> Result<CaCertInfo, ApiForgeError> {
        let fresh = create_and_save_ca(&self.cert_dir)?;
        if let Ok(mut guard) = self.bundle.lock() {
            *guard = Some(fresh);
        }
        if let Ok(mut cache) = self.leaf_cache.lock() {
            cache.clear();
        }
        self.ca_info(proxy_port)
    }

    pub fn server_config_for_host(&self, host: &str) -> Result<Arc<ServerConfig>, ApiForgeError> {
        let clean_host = host
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .to_ascii_lowercase();
        if clean_host.is_empty() {
            return Err(ApiForgeError::Server("empty MITM target host".into()));
        }
        if let Ok(cache) = self.leaf_cache.lock() {
            if let Some(cfg) = cache.get(&clean_host) {
                return Ok(Arc::clone(cfg));
            }
        }
        self.ensure_loaded()?;
        let material = {
            let guard = self
                .bundle
                .lock()
                .map_err(|_| ApiForgeError::Server("CA lock poisoned".into()))?;
            let b = guard
                .as_ref()
                .ok_or_else(|| ApiForgeError::Server("CA not initialized".into()))?;
            issue_leaf_cert(&clean_host, &b.ca_cert, &b.ca_key, &b.ca_der)?
        };

        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut cfg = ServerConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
            .map_err(|e| ApiForgeError::Server(format!("TLS protocol config error: {e}")))?
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from(material.leaf_der), CertificateDer::from(material.ca_der)],
                PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(material.key_der)),
            )
            .map_err(|e| ApiForgeError::Server(format!("TLS cert config error: {e}")))?;
        cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        let arc_cfg = Arc::new(cfg);

        if let Ok(mut cache) = self.leaf_cache.lock() {
            if cache.len() >= MAX_LEAF_CACHE {
                cache.clear();
            }
            cache.insert(clean_host, Arc::clone(&arc_cfg));
        }
        Ok(arc_cfg)
    }
}

fn load_or_create_ca(dir: &Path) -> Result<CaBundle, ApiForgeError> {
    let cert_path = dir.join(CA_CERT_FILE);
    let key_path = dir.join(CA_KEY_FILE);
    if let (Ok(cert_pem), Ok(key_pem)) = (
        std::fs::read_to_string(&cert_path),
        std::fs::read_to_string(&key_path),
    ) {
        if let (Ok(ca_key), Ok(ca_params)) = (
            KeyPair::from_pem(&key_pem),
            CertificateParams::from_ca_cert_pem(&cert_pem),
        ) {
            if let Ok(ca_cert) = ca_params.self_signed(&ca_key) {
                let ca_der = decode_pem_der(&cert_pem).unwrap_or_else(|| ca_cert.der().to_vec());
                let fingerprint = format_sha256_colon(&ca_der);
                return Ok(CaBundle {
                    ca_cert,
                    ca_key,
                    ca_pem: cert_pem,
                    ca_der,
                    fingerprint,
                    cert_path,
                });
            }
        }
    }
    create_and_save_ca(dir)
}

fn create_and_save_ca(dir: &Path) -> Result<CaBundle, ApiForgeError> {
    let ca_key =
        KeyPair::generate().map_err(|e| ApiForgeError::Server(format!("CA keygen failed: {e}")))?;
    let mut params = CertificateParams::default();
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.key_usages = vec![
        KeyUsagePurpose::KeyCertSign,
        KeyUsagePurpose::CrlSign,
        KeyUsagePurpose::DigitalSignature,
    ];
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, CA_COMMON_NAME);
    dn.push(DnType::OrganizationName, "ApiForge Local Proxy");
    params.distinguished_name = dn;

    let ca_cert = params
        .self_signed(&ca_key)
        .map_err(|e| ApiForgeError::Server(format!("CA self-sign failed: {e}")))?;
    let ca_pem = ca_cert.pem();
    let ca_der = ca_cert.der().to_vec();
    let key_pem = ca_key.serialize_pem();
    let _ = write_atomic(dir, CA_CERT_FILE, ca_pem.as_bytes());
    let _ = write_atomic(dir, CA_KEY_FILE, key_pem.as_bytes());
    let fingerprint = format_sha256_colon(&ca_der);
    Ok(CaBundle {
        ca_cert,
        ca_key,
        ca_pem,
        ca_der,
        fingerprint,
        cert_path: dir.join(CA_CERT_FILE),
    })
}

struct LeafCertMaterial {
    leaf_der: Vec<u8>,
    ca_der: Vec<u8>,
    key_der: Vec<u8>,
}

fn issue_leaf_cert(
    host: &str,
    ca_cert: &Certificate,
    ca_key: &KeyPair,
    ca_der: &[u8],
) -> Result<LeafCertMaterial, ApiForgeError> {
    let leaf_key = KeyPair::generate()
        .map_err(|e| ApiForgeError::Server(format!("leaf keygen failed: {e}")))?;
    let mut params = CertificateParams::default();
    params.is_ca = IsCa::NoCa;
    params.key_usages = vec![
        KeyUsagePurpose::DigitalSignature,
        KeyUsagePurpose::KeyEncipherment,
    ];
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    let mut dn = DistinguishedName::new();
    dn.push(DnType::CommonName, host);
    params.distinguished_name = dn;
    if let Ok(ip) = host.parse::<IpAddr>() {
        params.subject_alt_names = vec![SanType::IpAddress(ip)];
    } else if let Ok(dns) = rcgen::Ia5String::try_from(host.to_string()) {
        params.subject_alt_names = vec![SanType::DnsName(dns)];
    }
    let leaf_cert = params
        .signed_by(&leaf_key, ca_cert, ca_key)
        .map_err(|e| ApiForgeError::Server(format!("leaf sign failed: {e}")))?;
    Ok(LeafCertMaterial {
        leaf_der: leaf_cert.der().to_vec(),
        ca_der: ca_der.to_vec(),
        key_der: leaf_key.serialize_der(),
    })
}

fn format_sha256_colon(der: &[u8]) -> String {
    let digest = sha256(der);
    digest
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

fn decode_pem_der(pem: &str) -> Option<Vec<u8>> {
    let body: String = pem
        .lines()
        .map(str::trim)
        .filter(|l| !l.starts_with("-----") && !l.is_empty())
        .collect();
    decode_base64_std(body.as_bytes())
}

fn decode_base64_std(input: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u8;
    for &b in input {
        if b == b'=' {
            break;
        }
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

pub fn detect_lan_ip() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                let ip = addr.ip();
                if !ip.is_loopback() && !ip.is_unspecified() {
                    return ip.to_string();
                }
            }
        }
    }
    "127.0.0.1".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_persists_and_reloads_root_ca_with_stable_fingerprint() {
        let dir = tempfile::tempdir().unwrap();
        let mgr1 = ProxyCaManager::new(Some(dir.path().to_path_buf()));
        let info1 = mgr1.ca_info(8899).unwrap();
        assert!(info1.pem.contains("BEGIN CERTIFICATE"));
        assert!(info1.sha256_fingerprint.contains(':'));

        let mgr2 = ProxyCaManager::new(Some(dir.path().to_path_buf()));
        let info2 = mgr2.ca_info(8899).unwrap();
        assert_eq!(info1.sha256_fingerprint, info2.sha256_fingerprint);
        assert_eq!(info1.pem, info2.pem);

        let cfg = mgr2.server_config_for_host("api.example.com").unwrap();
        assert!(!cfg.alpn_protocols.is_empty());
        let ip_cfg = mgr2.server_config_for_host("127.0.0.1").unwrap();
        assert!(!ip_cfg.alpn_protocols.is_empty());
    }
}
