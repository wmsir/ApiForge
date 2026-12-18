use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;

pub const MAX_REQ_BYTES: usize = 4 * 1024 * 1024;
const MAX_HEAD_BYTES: usize = 64 * 1024;
const MAX_CHUNK_LINE_BYTES: usize = 4 * 1024;
const MAX_TRAILER_BYTES: usize = 16 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(10);

pub struct ParsedHttpRequest {
    pub method: String,
    pub target: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub enum ReadHttpOutcome {
    Eof,
    Request(ParsedHttpRequest),
    PayloadTooLarge,
    BadRequest(&'static str),
}

pub async fn read_http_request(stream: &mut TcpStream) -> ReadHttpOutcome {
    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = match tokio::time::timeout(READ_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(n)) => n,
            _ => return ReadHttpOutcome::Eof,
        };
        if n == 0 {
            return ReadHttpOutcome::Eof;
        }
        raw.extend_from_slice(&chunk[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if raw.len() > MAX_HEAD_BYTES {
            return ReadHttpOutcome::BadRequest("HTTP request header section too large.");
        }
    };

    let head_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let mut lines = head_str.split("\r\n");
    let Some(req_line) = lines.next() else {
        return ReadHttpOutcome::BadRequest("Missing HTTP request line.");
    };
    let mut parts = req_line.split_whitespace();
    let (Some(method), Some(target)) = (parts.next(), parts.next()) else {
        return ReadHttpOutcome::BadRequest("Malformed HTTP request line.");
    };
    let method = method.to_string();
    let target = target.to_string();

    let mut headers = Vec::new();
    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_string();
            let val = v.trim().to_string();
            if key.eq_ignore_ascii_case("transfer-encoding")
                && val.to_ascii_lowercase().contains("chunked")
            {
                is_chunked = true;
            } else if key.eq_ignore_ascii_case("content-length") {
                let Ok(parsed) = val.parse::<usize>() else {
                    return ReadHttpOutcome::BadRequest("Invalid Content-Length header.");
                };
                if let Some(prev) = content_length {
                    if prev != parsed {
                        return ReadHttpOutcome::BadRequest("Conflicting Content-Length headers.");
                    }
                }
                content_length = Some(parsed);
            }
            headers.push((key, val));
        }
    }

    let leftover = raw[header_end + 4..].to_vec();
    if method.eq_ignore_ascii_case("CONNECT") {
        return ReadHttpOutcome::Request(ParsedHttpRequest {
            method,
            target,
            headers,
            body: leftover,
        });
    }

    if is_chunked {
        return match read_chunked_body(stream, leftover).await {
            Ok(body) => ReadHttpOutcome::Request(ParsedHttpRequest {
                method,
                target,
                headers,
                body,
            }),
            Err(outcome) => outcome,
        };
    }

    let expected_len = content_length.unwrap_or(0);
    if expected_len > MAX_REQ_BYTES {
        return ReadHttpOutcome::PayloadTooLarge;
    }

    let mut body = leftover;
    while body.len() < expected_len {
        let n = match tokio::time::timeout(READ_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(n)) => n,
            _ => return ReadHttpOutcome::BadRequest("Timed out reading request body."),
        };
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(expected_len);

    ReadHttpOutcome::Request(ParsedHttpRequest {
        method,
        target,
        headers,
        body,
    })
}

async fn read_chunked_body(
    stream: &mut TcpStream,
    mut buf: Vec<u8>,
) -> Result<Vec<u8>, ReadHttpOutcome> {
    let mut decoded = Vec::new();
    let mut tmp = [0u8; 4096];

    loop {
        let line_end = loop {
            if let Some(pos) = buf.windows(2).position(|w| w == b"\r\n") {
                break pos;
            }
            if buf.len() > MAX_CHUNK_LINE_BYTES {
                return Err(ReadHttpOutcome::BadRequest("Chunk size line too long."));
            }
            let n = tokio::time::timeout(READ_TIMEOUT, stream.read(&mut tmp))
                .await
                .map_err(|_| ReadHttpOutcome::BadRequest("Timed out reading chunk size."))?
                .map_err(|_| ReadHttpOutcome::BadRequest("Error reading chunk size."))?;
            if n == 0 {
                return Err(ReadHttpOutcome::BadRequest("Unexpected EOF in chunked body."));
            }
            buf.extend_from_slice(&tmp[..n]);
        };

        let size_line = String::from_utf8_lossy(&buf[..line_end]).to_string();
        buf.drain(..line_end + 2);
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(hex_part, 16)
            .map_err(|_| ReadHttpOutcome::BadRequest("Invalid hex chunk size."))?;

        if chunk_size == 0 {
            consume_chunk_trailers(stream, &mut buf).await?;
            return Ok(decoded);
        }

        let Some(next_total) = decoded.len().checked_add(chunk_size) else {
            return Err(ReadHttpOutcome::PayloadTooLarge);
        };
        if next_total > MAX_REQ_BYTES {
            return Err(ReadHttpOutcome::PayloadTooLarge);
        }

        let needed = chunk_size + 2;
        while buf.len() < needed {
            let n = tokio::time::timeout(READ_TIMEOUT, stream.read(&mut tmp))
                .await
                .map_err(|_| ReadHttpOutcome::BadRequest("Timed out reading chunk payload."))?
                .map_err(|_| ReadHttpOutcome::BadRequest("Error reading chunk payload."))?;
            if n == 0 {
                return Err(ReadHttpOutcome::BadRequest("Unexpected EOF in chunk payload."));
            }
            buf.extend_from_slice(&tmp[..n]);
        }

        if &buf[chunk_size..needed] != b"\r\n" {
            return Err(ReadHttpOutcome::BadRequest("Missing CRLF after chunk payload."));
        }
        decoded.extend_from_slice(&buf[..chunk_size]);
        buf.drain(..needed);
    }
}

async fn consume_chunk_trailers(
    stream: &mut TcpStream,
    buf: &mut Vec<u8>,
) -> Result<(), ReadHttpOutcome> {
    let mut consumed = 0usize;
    let mut tmp = [0u8; 1024];
    loop {
        let line_end = loop {
            if let Some(pos) = buf.windows(2).position(|w| w == b"\r\n") {
                break pos;
            }
            if consumed + buf.len() > MAX_TRAILER_BYTES {
                return Err(ReadHttpOutcome::BadRequest("Chunked trailer headers too large."));
            }
            let n = tokio::time::timeout(READ_TIMEOUT, stream.read(&mut tmp))
                .await
                .map_err(|_| ReadHttpOutcome::BadRequest("Timed out reading chunk trailers."))?
                .map_err(|_| ReadHttpOutcome::BadRequest("Error reading chunk trailers."))?;
            if n == 0 {
                return Ok(());
            }
            buf.extend_from_slice(&tmp[..n]);
        };
        buf.drain(..line_end + 2);
        consumed += line_end + 2;
        if line_end == 0 {
            return Ok(());
        }
    }
}

/// Validates a `CONNECT` authority target (`host:port` or `[ipv6]:port`) and returns `(host, port)`.
pub fn validate_connect_target(target: &str) -> Option<(String, u16)> {
    let trimmed = target.trim();
    if trimmed.is_empty()
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '/' | '?' | '@' | '\\'))
    {
        return None;
    }
    let (host, port_str) = if let Some(rest) = trimmed.strip_prefix('[') {
        let (ipv6, after) = rest.split_once("]:")?;
        if ipv6.is_empty() {
            return None;
        }
        (ipv6, after)
    } else {
        let (h, p) = trimmed.rsplit_once(':')?;
        if h.is_empty() || h.contains(':') {
            return None;
        }
        (h, p)
    };
    let port = port_str.parse::<u16>().ok()?;
    if port == 0 {
        return None;
    }
    Some((host.to_string(), port))
}

pub fn extract_request_host(full_url: &str, headers: &[(String, String)]) -> String {
    if let Ok(parsed) = url::Url::parse(full_url) {
        if let Some(host) = parsed.host_str() {
            return host.to_string();
        }
    }
    let raw_host = headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("host"))
        .map(|(_, v)| v.trim())
        .unwrap_or("");
    if let Some(rest) = raw_host.strip_prefix('[') {
        if let Some((ipv6, _)) = rest.split_once(']') {
            return ipv6.to_string();
        }
    }
    raw_host.split(':').next().unwrap_or(raw_host).to_string()
}

/// Matches exact hosts (`fwpt.cn`) and subdomain wildcards (`*.local`, `*.domain.com`).
pub fn is_host_excluded(host: &str, patterns: &[String]) -> bool {
    let normalized = host
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }
    for pattern in patterns {
        let pat = pattern.trim().trim_end_matches('.').to_ascii_lowercase();
        if pat.is_empty() {
            continue;
        }
        if let Some(suffix) = pat.strip_prefix("*.") {
            if !suffix.is_empty()
                && normalized.len() > suffix.len()
                && normalized.ends_with(suffix)
                && normalized.as_bytes()[normalized.len() - suffix.len() - 1] == b'.'
            {
                return true;
            }
        } else if normalized == pat {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_connect_authority_targets() {
        assert_eq!(validate_connect_target("example.com:443"), Some(("example.com".into(), 443)));
        assert_eq!(validate_connect_target("127.0.0.1:8443"), Some(("127.0.0.1".into(), 8443)));
        assert_eq!(validate_connect_target("[::1]:443"), Some(("::1".into(), 443)));
        assert_eq!(validate_connect_target("example.com"), None);
        assert_eq!(validate_connect_target("example.com:0"), None);
        assert_eq!(validate_connect_target("https://example.com:443"), None);
        assert_eq!(validate_connect_target("evil.com:443/path"), None);
    }

    #[test]
    fn matches_exact_and_wildcard_excluded_hosts() {
        let rules = vec!["fwpt.cn".to_string(), "*.local".to_string(), "*.corp.example.com".to_string()];
        assert!(is_host_excluded("fwpt.cn", &rules));
        assert!(is_host_excluded("FWPT.CN.", &rules));
        assert!(!is_host_excluded("api.fwpt.cn", &rules));
        assert!(is_host_excluded("printer.local", &rules));
        assert!(is_host_excluded("a.b.corp.example.com", &rules));
        assert!(!is_host_excluded("mylocal", &rules));
        assert!(!is_host_excluded("127.0.0.1", &rules));
    }
}
