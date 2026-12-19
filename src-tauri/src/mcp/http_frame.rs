use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::Instant;

use crate::net::redact::{sanitize_header_name, sanitize_header_value};

pub const MAX_MCP_REQ_BODY_BYTES: usize = 1024 * 1024;
const MAX_HEAD_BYTES: usize = 32 * 1024;
const MAX_CHUNK_LINE_BYTES: usize = 4 * 1024;
const MAX_TRAILER_BYTES: usize = 8 * 1024;
const TOTAL_READ_TIMEOUT: Duration = Duration::from_secs(15);
const PER_READ_TIMEOUT: Duration = Duration::from_secs(10);
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);

pub struct ParsedHttpHead {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub content_length: Option<usize>,
    pub is_chunked: bool,
    pub leftover: Vec<u8>,
    pub deadline: Instant,
}

pub enum ReadHeadOutcome {
    Eof,
    Head(ParsedHttpHead),
    BadRequest(&'static str),
}

pub enum ReadBodyOutcome {
    Body(Vec<u8>),
    PayloadTooLarge,
    BadRequest(&'static str),
}

pub fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

async fn read_with_deadline(
    stream: &mut TcpStream,
    buf: &mut [u8],
    deadline: Instant,
) -> Result<usize, &'static str> {
    let now = Instant::now();
    if now >= deadline {
        return Err("Request read deadline exceeded");
    }
    let remaining = (deadline - now).min(PER_READ_TIMEOUT);
    match tokio::time::timeout(remaining, stream.read(buf)).await {
        Ok(Ok(n)) => Ok(n),
        Ok(Err(_)) => Err("Socket read error"),
        Err(_) => Err("Timed out reading request"),
    }
}

pub async fn read_http_head(stream: &mut TcpStream) -> ReadHeadOutcome {
    let deadline = Instant::now() + TOTAL_READ_TIMEOUT;
    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let Ok(n) = read_with_deadline(stream, &mut chunk, deadline).await else {
            return ReadHeadOutcome::Eof;
        };
        if n == 0 {
            return ReadHeadOutcome::Eof;
        }
        raw.extend_from_slice(&chunk[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if raw.len() > MAX_HEAD_BYTES {
            return ReadHeadOutcome::BadRequest("HTTP headers too large");
        }
    };

    let head_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let mut lines = head_str.split("\r\n");
    let Some(req_line) = lines.next() else {
        return ReadHeadOutcome::BadRequest("Missing HTTP request line");
    };
    let mut parts = req_line.split_whitespace();
    let (Some(method), Some(raw_target)) = (parts.next(), parts.next()) else {
        return ReadHeadOutcome::BadRequest("Malformed HTTP request line");
    };
    let path = raw_target.split('?').next().unwrap_or(raw_target).to_string();

    let mut headers = Vec::new();
    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    let mut host_seen = 0u8;
    let mut origin_seen = 0u8;
    let mut auth_seen = 0u8;

    for line in lines {
        let Some((k, v)) = line.split_once(':') else {
            return ReadHeadOutcome::BadRequest("Malformed HTTP header line");
        };
        let key = k.trim().to_string();
        let val = v.trim().to_string();
        if key.is_empty() {
            return ReadHeadOutcome::BadRequest("Empty HTTP header name");
        }
        if key.eq_ignore_ascii_case("host") {
            host_seen = host_seen.saturating_add(1);
            if host_seen > 1 {
                return ReadHeadOutcome::BadRequest("Duplicate Host header");
            }
        } else if key.eq_ignore_ascii_case("origin") {
            origin_seen = origin_seen.saturating_add(1);
            if origin_seen > 1 {
                return ReadHeadOutcome::BadRequest("Duplicate Origin header");
            }
        } else if key.eq_ignore_ascii_case("authorization") {
            auth_seen = auth_seen.saturating_add(1);
            if auth_seen > 1 {
                return ReadHeadOutcome::BadRequest("Duplicate Authorization header");
            }
        } else if key.eq_ignore_ascii_case("transfer-encoding") {
            let tokens: Vec<String> = val
                .split(',')
                .map(|t| t.trim().to_ascii_lowercase())
                .filter(|t| !t.is_empty())
                .collect();
            if tokens.len() != 1 || tokens[0] != "chunked" || is_chunked {
                return ReadHeadOutcome::BadRequest("Unsupported Transfer-Encoding header");
            }
            is_chunked = true;
        } else if key.eq_ignore_ascii_case("content-length") {
            if val.is_empty() || !val.bytes().all(|b| b.is_ascii_digit()) {
                return ReadHeadOutcome::BadRequest("Invalid Content-Length header");
            }
            let Ok(parsed) = val.parse::<usize>() else {
                return ReadHeadOutcome::BadRequest("Invalid Content-Length header");
            };
            if let Some(prev) = content_length {
                if prev != parsed {
                    return ReadHeadOutcome::BadRequest("Conflicting Content-Length headers");
                }
            }
            content_length = Some(parsed);
        }
        headers.push((key, val));
    }
    if is_chunked && content_length.is_some() {
        return ReadHeadOutcome::BadRequest("Conflicting Transfer-Encoding and Content-Length");
    }

    ReadHeadOutcome::Head(ParsedHttpHead {
        method: method.to_ascii_uppercase(),
        path,
        headers,
        content_length,
        is_chunked,
        leftover: raw[header_end + 4..].to_vec(),
        deadline,
    })
}

pub async fn read_http_body(
    stream: &mut TcpStream,
    head: ParsedHttpHead,
    max_bytes: usize,
) -> ReadBodyOutcome {
    if head.is_chunked {
        return read_chunked_body(stream, head.leftover, max_bytes, head.deadline).await;
    }
    let expected = head.content_length.unwrap_or(0);
    if expected > max_bytes {
        return ReadBodyOutcome::PayloadTooLarge;
    }
    let mut body = head.leftover;
    let mut tmp = [0u8; 4096];
    while body.len() < expected {
        let n = match read_with_deadline(stream, &mut tmp, head.deadline).await {
            Ok(n) => n,
            Err(msg) => return ReadBodyOutcome::BadRequest(msg),
        };
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(expected);
    ReadBodyOutcome::Body(body)
}

async fn read_chunked_body(
    stream: &mut TcpStream,
    mut buf: Vec<u8>,
    max_bytes: usize,
    deadline: Instant,
) -> ReadBodyOutcome {
    let mut decoded = Vec::new();
    let mut tmp = [0u8; 4096];
    loop {
        let line_end = loop {
            if let Some(pos) = buf.windows(2).position(|w| w == b"\r\n") {
                break pos;
            }
            if buf.len() > MAX_CHUNK_LINE_BYTES {
                return ReadBodyOutcome::BadRequest("Chunk size line too long");
            }
            let n = match read_with_deadline(stream, &mut tmp, deadline).await {
                Ok(n) if n > 0 => n,
                _ => return ReadBodyOutcome::BadRequest("Unexpected EOF in chunked body"),
            };
            buf.extend_from_slice(&tmp[..n]);
        };
        let size_line = String::from_utf8_lossy(&buf[..line_end]).to_string();
        buf.drain(..line_end + 2);
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        if hex_part.is_empty() || !hex_part.bytes().all(|b| b.is_ascii_hexdigit()) {
            return ReadBodyOutcome::BadRequest("Invalid hex chunk size");
        }
        let Ok(chunk_size) = usize::from_str_radix(hex_part, 16) else {
            return ReadBodyOutcome::BadRequest("Invalid hex chunk size");
        };
        if chunk_size == 0 {
            if let Err(err) = consume_trailers(stream, &mut buf, deadline).await {
                return err;
            }
            return ReadBodyOutcome::Body(decoded);
        }
        let Some(next_total) = decoded.len().checked_add(chunk_size) else {
            return ReadBodyOutcome::PayloadTooLarge;
        };
        if next_total > max_bytes {
            return ReadBodyOutcome::PayloadTooLarge;
        }
        let needed = chunk_size + 2;
        while buf.len() < needed {
            let n = match read_with_deadline(stream, &mut tmp, deadline).await {
                Ok(n) if n > 0 => n,
                _ => return ReadBodyOutcome::BadRequest("Unexpected EOF in chunk payload"),
            };
            buf.extend_from_slice(&tmp[..n]);
        }
        if &buf[chunk_size..needed] != b"\r\n" {
            return ReadBodyOutcome::BadRequest("Missing CRLF after chunk payload");
        }
        decoded.extend_from_slice(&buf[..chunk_size]);
        buf.drain(..needed);
    }
}

async fn consume_trailers(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
    deadline: Instant,
) -> Result<(), ReadBodyOutcome> {
    let mut consumed = 0usize;
    let mut tmp = [0u8; 1024];
    loop {
        let line_end = loop {
            if let Some(pos) = buf.windows(2).position(|w| w == b"\r\n") {
                break pos;
            }
            if consumed.saturating_add(buf.len()) > MAX_TRAILER_BYTES {
                return Err(ReadBodyOutcome::BadRequest("Chunk trailers too large"));
            }
            let n = match read_with_deadline(stream, &mut tmp, deadline).await {
                Ok(n) if n > 0 => n,
                _ => return Err(ReadBodyOutcome::BadRequest("Unexpected EOF in chunk trailers")),
            };
            buf.extend_from_slice(&tmp[..n]);
        };
        let line_bytes = line_end + 2;
        consumed = consumed.saturating_add(line_bytes);
        if consumed > MAX_TRAILER_BYTES {
            return Err(ReadBodyOutcome::BadRequest("Chunk trailers too large"));
        }
        buf.drain(..line_bytes);
        if line_end == 0 {
            return Ok(());
        }
    }
}

pub async fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    extra_headers: &[(&str, &str)],
    content_type: Option<&str>,
    body: &[u8],
) {
    let reason = status_reason(status);
    let mut head = format!("HTTP/1.1 {status} {reason}\r\n");
    if let Some(ct) = content_type {
        head.push_str(&format!("Content-Type: {}\r\n", sanitize_header_value(ct)));
    }
    for (k, v) in extra_headers {
        let clean_k = sanitize_header_name(k);
        if clean_k.is_empty() {
            continue;
        }
        head.push_str(&format!("{clean_k}: {}\r\n", sanitize_header_value(v)));
    }
    head.push_str("Cache-Control: no-store\r\n");
    head.push_str("X-Content-Type-Options: nosniff\r\n");
    head.push_str(&format!("Content-Length: {}\r\nConnection: close\r\n\r\n", body.len()));
    let _ = tokio::time::timeout(WRITE_TIMEOUT, async {
        stream.write_all(head.as_bytes()).await?;
        if !body.is_empty() {
            stream.write_all(body).await?;
        }
        stream.flush().await?;
        stream.shutdown().await
    })
    .await;
}

fn status_reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "OK",
    }
}
