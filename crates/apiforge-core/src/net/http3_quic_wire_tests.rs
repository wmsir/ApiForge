use super::*;
use tokio::net::UdpSocket;

#[test]
fn encodes_and_parses_quic_initial_packet_with_padding() {
    let pkt = QuicInitialPacket::new(
        QUIC_VERSION_1,
        vec![0x83, 0x94, 0xc8, 0xf0, 0x3e, 0x51, 0x57, 0x08],
        vec![0xaa, 0xbb, 0xcc, 0xdd],
        b"hello-quic-crypto".to_vec(),
    )
    .with_token(vec![0xde, 0xad, 0xbe, 0xef])
    .with_packet_number(42);

    let padded = pkt.encode(true).expect("encode padded");
    assert!(padded.len() >= QUIC_MIN_INITIAL_BYTES);

    let decoded = QuicInitialPacket::parse(&padded).expect("parse padded");
    assert_eq!(decoded.version, QUIC_VERSION_1);
    assert_eq!(decoded.dcid, pkt.dcid);
    assert_eq!(decoded.scid, pkt.scid);
    assert_eq!(decoded.token, pkt.token);
    assert_eq!(decoded.packet_number, 42);
    assert!(decoded.payload.starts_with(b"hello-quic-crypto"));

    let compact = pkt.encode(false).expect("encode compact");
    assert!(compact.len() < 100);
    assert_eq!(QuicInitialPacket::parse(&compact).expect("parse compact"), pkt);
}

#[test]
fn parses_version_negotiation_retry_and_short_header() {
    let mut vn = vec![0x80, 0x00, 0x00, 0x00, 0x00, 0x04, 1, 2, 3, 4, 0x02, 5, 6];
    vn.extend_from_slice(&QUIC_VERSION_1.to_be_bytes());
    vn.extend_from_slice(&QUIC_VERSION_2.to_be_bytes());
    let parsed_vn = parse_quic_packet(&vn).expect("parse vn");
    assert_eq!(parsed_vn.kind, QuicPacketKind::VersionNegotiation);
    assert_eq!(parsed_vn.supported_versions, vec![QUIC_VERSION_1, QUIC_VERSION_2]);

    let mut retry = vec![0xf0];
    retry.extend_from_slice(&QUIC_VERSION_1.to_be_bytes());
    retry.push(2);
    retry.extend_from_slice(&[0x11, 0x22]);
    retry.push(2);
    retry.extend_from_slice(&[0x33, 0x44]);
    retry.extend_from_slice(b"retry-tok");
    retry.extend_from_slice(&[0xee; 16]);
    let parsed_retry = parse_quic_packet(&retry).expect("parse retry");
    assert_eq!(parsed_retry.kind, QuicPacketKind::Retry);
    assert_eq!(parsed_retry.retry_token, b"retry-tok");

    let short = parse_quic_packet(&[0x40, 0x01, 0x02, 0x03]).expect("parse short");
    assert_eq!(short.kind, QuicPacketKind::ShortHeader);
    assert_eq!(short.payload_len, 3);
}

#[test]
fn rejects_invalid_initial_and_varint_roundtrips() {
    let bad = QuicInitialPacket::new(0, vec![1], vec![2], vec![]);
    assert!(bad.encode(false).is_err());
    let oversized = QuicInitialPacket::new(QUIC_VERSION_1, vec![0; 21], vec![], vec![]);
    assert!(oversized.encode(false).is_err());

    let mut buf = Vec::new();
    for v in [0u64, 63, 64, 16_383, 16_384, 1_073_741_823, 1_073_741_824] {
        write_quic_varint(&mut buf, v);
    }
    let mut pos = 0;
    for expected in [0u64, 63, 64, 16_383, 16_384, 1_073_741_823, 1_073_741_824] {
        assert_eq!(read_quic_varint(&buf, &mut pos), Some(expected));
    }
    assert_eq!(pos, buf.len());
}

#[tokio::test]
async fn probes_loopback_udp_quic_version_negotiation_and_retry() {
    let server = UdpSocket::bind("127.0.0.1:0").await.expect("bind server");
    let addr = server.local_addr().expect("server addr");

    let handle = tokio::spawn(async move {
        let mut buf = [0u8; 2048];
        if let Ok((n, peer)) = server.recv_from(&mut buf).await {
            let req = QuicInitialPacket::parse(&buf[..n]).expect("server parse initial");
            let mut retry = vec![0xf0];
            retry.extend_from_slice(&QUIC_VERSION_1.to_be_bytes());
            retry.push(req.scid.len() as u8);
            retry.extend_from_slice(&req.scid);
            retry.push(req.dcid.len() as u8);
            retry.extend_from_slice(&req.dcid);
            retry.extend_from_slice(b"tok123");
            retry.extend_from_slice(&[0xaa; 16]);
            let _ = server.send_to(&retry, peer).await;
        }
    });

    let report = probe_quic_handshake("127.0.0.1", addr.port(), 2_000).await;
    let _ = handle.await;

    assert!(report.quic_reachable);
    assert!(report.retry_received);
    assert!(report.wire_bytes_sent >= QUIC_MIN_INITIAL_BYTES);
    assert!(report.wire_bytes_received > 0);
    assert_eq!(report.supported_versions, vec!["v1 (0x00000001)".to_string()]);
    assert!(report.error.is_none());
}
