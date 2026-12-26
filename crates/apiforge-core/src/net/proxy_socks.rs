use std::net::{Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;

const SOCKS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_CSTRING_LEN: usize = 256;
const RFC1929_VERSION: u8 = 0x01;
const RFC1929_SUCCESS: u8 = 0x00;
const RFC1929_FAILURE: u8 = 0x01;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SocksTarget { pub host: String, pub port: u16, pub protocol: &'static str }

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SocksAuthConfig {
    #[serde(default)] pub enabled: bool,
    #[serde(default)] pub username: String,
    #[serde(default)] pub password: String,
}

impl SocksAuthConfig {
    /// Validates RFC 1929 field length bounds (1..=255 bytes for username, 0..=255 bytes for password).
    pub fn validate(&self) -> Result<(), ApiForgeError> {
        if !self.enabled { return Ok(()); }
        if self.username.is_empty() || self.username.len() > 255 {
            return Err(ApiForgeError::InvalidInput("SOCKS5 username must be 1..=255 bytes per RFC 1929".into()));
        }
        if self.password.len() > 255 {
            return Err(ApiForgeError::InvalidInput("SOCKS5 password must be at most 255 bytes per RFC 1929".into()));
        }
        Ok(())
    }

    pub fn as_pair(&self) -> Option<(&str, &str)> {
        if self.enabled && !self.username.is_empty() { Some((self.username.as_str(), self.password.as_str())) } else { None }
    }
}

/// Completes a SOCKS4, SOCKS4a, or SOCKS5 CONNECT/UDP-ASSOCIATE handshake on an accepted TCP stream,
/// including RFC 1929 username/password sub-negotiation when `auth` is `Some((user, pass))`.
pub async fn handshake_socks(stream: &mut TcpStream, auth: Option<(&str, &str)>) -> Result<SocksTarget, ApiForgeError> {
    tokio::time::timeout(SOCKS_HANDSHAKE_TIMEOUT, handshake_inner(stream, auth))
        .await.map_err(|_| ApiForgeError::Server("SOCKS handshake timed out".into()))?
}

async fn handshake_inner(stream: &mut TcpStream, auth: Option<(&str, &str)>) -> Result<SocksTarget, ApiForgeError> {
    match stream.read_u8().await? {
        0x05 => handshake_socks5(stream, auth).await,
        0x04 => handshake_socks4(stream, auth).await,
        other => Err(ApiForgeError::InvalidInput(format!("unsupported SOCKS version byte: 0x{other:02x}"))),
    }
}

async fn handshake_socks5(stream: &mut TcpStream, auth: Option<(&str, &str)>) -> Result<SocksTarget, ApiForgeError> {
    let nmethods = stream.read_u8().await?;
    if nmethods == 0 { return Err(ApiForgeError::InvalidInput("SOCKS5 empty auth method list".into())); }
    let mut methods = vec![0u8; usize::from(nmethods)];
    stream.read_exact(&mut methods).await?;

    if let Some((expected_user, expected_pass)) = auth {
        if !methods.contains(&0x02) {
            write_and_flush(stream, &[0x05, 0xFF]).await;
            return Err(ApiForgeError::Server("SOCKS5 username/password auth unsupported".into()));
        }
        stream.write_all(&[0x05, 0x02]).await?;
        stream.flush().await?;
        verify_socks5_rfc1929(stream, expected_user, expected_pass).await?;
    } else {
        if !methods.contains(&0x00) {
            write_and_flush(stream, &[0x05, 0xFF]).await;
            return Err(ApiForgeError::Server("SOCKS5 no-auth method unsupported".into()));
        }
        stream.write_all(&[0x05, 0x00]).await?;
        stream.flush().await?;
    }

    let mut req_hdr = [0u8; 4];
    stream.read_exact(&mut req_hdr).await?;
    let [ver, cmd, _rsv, atyp] = req_hdr;
    if ver != 0x05 { return Err(ApiForgeError::InvalidInput("invalid SOCKS5 request version".into())); }
    if cmd == 0x03 {
        let _ = read_socks5_addr(stream, atyp).await?;
        let mut pbuf = [0u8; 2];
        stream.read_exact(&mut pbuf).await?;
        return Ok(SocksTarget { host: String::new(), port: u16::from_be_bytes(pbuf), protocol: "socks5-udp" });
    }
    if cmd != 0x01 {
        send_socks5_reply(stream, 0x07).await;
        return Err(ApiForgeError::InvalidInput(format!("unsupported SOCKS5 command: 0x{cmd:02x}")));
    }

    let host = read_socks5_addr(stream, atyp).await?;
    let mut port_buf = [0u8; 2];
    stream.read_exact(&mut port_buf).await?;
    let port = u16::from_be_bytes(port_buf);
    if port == 0 {
        send_socks5_reply(stream, 0x04).await;
        return Err(ApiForgeError::InvalidInput("invalid SOCKS5 target port 0".into()));
    }
    send_socks5_reply(stream, 0x00).await;
    Ok(SocksTarget { host, port, protocol: "socks5" })
}

/// Executes RFC 1929 Username/Password sub-negotiation (`VER=0x01`, `ULEN`, `UNAME`, `PLEN`, `PASSWD`)
/// using constant-time comparison on both username and password without short-circuiting.
pub async fn verify_socks5_rfc1929<S: AsyncReadExt + AsyncWriteExt + Unpin>(
    stream: &mut S, expected_user: &str, expected_pass: &str,
) -> Result<(), ApiForgeError> {
    if expected_user.len() > 255 || expected_pass.len() > 255 {
        write_and_flush(stream, &[RFC1929_VERSION, RFC1929_FAILURE]).await;
        return Err(ApiForgeError::InvalidInput("configured SOCKS5 credentials exceed 255 bytes".into()));
    }
    let mut sub = [0u8; 2];
    stream.read_exact(&mut sub).await?;
    let [sub_ver, ulen] = sub;
    if sub_ver != RFC1929_VERSION {
        write_and_flush(stream, &[RFC1929_VERSION, RFC1929_FAILURE]).await;
        let _ = stream.shutdown().await;
        return Err(ApiForgeError::InvalidInput("invalid SOCKS5 auth subnegotiation version".into()));
    }
    let mut user_buf = vec![0u8; usize::from(ulen)];
    stream.read_exact(&mut user_buf).await?;
    let plen = stream.read_u8().await?;
    let mut pass_buf = vec![0u8; usize::from(plen)];
    stream.read_exact(&mut pass_buf).await?;

    let user_ok = ct_eq(&user_buf, expected_user.as_bytes());
    let pass_ok = ct_eq(&pass_buf, expected_pass.as_bytes());
    let non_empty_user = ulen > 0 || expected_user.is_empty();
    if !(user_ok & pass_ok & non_empty_user) {
        write_and_flush(stream, &[RFC1929_VERSION, RFC1929_FAILURE]).await;
        return Err(ApiForgeError::Server("SOCKS5 authentication failed".into()));
    }
    stream.write_all(&[RFC1929_VERSION, RFC1929_SUCCESS]).await?;
    stream.flush().await?;
    Ok(())
}

async fn read_socks5_addr(stream: &mut TcpStream, atyp: u8) -> Result<String, ApiForgeError> {
    match atyp {
        0x01 => { let mut ip = [0u8; 4]; stream.read_exact(&mut ip).await?; Ok(Ipv4Addr::from(ip).to_string()) }
        0x03 => {
            let n = stream.read_u8().await?;
            if n == 0 { send_socks5_reply(stream, 0x04).await; return Err(ApiForgeError::InvalidInput("empty SOCKS5 domain target".into())); }
            let mut buf = vec![0u8; usize::from(n)];
            stream.read_exact(&mut buf).await?;
            validate_domain(&buf)
        }
        0x04 => { let mut ip = [0u8; 16]; stream.read_exact(&mut ip).await?; Ok(Ipv6Addr::from(ip).to_string()) }
        _ => { send_socks5_reply(stream, 0x08).await; Err(ApiForgeError::InvalidInput(format!("unsupported SOCKS5 address type: 0x{atyp:02x}"))) }
    }
}

async fn handshake_socks4(stream: &mut TcpStream, auth: Option<(&str, &str)>) -> Result<SocksTarget, ApiForgeError> {
    let mut hdr = [0u8; 7];
    stream.read_exact(&mut hdr).await?;
    let [cd, p0, p1, ip0, ip1, ip2, ip3] = hdr;
    if cd != 0x01 { send_socks4_reply(stream, 0x5B).await; return Err(ApiForgeError::InvalidInput(format!("unsupported SOCKS4 command: 0x{cd:02x}"))); }
    let port = u16::from_be_bytes([p0, p1]);
    if port == 0 { send_socks4_reply(stream, 0x5B).await; return Err(ApiForgeError::InvalidInput("invalid SOCKS4 target port 0".into())); }
    let userid = read_cstring(stream, MAX_CSTRING_LEN).await?;
    if let Some((expected_user, _)) = auth {
        if !ct_eq(&userid, expected_user.as_bytes()) {
            send_socks4_reply(stream, 0x5B).await;
            return Err(ApiForgeError::Server("SOCKS4 user authentication failed".into()));
        }
    }
    let (host, protocol) = if ip0 == 0 && ip1 == 0 && ip2 == 0 && ip3 != 0 {
        let domain_bytes = read_cstring(stream, MAX_CSTRING_LEN).await?;
        match validate_domain(&domain_bytes) {
            Ok(domain) => (domain, "socks4a"),
            Err(err) => { send_socks4_reply(stream, 0x5B).await; return Err(err); }
        }
    } else { (Ipv4Addr::new(ip0, ip1, ip2, ip3).to_string(), "socks4") };
    send_socks4_reply(stream, 0x5A).await;
    Ok(SocksTarget { host, port, protocol })
}

async fn send_socks5_reply(stream: &mut TcpStream, rep: u8) { write_and_flush(stream, &[0x05, rep, 0x00, 0x01, 0, 0, 0, 0, 0, 0]).await; }
async fn send_socks4_reply(stream: &mut TcpStream, status: u8) { write_and_flush(stream, &[0x00, status, 0, 0, 0, 0, 0, 0]).await; }
async fn write_and_flush<S: AsyncWriteExt + Unpin>(stream: &mut S, data: &[u8]) { let _ = stream.write_all(data).await; let _ = stream.flush().await; }

async fn read_cstring(stream: &mut TcpStream, max_len: usize) -> Result<Vec<u8>, ApiForgeError> {
    let mut out = Vec::new();
    for _ in 0..=max_len { let b = stream.read_u8().await?; if b == 0 { return Ok(out); } out.push(b); }
    Err(ApiForgeError::InvalidInput("SOCKS null-terminated field exceeds limit".into()))
}

fn validate_domain(bytes: &[u8]) -> Result<String, ApiForgeError> {
    if bytes.is_empty() { return Err(ApiForgeError::InvalidInput("empty SOCKS target domain".into())); }
    if bytes.iter().any(|&b| b < 0x21 || b == 0x7F || matches!(b, b'/' | b'\\' | b'@')) {
        return Err(ApiForgeError::InvalidInput("invalid characters in SOCKS domain".into()));
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| ApiForgeError::InvalidInput("non-UTF8 SOCKS domain target".into()))
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        diff |= usize::from(a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0));
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn socks5_domain_and_rfc1929_auth_succeed() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let (mut s1, _) = listener.accept().await.unwrap();
            let t1 = handshake_socks(&mut s1, None).await.unwrap();
            let (mut s2, _) = listener.accept().await.unwrap();
            let t2 = handshake_socks(&mut s2, Some(("alice", "s3cr3t"))).await.unwrap();
            (t1, t2)
        });
        let mut c1 = TcpStream::connect(addr).await.unwrap();
        c1.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
        let mut m = [0u8; 2]; c1.read_exact(&mut m).await.unwrap(); assert_eq!(m, [0x05, 0x00]);
        let mut req1 = vec![0x05, 0x01, 0x00, 0x03, 15]; req1.extend_from_slice(b"api.example.com"); req1.extend_from_slice(&443u16.to_be_bytes());
        c1.write_all(&req1).await.unwrap();
        let mut rep = [0u8; 10]; c1.read_exact(&mut rep).await.unwrap(); assert_eq!([rep[0], rep[1]], [0x05, 0x00]);

        let mut c2 = TcpStream::connect(addr).await.unwrap();
        c2.write_all(&[0x05, 0x02, 0x00, 0x02]).await.unwrap();
        c2.read_exact(&mut m).await.unwrap(); assert_eq!(m, [0x05, 0x02]);
        c2.write_all(b"\x01\x05alice\x06s3cr3t").await.unwrap();
        let mut a = [0u8; 2]; c2.read_exact(&mut a).await.unwrap(); assert_eq!(a, [0x01, 0x00]);
        let mut req2 = vec![0x05, 0x01, 0x00, 0x04]; req2.extend_from_slice(&Ipv6Addr::LOCALHOST.octets()); req2.extend_from_slice(&8443u16.to_be_bytes());
        c2.write_all(&req2).await.unwrap();
        c2.read_exact(&mut rep).await.unwrap(); assert_eq!(rep[1], 0x00);
        let (t1, t2) = srv.await.unwrap();
        assert_eq!(t1, SocksTarget { host: "api.example.com".into(), port: 443, protocol: "socks5" });
        assert_eq!(t2, SocksTarget { host: "::1".into(), port: 8443, protocol: "socks5" });
    }

    #[tokio::test]
    async fn socks5_rfc1929_rejects_bad_credentials_bad_ver_and_missing_method() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            for _ in 0..3 { let (mut s, _) = listener.accept().await.unwrap(); assert!(handshake_socks(&mut s, Some(("alice", "s3cr3t"))).await.is_err()); }
        });
        let (mut m, mut a) = ([0u8; 2], [0u8; 2]);
        let mut c1 = TcpStream::connect(addr).await.unwrap();
        c1.write_all(&[0x05, 0x01, 0x02]).await.unwrap(); c1.read_exact(&mut m).await.unwrap(); assert_eq!(m, [0x05, 0x02]);
        c1.write_all(b"\x01\x05alice\x05wrong").await.unwrap(); c1.read_exact(&mut a).await.unwrap(); assert_eq!(a, [0x01, 0x01]);

        let mut c2 = TcpStream::connect(addr).await.unwrap();
        c2.write_all(&[0x05, 0x01, 0x02]).await.unwrap(); c2.read_exact(&mut m).await.unwrap(); assert_eq!(m, [0x05, 0x02]);
        c2.write_all(b"\x02\x00").await.unwrap(); c2.read_exact(&mut a).await.unwrap(); assert_eq!(a, [0x01, 0x01]);

        let mut c3 = TcpStream::connect(addr).await.unwrap();
        c3.write_all(&[0x05, 0x01, 0x00]).await.unwrap(); c3.read_exact(&mut m).await.unwrap(); assert_eq!(m, [0x05, 0xFF]);
        srv.await.unwrap();

        let cfg = SocksAuthConfig { enabled: true, username: "dev".into(), password: "pw".into() };
        assert!(cfg.validate().is_ok() && cfg.as_pair() == Some(("dev", "pw")));
        assert!(SocksAuthConfig { enabled: true, username: String::new(), password: "pw".into() }.validate().is_err());
    }

    #[tokio::test]
    async fn socks4a_domain_handshake_succeeds() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { let (mut sock, _) = listener.accept().await.unwrap(); handshake_socks(&mut sock, None).await.unwrap() });
        let mut client = TcpStream::connect(addr).await.unwrap();
        let mut req = vec![0x04, 0x01]; req.extend_from_slice(&8080u16.to_be_bytes());
        req.extend_from_slice(&[0, 0, 0, 1]); req.extend_from_slice(b"dev\0service.internal\0");
        client.write_all(&req).await.unwrap();
        let mut rep = [0u8; 8]; client.read_exact(&mut rep).await.unwrap(); assert_eq!([rep[0], rep[1]], [0x00, 0x5A]);
        assert_eq!(server.await.unwrap(), SocksTarget { host: "service.internal".into(), port: 8080, protocol: "socks4a" });
    }
}
