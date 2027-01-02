use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};

use crate::models::{KeyValueItem, ProxyTrafficEntry};
use crate::net::proxy_rules::{evaluate_gateway, gateway_is_block};
use crate::net::proxy_tunnel::ProxyContext;
use crate::net::redact::now_ms;

const UDP_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_UDP_DATAGRAM: usize = 65_535;
const MAX_TRACKED_TARGETS: usize = 64;

/// Parses an RFC 1928 SOCKS5 UDP datagram (`RSV=0x0000`, `FRAG=0x00`, `ATYP`, `DST.ADDR`, `DST.PORT`, `DATA`).
pub fn parse_socks5_udp_packet(pkt: &[u8]) -> Option<(String, u16, &[u8])> {
    if pkt.len() < 4 || pkt[0] != 0x00 || pkt[1] != 0x00 || pkt[2] != 0x00 { return None; }
    let (host, port_off) = match pkt[3] {
        0x01 if pkt.len() >= 10 => (Ipv4Addr::new(pkt[4], pkt[5], pkt[6], pkt[7]).to_string(), 8),
        0x03 if pkt.len() >= 5 => {
            let dlen = usize::from(pkt[4]);
            if dlen == 0 || pkt.len() < 5 + dlen + 2 { return None; }
            let raw = &pkt[5..5 + dlen];
            if raw.iter().any(|&b| b < 0x21 || b == 0x7F || matches!(b, b'/' | b'\\' | b'@')) { return None; }
            (std::str::from_utf8(raw).ok()?.to_string(), 5 + dlen)
        }
        0x04 if pkt.len() >= 22 => {
            let octets: [u8; 16] = pkt[4..20].try_into().ok()?;
            (Ipv6Addr::from(octets).to_string(), 20)
        }
        _ => return None,
    };
    let port = u16::from_be_bytes([pkt[port_off], pkt[port_off + 1]]);
    (port != 0).then_some((host, port, &pkt[port_off + 2..]))
}

/// Encodes destination host, port, and payload into an RFC 1928 SOCKS5 UDP datagram.
pub fn build_socks5_udp_packet(host: &str, port: u16, payload: &[u8]) -> Vec<u8> {
    let clean = host.trim().trim_start_matches('[').trim_end_matches(']');
    let mut out = Vec::with_capacity(22 + payload.len());
    out.extend_from_slice(&[0x00, 0x00, 0x00]);
    if let Ok(ip4) = clean.parse::<Ipv4Addr>() {
        out.push(0x01); out.extend_from_slice(&ip4.octets());
    } else if let Ok(ip6) = clean.parse::<Ipv6Addr>() {
        out.push(0x04); out.extend_from_slice(&ip6.octets());
    } else {
        let bytes = clean.as_bytes();
        let len = bytes.len().min(255);
        out.push(0x03); out.push(len as u8); out.extend_from_slice(&bytes[..len]);
    }
    out.extend_from_slice(&port.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

#[derive(Default)]
struct UdpStats { tx_bytes: usize, rx_bytes: usize, tx_pkts: u64, rx_pkts: u64, quic: Option<crate::net::proxy_quic::QuicInitialInfo> }

/// Handles a SOCKS5 `UDP ASSOCIATE` session: binds an ephemeral UDP relay socket, writes RFC 1928 reply,
/// relays UDP datagrams until `ctrl_stream` closes or 120s idle, and records `socks5-udp` traffic entries.
pub(crate) async fn handle_socks5_udp_associate(
    mut ctrl_stream: TcpStream,
    process_name: String,
    ctx: Arc<ProxyContext>,
) {
    let (Ok(client_sock), Ok(remote_sock)) = (UdpSocket::bind("127.0.0.1:0").await, UdpSocket::bind("0.0.0.0:0").await) else {
        let _ = ctrl_stream.write_all(&[0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]).await;
        return;
    };
    let Ok(bind_addr) = client_sock.local_addr() else { return };
    let reply = build_bind_reply(bind_addr);
    if ctrl_stream.write_all(&reply).await.is_err() || ctrl_stream.flush().await.is_err() { return; }

    let started = Instant::now();
    let mut client_addr: Option<SocketAddr> = None;
    let mut stats: HashMap<(String, u16), UdpStats> = HashMap::new();
    let (mut ctrl_buf, mut cli_buf, mut rem_buf) = ([0u8; 64], vec![0u8; MAX_UDP_DATAGRAM], vec![0u8; MAX_UDP_DATAGRAM]);
    let idle = tokio::time::sleep(UDP_IDLE_TIMEOUT);
    tokio::pin!(idle);

    loop {
        tokio::select! {
            () = &mut idle => break,
            r = ctrl_stream.read(&mut ctrl_buf) => match r { Ok(0) | Err(_) => break, Ok(_) => {} },
            r = client_sock.recv_from(&mut cli_buf) => {
                let Ok((n, src)) = r else { break };
                idle.as_mut().reset(tokio::time::Instant::now() + UDP_IDLE_TIMEOUT);
                match client_addr { None => client_addr = Some(src), Some(k) if k != src => continue, _ => {} }
                let Some((host, port, payload)) = parse_socks5_udp_packet(&cli_buf[..n]) else { continue };
                let rules = ctx.snapshot_rules();
                if evaluate_gateway(&rules.gateway_rules, "UDP", &format!("udp://{host}:{port}"), &host).is_some_and(gateway_is_block) { continue; }
                if let Some(dest) = resolve_udp_ipv4(&host, port).await {
                    if remote_sock.send_to(payload, dest).await.is_ok() {
                        let key = (dest.ip().to_string(), dest.port());
                        if stats.len() < MAX_TRACKED_TARGETS || stats.contains_key(&key) {
                            let s = stats.entry(key).or_default();
                            s.tx_bytes = s.tx_bytes.saturating_add(payload.len());
                            s.tx_pkts = s.tx_pkts.saturating_add(1);
                            if s.quic.is_none() { s.quic = crate::net::proxy_quic::inspect_quic_initial(payload); }
                        }
                    }
                }
            }
            r = remote_sock.recv_from(&mut rem_buf) => {
                let Ok((n, src)) = r else { break };
                idle.as_mut().reset(tokio::time::Instant::now() + UDP_IDLE_TIMEOUT);
                let Some(cli) = client_addr else { continue };
                let src_host = src.ip().to_string();
                let wrapped = build_socks5_udp_packet(&src_host, src.port(), &rem_buf[..n]);
                if client_sock.send_to(&wrapped, cli).await.is_ok() {
                    let key = (src_host, src.port());
                    if stats.len() < MAX_TRACKED_TARGETS || stats.contains_key(&key) {
                        let s = stats.entry(key).or_default();
                        s.rx_bytes = s.rx_bytes.saturating_add(n);
                        s.rx_pkts = s.rx_pkts.saturating_add(1);
                    }
                }
            }
        }
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    for ((host, port), s) in stats {
        let display_host = s.quic.as_ref().and_then(|q| q.sni.clone()).unwrap_or(host);
        if ctx.is_excluded(&display_host) { continue; }
        let (method, url, proto, tags, mut hdrs, preview) = if let Some(q) = s.quic {
            let mut h = vec![
                KeyValueItem { key: "X-QUIC-Version".into(), value: q.version.clone(), enabled: true },
                KeyValueItem { key: "X-QUIC-DCID".into(), value: q.dcid_hex.clone(), enabled: true },
            ];
            if !q.alpn.is_empty() { h.push(KeyValueItem { key: "X-QUIC-ALPN".into(), value: q.alpn.join(", "), enabled: true }); }
            let pr = format!("HTTP/3 QUIC {} to {display_host}:{port} (ALPN: {}, tx {} B, rx {} B)", q.version, q.alpn.join(","), s.tx_bytes, s.rx_bytes);
            ("QUIC".into(), format!("https://{display_host}:{port}"), "http3-quic".into(), vec!["quic".into(), "http3".into()], h, pr)
        } else {
            let pr = format!("SOCKS5 UDP relay to {display_host}:{port} (tx {} B, rx {} B)", s.tx_bytes, s.rx_bytes);
            ("UDP".into(), format!("udp://{display_host}:{port}"), "socks5-udp".into(), vec!["socks5-udp".into()], vec![], pr)
        };
        hdrs.push(KeyValueItem { key: "X-Tunnel-Bytes".into(), value: format!("tx={}B ({} pkts), rx={}B ({} pkts)", s.tx_bytes, s.tx_pkts, s.rx_bytes, s.rx_pkts), enabled: true });
        ctx.record(ProxyTrafficEntry {
            id: uuid::Uuid::new_v4().to_string(), timestamp_ms: now_ms(), method, url, status: 200, duration_ms,
            request_headers: vec![], response_headers: hdrs, request_body_preview: String::new(),
            response_body_preview: preview, size_bytes: s.tx_bytes.saturating_add(s.rx_bytes),
            protocol: proto, host: display_host, content_type: "udp".into(), tags,
            process_name: process_name.clone(), ws_frames: vec![],
        });
    }
}

fn build_bind_reply(addr: SocketAddr) -> Vec<u8> {
    let mut rep = vec![0x05, 0x00, 0x00];
    match addr {
        SocketAddr::V4(v4) => { rep.push(0x01); rep.extend_from_slice(&v4.ip().octets()); rep.extend_from_slice(&v4.port().to_be_bytes()); }
        SocketAddr::V6(v6) => { rep.push(0x04); rep.extend_from_slice(&v6.ip().octets()); rep.extend_from_slice(&v6.port().to_be_bytes()); }
    }
    rep
}

async fn resolve_udp_ipv4(host: &str, port: u16) -> Option<SocketAddr> {
    if let Ok(ip4) = host.parse::<Ipv4Addr>() { return Some(SocketAddr::from((ip4, port))); }
    tokio::net::lookup_host((host, port)).await.ok()?.find(SocketAddr::is_ipv4)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::{Mutex, RwLock};
    use tokio::net::TcpListener;
    use crate::models_proxy::ProxyRulesBundle;
    use crate::net::{proxy_breakpoint::BreakpointManager, proxy_ca::ProxyCaManager, proxy_script::ProxyScriptManager};

    #[test]
    fn encodes_decodes_socks5_udp_packets_and_rejects_invalid() {
        let p4 = build_socks5_udp_packet("127.0.0.1", 5353, b"ping");
        assert_eq!(parse_socks5_udp_packet(&p4), Some(("127.0.0.1".into(), 5353, &b"ping"[..])));
        let pd = build_socks5_udp_packet("dns.example.com", 53, b"query");
        assert_eq!(parse_socks5_udp_packet(&pd), Some(("dns.example.com".into(), 53, &b"query"[..])));
        let p6 = build_socks5_udp_packet("::1", 9000, b"v6");
        assert_eq!(parse_socks5_udp_packet(&p6), Some(("::1".into(), 9000, &b"v6"[..])));
        assert_eq!(parse_socks5_udp_packet(&[0x00, 0x00, 0x01, 0x01, 127, 0, 0, 1, 0, 53]), None);
        assert_eq!(parse_socks5_udp_packet(&[0x01, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 53]), None);
        assert_eq!(parse_socks5_udp_packet(&[0x00, 0x00, 0x00, 0x01, 127, 0]), None);
    }

    #[tokio::test]
    async fn relays_live_udp_echo_and_records_capture_entry() {
        let echo_sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let echo_addr = echo_sock.local_addr().unwrap();
        let echo_task = tokio::spawn(async move {
            let mut buf = [0u8; 256];
            if let Ok((n, peer)) = echo_sock.recv_from(&mut buf).await {
                let mut reply = b"echo:".to_vec();
                reply.extend_from_slice(&buf[..n]);
                let _ = echo_sock.send_to(&reply, peer).await;
            }
        });
        let entries = Arc::new(Mutex::new(VecDeque::new()));
        let ctx = Arc::new(ProxyContext {
            client: reqwest::Client::new(), entries: Arc::clone(&entries),
            exclude_hosts: Arc::new(RwLock::new(Vec::new())), rules: Arc::new(RwLock::new(ProxyRulesBundle::default())),
            ca: Arc::new(ProxyCaManager::new(None)), breakpoints: Arc::new(BreakpointManager::default()),
            scripts: Arc::new(ProxyScriptManager::default()), client_certs: Arc::new(RwLock::new(Vec::new())),
            socks_auth: Arc::new(RwLock::new(Default::default())),
            dns_hosts: Arc::new(Default::default()),
            map_rules: Arc::new(Default::default()),
            mitm_enabled: false, callback: Arc::new(|_| {}),
        });
        let ctrl_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let ctrl_addr = ctrl_listener.local_addr().unwrap();
        let relay_task = tokio::spawn(async move {
            let (srv_ctrl, _) = ctrl_listener.accept().await.unwrap();
            handle_socks5_udp_associate(srv_ctrl, "udp-test".into(), ctx).await;
        });
        let mut cli_ctrl = TcpStream::connect(ctrl_addr).await.unwrap();
        let mut rep = [0u8; 10];
        cli_ctrl.read_exact(&mut rep).await.unwrap();
        assert_eq!(&rep[..4], &[0x05, 0x00, 0x00, 0x01]);
        let relay_addr = (Ipv4Addr::new(rep[4], rep[5], rep[6], rep[7]), u16::from_be_bytes([rep[8], rep[9]]));
        let cli_udp = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        cli_udp.send_to(&build_socks5_udp_packet(&echo_addr.ip().to_string(), echo_addr.port(), b"hello"), relay_addr).await.unwrap();
        let mut resp_buf = [0u8; 256];
        let (rn, _) = tokio::time::timeout(Duration::from_secs(3), cli_udp.recv_from(&mut resp_buf)).await.unwrap().unwrap();
        let (rh, rp, rdata) = parse_socks5_udp_packet(&resp_buf[..rn]).unwrap();
        assert_eq!((rh, rp, rdata), (echo_addr.ip().to_string(), echo_addr.port(), &b"echo:hello"[..]));
        drop(cli_ctrl);
        let _ = tokio::time::timeout(Duration::from_secs(3), relay_task).await;
        let _ = echo_task.await;
        let captured = entries.lock().unwrap();
        assert_eq!(captured.len(), 1);
        assert_eq!(captured[0].protocol, "socks5-udp");
        assert!(captured[0].size_bytes >= 15);
    }
}
