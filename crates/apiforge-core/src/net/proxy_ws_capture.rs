use std::fmt::Write as _;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::net::redact::now_ms;

const MAX_PAYLOAD_PREVIEW: usize = 4096;
const MAX_HEX_PREVIEW_BYTES: usize = 1024;
const MAX_CAPTURED_FRAMES: usize = 200;
const MAX_PARSE_BUFFER_BYTES: usize = 2 * 1024 * 1024;
const WS_IDLE_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CapturedWsFrame {
    pub direction: String,
    pub opcode: String,
    pub payload: String,
    pub size_bytes: usize,
    pub timestamp_ms: u64,
}

/// Incrementally parses complete RFC 6455 WebSocket frames from `buf`, unmasking client frames,
/// capping payload previews at 4096 bytes, and capping total captured frames at `max_frames`.
pub fn parse_ws_frames(
    buf: &mut Vec<u8>,
    direction: &str,
    max_frames: usize,
    out: &mut Vec<CapturedWsFrame>,
) {
    if out.len() >= max_frames {
        buf.clear();
        return;
    }

    while out.len() < max_frames && buf.len() >= 2 {
        let opcode_num = buf[0] & 0x0F;
        let masked = (buf[1] & 0x80) != 0;
        let len_code = buf[1] & 0x7F;

        let (payload_len_u64, mut offset) = match len_code {
            0..=125 => (u64::from(len_code), 2usize),
            126 => {
                if buf.len() < 4 {
                    break;
                }
                (u64::from(u16::from_be_bytes([buf[2], buf[3]])), 4usize)
            }
            127 => {
                if buf.len() < 10 {
                    break;
                }
                let len = u64::from_be_bytes([
                    buf[2], buf[3], buf[4], buf[5], buf[6], buf[7], buf[8], buf[9],
                ]);
                (len, 10usize)
            }
            _ => unreachable!(),
        };

        let mask_key = if masked {
            if buf.len() < offset + 4 {
                break;
            }
            let key = [buf[offset], buf[offset + 1], buf[offset + 2], buf[offset + 3]];
            offset += 4;
            Some(key)
        } else {
            None
        };

        if payload_len_u64 > MAX_PARSE_BUFFER_BYTES as u64 {
            buf.clear();
            break;
        }
        let Ok(payload_len) = usize::try_from(payload_len_u64) else {
            buf.clear();
            break;
        };
        let Some(total_len) = offset.checked_add(payload_len) else {
            buf.clear();
            break;
        };
        if buf.len() < total_len {
            if buf.len() > MAX_PARSE_BUFFER_BYTES {
                buf.clear();
            }
            break;
        }

        let preview_len = payload_len.min(MAX_PAYLOAD_PREVIEW);
        let mut preview = buf[offset..offset + preview_len].to_vec();
        if let Some(key) = mask_key {
            for (idx, byte) in preview.iter_mut().enumerate() {
                *byte ^= key[idx % 4];
            }
        }

        let opcode = opcode_name(opcode_num);
        let payload = format_frame_payload(opcode, &preview);
        out.push(CapturedWsFrame {
            direction: direction.to_string(),
            opcode: opcode.to_string(),
            payload,
            size_bytes: payload_len,
            timestamp_ms: now_ms(),
        });
        buf.drain(..total_len);
    }

    if out.len() >= max_frames {
        buf.clear();
    }
}

/// Bidirectionally relays raw WebSocket stream bytes while passively decoding and capturing
/// RFC 6455 frames from both directions without mutating the wire traffic.
pub async fn relay_and_capture_websocket<C, U>(
    client: C,
    upstream: U,
) -> (u64, u64, Vec<CapturedWsFrame>)
where
    C: AsyncRead + AsyncWrite + Unpin,
    U: AsyncRead + AsyncWrite + Unpin,
{
    let (mut client_r, mut client_w) = tokio::io::split(client);
    let (mut upstream_r, mut upstream_w) = tokio::io::split(upstream);
    let captured = Arc::new(Mutex::new(Vec::new()));

    let (tx, rx) = tokio::join!(
        pump_ws_direction(&mut client_r, &mut upstream_w, "client", &captured),
        pump_ws_direction(&mut upstream_r, &mut client_w, "server", &captured),
    );

    let frames = captured
        .lock()
        .map(|mut guard| std::mem::take(&mut *guard))
        .unwrap_or_default();
    (tx, rx, frames)
}

async fn pump_ws_direction<R, W>(
    reader: &mut R,
    writer: &mut W,
    direction: &str,
    captured: &Arc<Mutex<Vec<CapturedWsFrame>>>,
) -> u64
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut chunk = [0u8; 16 * 1024];
    let mut parse_buf = Vec::new();
    let mut total_bytes = 0u64;

    loop {
        let Ok(Ok(n)) = tokio::time::timeout(WS_IDLE_TIMEOUT, reader.read(&mut chunk)).await else {
            break;
        };
        if n == 0
            || tokio::time::timeout(WS_IDLE_TIMEOUT, writer.write_all(&chunk[..n]))
                .await
                .is_err()
        {
            break;
        }
        total_bytes = total_bytes.saturating_add(n as u64);

        if let Ok(mut guard) = captured.lock() {
            if guard.len() >= MAX_CAPTURED_FRAMES {
                parse_buf.clear();
            } else if parse_buf.len().saturating_add(n) <= MAX_PARSE_BUFFER_BYTES {
                parse_buf.extend_from_slice(&chunk[..n]);
                parse_ws_frames(&mut parse_buf, direction, MAX_CAPTURED_FRAMES, &mut guard);
            } else {
                parse_buf.clear();
            }
        }
    }

    let _ = writer.shutdown().await;
    total_bytes
}

fn opcode_name(opcode: u8) -> &'static str {
    match opcode {
        0x0 => "continuation",
        0x1 => "text",
        0x2 => "binary",
        0x8 => "close",
        0x9 => "ping",
        0xA => "pong",
        _ => "unknown",
    }
}

fn format_frame_payload(opcode: &str, preview: &[u8]) -> String {
    match opcode {
        "text" | "continuation" => String::from_utf8_lossy(preview).into_owned(),
        "close" => {
            if preview.len() >= 2 {
                let code = u16::from_be_bytes([preview[0], preview[1]]);
                let reason = String::from_utf8_lossy(&preview[2..]);
                let trimmed = reason.trim();
                if trimmed.is_empty() { code.to_string() } else { format!("{code} {trimmed}") }
            } else {
                String::new()
            }
        }
        "ping" | "pong" => match std::str::from_utf8(preview) {
            Ok(s) if !s.chars().any(char::is_control) => s.to_string(),
            _ => format_hex_preview(preview),
        },
        _ => format_hex_preview(preview),
    }
}

fn format_hex_preview(bytes: &[u8]) -> String {
    let slice = &bytes[..bytes.len().min(MAX_HEX_PREVIEW_BYTES)];
    let mut out = String::with_capacity(slice.len().saturating_mul(3));
    for (idx, b) in slice.iter().enumerate() {
        if idx > 0 {
            out.push(' ');
        }
        let _ = write!(out, "{b:02X}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_ws_frame(opcode: u8, payload: &[u8], mask: Option<[u8; 4]>) -> Vec<u8> {
        let mut frame = vec![0x80 | (opcode & 0x0F)];
        let mask_bit = if mask.is_some() { 0x80 } else { 0x00 };
        if payload.len() < 126 {
            frame.push(mask_bit | (payload.len() as u8));
        } else {
            frame.push(mask_bit | 126);
            frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
        }
        if let Some(key) = mask {
            frame.extend_from_slice(&key);
            for (i, &b) in payload.iter().enumerate() {
                frame.push(b ^ key[i % 4]);
            }
        } else {
            frame.extend_from_slice(payload);
        }
        frame
    }

    #[test]
    fn decodes_masked_client_and_unmasked_server_frames() {
        let mut client_buf = encode_ws_frame(0x1, b"hello proxy", Some([0x37, 0xFA, 0x21, 0x3D]));
        let mut frames = Vec::new();
        parse_ws_frames(&mut client_buf, "client", 200, &mut frames);
        assert!(client_buf.is_empty());
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].direction, "client");
        assert_eq!(frames[0].opcode, "text");
        assert_eq!(frames[0].payload, "hello proxy");
        assert_eq!(frames[0].size_bytes, 11);

        let mut server_buf = encode_ws_frame(0x1, &[b'A'; 5000], None);
        server_buf.extend_from_slice(&encode_ws_frame(0x2, &[0xDE, 0xAD, 0xBE, 0xEF], None));
        server_buf.extend_from_slice(&encode_ws_frame(0x8, &[0x03, 0xE8, b'b', b'y', b'e'], None));
        parse_ws_frames(&mut server_buf, "server", 200, &mut frames);
        assert!(server_buf.is_empty());
        assert_eq!(frames.len(), 4);
        assert_eq!(frames[1].payload.len(), MAX_PAYLOAD_PREVIEW);
        assert_eq!(frames[1].size_bytes, 5000);
        assert_eq!(frames[2].opcode, "binary");
        assert_eq!(frames[2].payload, "DE AD BE EF");
        assert_eq!(frames[3].opcode, "close");
        assert_eq!(frames[3].payload, "1000 bye");
    }

    #[tokio::test]
    async fn relays_and_captures_bidirectional_websocket_streams() {
        let (mut fake_client, proxy_client_side) = tokio::io::duplex(4096);
        let (proxy_upstream_side, mut fake_upstream) = tokio::io::duplex(4096);
        let relay = tokio::spawn(relay_and_capture_websocket(proxy_client_side, proxy_upstream_side));

        let c_frame = encode_ws_frame(0x1, br#"{"ping":1}"#, Some([1, 2, 3, 4]));
        let s_frame = encode_ws_frame(0x1, br#"{"pong":1}"#, None);

        fake_client.write_all(&c_frame).await.unwrap();
        let mut up_buf = vec![0u8; c_frame.len()];
        fake_upstream.read_exact(&mut up_buf).await.unwrap();
        assert_eq!(up_buf, c_frame);

        fake_upstream.write_all(&s_frame).await.unwrap();
        let mut cli_buf = vec![0u8; s_frame.len()];
        fake_client.read_exact(&mut cli_buf).await.unwrap();
        assert_eq!(cli_buf, s_frame);

        drop(fake_client);
        drop(fake_upstream);

        let (tx, rx, frames) = relay.await.unwrap();
        assert_eq!((tx, rx), (c_frame.len() as u64, s_frame.len() as u64));
        assert_eq!(frames.len(), 2);
        assert!(frames.iter().any(|f| f.direction == "client" && f.payload == r#"{"ping":1}"#));
        assert!(frames.iter().any(|f| f.direction == "server" && f.payload == r#"{"pong":1}"#));
    }
}
