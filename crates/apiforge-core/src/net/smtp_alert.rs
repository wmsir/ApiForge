use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_tls::{upgrade_to_tls, DbStream};

const MAX_SMTP_LINE_BYTES: usize = 8 * 1024;
const MAX_SMTP_REPLY_LINES: usize = 64;
const MAX_RECIPIENTS: usize = 100;

fn default_smtp_port() -> u16 { 587 }
fn default_tls_mode() -> String { "starttls".to_string() }
fn default_true() -> bool { true }
fn default_timeout_ms() -> u64 { 15_000 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtpEmailRequest {
    pub host: String,
    #[serde(default = "default_smtp_port")] pub port: u16,
    #[serde(default = "default_tls_mode")] pub tls_mode: String,
    #[serde(default = "default_true")] pub verify_tls: bool,
    #[serde(default)] pub username: String,
    #[serde(default)] pub password: String,
    pub from: String,
    pub to: String,
    pub subject: String,
    pub body: String,
    #[serde(default = "default_timeout_ms")] pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtpEmailResponse {
    pub ok: bool,
    pub duration_ms: u64,
    pub summary: String,
    #[serde(default)] pub error: Option<String>,
}

fn validate_addr(raw: &str, label: &str) -> Result<(String, String), ApiForgeError> {
    if raw.chars().any(char::is_control) {
        return Err(ApiForgeError::InvalidInput(format!("invalid control characters in {label}")));
    }
    let hdr = raw.trim();
    if hdr.is_empty() {
        return Err(ApiForgeError::InvalidInput(format!("{label} address is required")));
    }
    let env = if let Some(lt) = hdr.find('<') {
        let Some(gt) = hdr.find('>') else {
            return Err(ApiForgeError::InvalidInput(format!("malformed {label} address")));
        };
        if !hdr.ends_with('>') || lt >= gt || hdr[lt + 1..gt].contains(['<', '>']) {
            return Err(ApiForgeError::InvalidInput(format!("malformed {label} address")));
        }
        hdr[lt + 1..gt].trim()
    } else if hdr.contains('>') {
        return Err(ApiForgeError::InvalidInput(format!("malformed {label} address")));
    } else {
        hdr
    };
    let mut parts = env.split('@');
    let (local, domain) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    if local.is_empty() || domain.is_empty() || parts.next().is_some()
        || env.chars().any(|c| c.is_whitespace() || matches!(c, '<' | '>' | ',' | ';'))
    {
        return Err(ApiForgeError::InvalidInput(format!("invalid {label} address: {hdr}")));
    }
    Ok((hdr.to_string(), env.to_string()))
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = chunk.get(1).copied().map(u32::from).unwrap_or(0);
        let b2 = chunk.get(2).copied().map(u32::from).unwrap_or(0);
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3F) as usize] as char } else { '=' });
    }
    out
}

fn dot_stuff_body(body: &str) -> String {
    let normalized = body.replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::with_capacity(normalized.len() + 16);
    for (idx, line) in normalized.split('\n').enumerate() {
        if idx > 0 { out.push_str("\r\n"); }
        if line.starts_with('.') { out.push('.'); }
        out.push_str(line);
    }
    out
}

struct SmtpConn { reader: BufReader<DbStream>, timeout: Duration }

impl SmtpConn {
    fn new(stream: DbStream, timeout: Duration) -> Self { Self { reader: BufReader::new(stream), timeout } }

    async fn write_bytes(&mut self, data: &[u8]) -> Result<(), ApiForgeError> {
        tokio::time::timeout(self.timeout, self.reader.get_mut().write_all(data))
            .await.map_err(|_| ApiForgeError::Stream("SMTP write timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("SMTP write failed: {e}")))?;
        tokio::time::timeout(self.timeout, self.reader.get_mut().flush())
            .await.map_err(|_| ApiForgeError::Stream("SMTP flush timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("SMTP flush failed: {e}")))
    }

    async fn read_line_bounded(&mut self) -> Result<String, ApiForgeError> {
        let mut raw = Vec::new();
        loop {
            let avail = tokio::time::timeout(self.timeout, self.reader.fill_buf())
                .await.map_err(|_| ApiForgeError::Stream("SMTP read timed out".into()))?
                .map_err(|e| ApiForgeError::Stream(format!("SMTP read failed: {e}")))?;
            if avail.is_empty() {
                if raw.is_empty() { return Err(ApiForgeError::Stream("SMTP connection closed unexpectedly".into())); }
                break;
            }
            let (take, done) = match avail.iter().position(|&b| b == b'\n') {
                Some(pos) => (pos + 1, true),
                None => (avail.len(), false),
            };
            if raw.len() + take > MAX_SMTP_LINE_BYTES {
                return Err(ApiForgeError::Stream("SMTP response line too long".into()));
            }
            raw.extend_from_slice(&avail[..take]);
            self.reader.consume(take);
            if done { break; }
        }
        Ok(String::from_utf8_lossy(&raw).trim_end_matches(['\r', '\n']).to_string())
    }

    async fn read_reply(&mut self) -> Result<(u16, String), ApiForgeError> {
        let mut lines = Vec::new();
        for _ in 0..MAX_SMTP_REPLY_LINES {
            let line = self.read_line_bounded().await?;
            let bytes = line.as_bytes();
            if bytes.len() < 3 || !bytes[..3].iter().all(u8::is_ascii_digit) {
                return Err(ApiForgeError::Stream(format!("malformed SMTP reply: {line}")));
            }
            let code = line[..3].parse::<u16>().map_err(|_| ApiForgeError::Stream(format!("invalid SMTP reply code: {line}")))?;
            let sep = bytes.get(3).copied();
            lines.push(line);
            match sep {
                None | Some(b' ') => return Ok((code, lines.join("\n"))),
                Some(b'-') => {}
                Some(_) => return Err(ApiForgeError::Stream("malformed SMTP reply separator".into())),
            }
        }
        Err(ApiForgeError::Stream("SMTP multiline reply exceeded limit".into()))
    }

    async fn cmd(&mut self, line: &str) -> Result<(u16, String), ApiForgeError> {
        self.write_bytes(format!("{line}\r\n").as_bytes()).await?;
        self.read_reply().await
    }

    async fn fail(&mut self, started: Instant, step: &str, code: u16, detail: String) -> SmtpEmailResponse {
        let _ = tokio::time::timeout(Duration::from_millis(500), self.reader.get_mut().write_all(b"QUIT\r\n")).await;
        SmtpEmailResponse { ok: false, duration_ms: started.elapsed().as_millis() as u64, summary: format!("SMTP {step} rejected ({code})"), error: Some(detail) }
    }
}

async fn authenticate(
    conn: &mut SmtpConn, user: &str, pass: &str, started: Instant,
) -> Result<Option<SmtpEmailResponse>, ApiForgeError> {
    let mut plain = Vec::with_capacity(user.len() + pass.len() + 2);
    plain.push(0); plain.extend_from_slice(user.as_bytes()); plain.push(0); plain.extend_from_slice(pass.as_bytes());
    let (mut code, mut msg) = conn.cmd(&format!("AUTH PLAIN {}", base64_encode(&plain))).await?;
    if matches!(code, 500 | 502 | 504) {
        let (c1, m1) = conn.cmd("AUTH LOGIN").await?;
        if c1 != 334 { return Ok(Some(conn.fail(started, "AUTH LOGIN", c1, m1).await)); }
        let (c2, m2) = conn.cmd(&base64_encode(user.as_bytes())).await?;
        if c2 != 334 { return Ok(Some(conn.fail(started, "AUTH LOGIN user", c2, m2).await)); }
        (code, msg) = conn.cmd(&base64_encode(pass.as_bytes())).await?;
    }
    if code != 235 { return Ok(Some(conn.fail(started, "AUTH", code, msg).await)); }
    Ok(None)
}

/// Sends a plain-text alert email via SMTP with optional STARTTLS / implicit TLS and AUTH PLAIN/LOGIN.
pub async fn send_smtp_email(req: SmtpEmailRequest) -> Result<SmtpEmailResponse, ApiForgeError> {
    let host = req.host.trim();
    if host.is_empty() || host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(ApiForgeError::InvalidInput("valid SMTP host is required".into()));
    }
    if req.port == 0 { return Err(ApiForgeError::InvalidInput("SMTP port must be between 1 and 65535".into())); }
    let tls_mode = match req.tls_mode.trim().to_ascii_lowercase().as_str() {
        "" | "starttls" => "starttls",
        "implicit" => "implicit",
        "none" | "plain" => "none",
        other => return Err(ApiForgeError::InvalidInput(format!("unsupported SMTP tlsMode: {other}"))),
    };
    if req.subject.chars().any(char::is_control) || req.to.chars().any(char::is_control) {
        return Err(ApiForgeError::InvalidInput("CR/LF or control characters are not allowed in email headers".into()));
    }
    let (from_hdr, from_env) = validate_addr(&req.from, "from")?;
    let (mut to_hdrs, mut to_envs) = (Vec::new(), Vec::new());
    for part in req.to.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
        let (hdr, env) = validate_addr(part, "to")?;
        to_hdrs.push(hdr); to_envs.push(env);
    }
    if to_envs.is_empty() || to_envs.len() > MAX_RECIPIENTS {
        return Err(ApiForgeError::InvalidInput("at least one valid recipient (up to 100) is required".into()));
    }
    let user = req.username.trim();
    if !user.is_empty() && (user.contains(['\0', '\r', '\n']) || req.password.contains(['\0', '\r', '\n'])) {
        return Err(ApiForgeError::InvalidInput("invalid control characters in SMTP credentials".into()));
    }

    let (timeout, started) = (Duration::from_millis(req.timeout_ms.clamp(1_000, 120_000)), Instant::now());
    let tcp = tokio::time::timeout(timeout, TcpStream::connect((host, req.port)))
        .await.map_err(|_| ApiForgeError::Stream("SMTP TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("SMTP TCP connect failed: {e}")))?;
    let stream = if tls_mode == "implicit" { upgrade_to_tls(tcp, host, req.verify_tls, timeout).await? } else { DbStream::Plain(tcp) };
    let mut conn = SmtpConn::new(stream, timeout);

    let (code, msg) = conn.read_reply().await?;
    if code != 220 { return Ok(conn.fail(started, "greeting", code, msg).await); }
    let (code, msg) = conn.cmd("EHLO apiforge.local").await?;
    if code != 250 { return Ok(conn.fail(started, "EHLO", code, msg).await); }
    if tls_mode == "starttls" {
        let (code, msg) = conn.cmd("STARTTLS").await?;
        if code != 220 { return Ok(conn.fail(started, "STARTTLS", code, msg).await); }
        let tcp = match conn.reader.into_inner() {
            DbStream::Plain(s) => s,
            DbStream::Tls(_) => return Err(ApiForgeError::Stream("SMTP connection already using TLS".into())),
        };
        conn = SmtpConn::new(upgrade_to_tls(tcp, host, req.verify_tls, timeout).await?, timeout);
        let (code, msg) = conn.cmd("EHLO apiforge.local").await?;
        if code != 250 { return Ok(conn.fail(started, "post-STARTTLS EHLO", code, msg).await); }
    }
    let auth_err = if user.is_empty() { None } else { authenticate(&mut conn, user, &req.password, started).await? };
    if let Some(err_resp) = auth_err { return Ok(err_resp); }

    let (code, msg) = conn.cmd(&format!("MAIL FROM:<{from_env}>")).await?;
    if code != 250 { return Ok(conn.fail(started, "MAIL FROM", code, msg).await); }
    for rcpt in &to_envs {
        let (code, msg) = conn.cmd(&format!("RCPT TO:<{rcpt}>")).await?;
        if code != 250 && code != 251 { return Ok(conn.fail(started, "RCPT TO", code, msg).await); }
    }
    let (code, msg) = conn.cmd("DATA").await?;
    if code != 354 { return Ok(conn.fail(started, "DATA", code, msg).await); }
    let subj = if req.subject.is_ascii() { req.subject } else { format!("=?UTF-8?B?{}?=", base64_encode(req.subject.as_bytes())) };
    let payload = format!(
        "From: {from_hdr}\r\nTo: {}\r\nSubject: {subj}\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{}\r\n.\r\n",
        to_hdrs.join(", "), dot_stuff_body(&req.body)
    );
    conn.write_bytes(payload.as_bytes()).await?;
    let (code, msg) = conn.read_reply().await?;
    if code != 250 { return Ok(conn.fail(started, "DATA submit", code, msg).await); }
    let _ = conn.cmd("QUIT").await;
    Ok(SmtpEmailResponse {
        ok: true, duration_ms: started.elapsed().as_millis() as u64,
        summary: format!("Sent email to {} recipient(s) via {host}:{}", to_envs.len(), req.port), error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn sends_smtp_email_with_auth_plain_and_dot_stuffing() {
        let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = srv.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            let (sock, _) = srv.accept().await.expect("accept");
            let (mut r, mut line) = (BufReader::new(sock), String::new());
            r.get_mut().write_all(b"220-mock.local ESMTP\r\n220 Ready\r\n").await.expect("greet");
            r.read_line(&mut line).await.expect("ehlo"); assert_eq!(line, "EHLO apiforge.local\r\n");
            r.get_mut().write_all(b"250-mock.local\r\n250 AUTH PLAIN LOGIN\r\n").await.expect("250");
            line.clear(); r.read_line(&mut line).await.expect("auth"); assert_eq!(line, "AUTH PLAIN AHVzZXIAcGFzcw==\r\n");
            r.get_mut().write_all(b"235 Auth ok\r\n").await.expect("235");
            for exp in ["MAIL FROM:<ops@example.com>\r\n", "RCPT TO:<a@example.com>\r\n", "RCPT TO:<b@example.com>\r\n"] {
                line.clear(); r.read_line(&mut line).await.expect("cmd"); assert_eq!(line, exp);
                r.get_mut().write_all(b"250 OK\r\n").await.expect("250");
            }
            line.clear(); r.read_line(&mut line).await.expect("data"); assert_eq!(line, "DATA\r\n");
            r.get_mut().write_all(b"354 Go ahead\r\n").await.expect("354");
            let mut body = String::new();
            loop { line.clear(); r.read_line(&mut line).await.expect("body"); if line == ".\r\n" { break; } body.push_str(&line); }
            assert!(body.contains("Subject: Monitor Alert\r\n") && body.contains("line1\r\n..dot\r\nline3\r\n"));
            r.get_mut().write_all(b"250 Queued\r\n").await.expect("queued");
            line.clear(); r.read_line(&mut line).await.expect("quit"); assert_eq!(line, "QUIT\r\n");
            r.get_mut().write_all(b"221 Bye\r\n").await.expect("bye");
        });
        let res = send_smtp_email(SmtpEmailRequest {
            host: "127.0.0.1".into(), port, tls_mode: "none".into(), verify_tls: false,
            username: "user".into(), password: "pass".into(), from: "ops@example.com".into(),
            to: "a@example.com; b@example.com".into(), subject: "Monitor Alert".into(),
            body: "line1\n.dot\nline3".into(), timeout_ms: 5_000,
        }).await.expect("send");
        server.await.expect("server");
        assert!(res.ok && res.error.is_none());
        let bad = send_smtp_email(SmtpEmailRequest {
            host: "127.0.0.1".into(), port, tls_mode: "none".into(), verify_tls: false,
            username: String::new(), password: String::new(), from: "ops@example.com".into(),
            to: "a@example.com\r\nBcc: evil@example.com".into(), subject: "ok".into(), body: "hi".into(), timeout_ms: 2_000,
        }).await;
        assert!(bad.is_err());
    }
}
