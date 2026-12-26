use std::collections::BTreeMap;
use std::future::Future;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_tls::{upgrade_to_tls, DbStream};

const MAX_FRAME_BYTES: usize = 2 * 1024 * 1024;
const AMQP_HEADER: &[u8; 8] = b"AMQP\x00\x00\x09\x01";

fn def_amqp_port() -> u16 { 5672 }
fn def_stomp_port() -> u16 { 61613 }
fn def_vhost() -> String { "/".into() }
fn def_timeout_ms() -> u64 { 8_000 }
fn def_stomp_timeout_ms() -> u64 { 3_000 }
fn def_max_frames() -> usize { 50 }
fn def_true() -> bool { true }
fn def_ct() -> String { "text/plain".into() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmqpActionRequest {
    pub host: String, #[serde(default = "def_amqp_port")] pub port: u16,
    #[serde(default = "def_vhost")] pub vhost: String, #[serde(default)] pub username: String,
    #[serde(default)] pub password: String, #[serde(default)] pub use_tls: bool,
    #[serde(default = "def_true")] pub verify_tls: bool, #[serde(default)] pub queue: String,
    #[serde(default)] pub exchange: String, #[serde(default)] pub routing_key: String,
    pub action: String, #[serde(default)] pub payload: String, #[serde(default = "def_timeout_ms")] pub timeout_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmqpActionResponse {
    pub ok: bool, pub action: String, pub queue: String, pub duration_ms: u64,
    pub server_banner: String, pub message_count: Option<u32>, pub payload: Option<String>,
    pub summary: String, #[serde(default)] pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StompFrameItem { pub command: String, pub headers: BTreeMap<String, String>, pub body: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StompActionRequest {
    pub host: String, #[serde(default = "def_stomp_port")] pub port: u16,
    #[serde(default)] pub login: String, #[serde(default)] pub passcode: String,
    #[serde(default)] pub use_tls: bool, #[serde(default = "def_true")] pub verify_tls: bool,
    pub destination: String, pub action: String, #[serde(default)] pub payload: String,
    #[serde(default = "def_ct")] pub content_type: String, #[serde(default = "def_stomp_timeout_ms")] pub timeout_ms: u64,
    #[serde(default = "def_max_frames")] pub max_frames: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StompActionResponse {
    pub ok: bool, pub action: String, pub destination: String, pub duration_ms: u64,
    pub server_version: String, pub frames: Vec<StompFrameItem>, pub summary: String, #[serde(default)] pub error: Option<String>,
}

async fn io_to<T, E: std::fmt::Display>(t: Duration, f: impl Future<Output = Result<T, E>>, ctx: &str) -> Result<T, ApiForgeError> {
    tokio::time::timeout(t, f).await.map_err(|_| ApiForgeError::Stream(format!("{ctx} timed out")))?.map_err(|e| ApiForgeError::Stream(format!("{ctx} failed: {e}")))
}

fn push_shortstr(out: &mut Vec<u8>, s: &str) { let b = &s.as_bytes()[..s.len().min(255)]; out.push(b.len() as u8); out.extend_from_slice(b); }
fn push_longstr(out: &mut Vec<u8>, s: &[u8]) { out.extend_from_slice(&(s.len() as u32).to_be_bytes()); out.extend_from_slice(s); }
fn read_shortstr(b: &[u8], p: &mut usize) -> Option<String> {
    let n = usize::from(*b.get(*p)?); *p += 1; let s = b.get(*p..*p + n)?; *p += n; Some(String::from_utf8_lossy(s).into_owned())
}

async fn write_amqp_frame(s: &mut DbStream, ftype: u8, ch: u16, payload: &[u8], t: Duration) -> Result<(), ApiForgeError> {
    let mut frame = Vec::with_capacity(8 + payload.len());
    frame.push(ftype); frame.extend_from_slice(&ch.to_be_bytes()); frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    frame.extend_from_slice(payload); frame.push(0xCE);
    io_to(t, s.write_all(&frame), "AMQP write").await
}

async fn write_amqp_method(s: &mut DbStream, ch: u16, class: u16, method: u16, args: &[u8], t: Duration) -> Result<(), ApiForgeError> {
    let mut p = Vec::with_capacity(4 + args.len());
    p.extend_from_slice(&class.to_be_bytes()); p.extend_from_slice(&method.to_be_bytes()); p.extend_from_slice(args);
    write_amqp_frame(s, 1, ch, &p, t).await
}

async fn read_amqp_frame(s: &mut DbStream, t: Duration) -> Result<(u8, u16, Vec<u8>), ApiForgeError> {
    loop {
        let mut hdr = [0u8; 7]; io_to(t, s.read_exact(&mut hdr), "AMQP header").await?;
        let (ft, ch, sz) = (hdr[0], u16::from_be_bytes([hdr[1], hdr[2]]), u32::from_be_bytes([hdr[3], hdr[4], hdr[5], hdr[6]]) as usize);
        if sz > MAX_FRAME_BYTES { return Err(ApiForgeError::Stream(format!("AMQP frame too large: {sz}"))); }
        let mut body = vec![0u8; sz + 1]; io_to(t, s.read_exact(&mut body), "AMQP body").await?;
        if body.pop() != Some(0xCE) { return Err(ApiForgeError::Stream("invalid AMQP frame-end marker".into())); }
        if ft != 8 { return Ok((ft, ch, body)); }
    }
}

fn amqp_method_id(body: &[u8]) -> Result<(u16, u16), ApiForgeError> {
    if body.len() < 4 { return Err(ApiForgeError::Stream("truncated AMQP method frame".into())); }
    Ok((u16::from_be_bytes([body[0], body[1]]), u16::from_be_bytes([body[2], body[3]])))
}

fn parse_amqp_close_err(body: &[u8]) -> String {
    let code = body.get(4..6).map_or(0, |s| u16::from_be_bytes([s[0], s[1]]));
    let mut p = 6usize;
    format!("AMQP error {code}: {}", read_shortstr(body, &mut p).unwrap_or_else(|| "broker closed connection".into()))
}

fn amqp_err(action: &str, queue: &str, started: Instant, banner: String, err: String) -> AmqpActionResponse {
    AmqpActionResponse { ok: false, action: action.into(), queue: queue.into(), duration_ms: started.elapsed().as_millis() as u64, server_banner: banner, message_count: None, payload: None, summary: err.clone(), error: Some(err) }
}

/// Executes an AMQP 0-9-1 action (`declare`, `publish`, or `get`) over TCP or TLS.
pub async fn execute_amqp_action(req: AmqpActionRequest) -> Result<AmqpActionResponse, ApiForgeError> {
    let (host, queue, action) = (req.host.trim(), req.queue.trim(), req.action.trim().to_ascii_lowercase());
    if host.is_empty() { return Err(ApiForgeError::InvalidInput("AMQP host is required".into())); }
    if !matches!(action.as_str(), "declare" | "publish" | "get") { return Err(ApiForgeError::InvalidInput(format!("unsupported AMQP action: {action}"))); }
    if queue.is_empty() && !(action == "publish" && !req.routing_key.trim().is_empty()) { return Err(ApiForgeError::InvalidInput("AMQP queue is required".into())); }
    let port = if req.port == 0 { if req.use_tls { 5671 } else { 5672 } } else { req.port };
    let (timeout, started) = (Duration::from_millis(req.timeout_ms.clamp(500, 60_000)), Instant::now());
    let tcp = io_to(timeout, TcpStream::connect((host, port)), "AMQP connect").await?;
    let mut s = if req.use_tls { upgrade_to_tls(tcp, host, req.verify_tls, timeout).await? } else { DbStream::Plain(tcp) };

    io_to(timeout, s.write_all(AMQP_HEADER), "AMQP protocol header").await?;
    let (_, _, st) = read_amqp_frame(&mut s, timeout).await?;
    if amqp_method_id(&st)? != (10, 10) { return Err(ApiForgeError::Stream("expected AMQP Connection.Start".into())); }
    let banner = format!("AMQP {}.{} ({host}:{port}){}", st.get(4).copied().unwrap_or(0), st.get(5).copied().unwrap_or(9), if req.use_tls { " [TLS]" } else { "" });

    let (user, pass) = if req.username.is_empty() && req.password.is_empty() { ("guest", "guest") } else { (req.username.as_str(), req.password.as_str()) };
    let mut sok = vec![0u8; 4]; push_shortstr(&mut sok, "PLAIN");
    let mut auth = Vec::with_capacity(2 + user.len() + pass.len());
    auth.push(0); auth.extend_from_slice(user.as_bytes()); auth.push(0); auth.extend_from_slice(pass.as_bytes());
    push_longstr(&mut sok, &auth); push_shortstr(&mut sok, "en_US");
    write_amqp_method(&mut s, 0, 10, 11, &sok, timeout).await?;

    let (_, _, tune) = read_amqp_frame(&mut s, timeout).await?;
    let tid = amqp_method_id(&tune)?;
    if tid == (10, 50) { return Ok(amqp_err(&action, queue, started, banner, parse_amqp_close_err(&tune))); }
    if tid != (10, 30) { return Err(ApiForgeError::Stream("expected AMQP Connection.Tune".into())); }
    let ch_max = tune.get(4..6).map_or(2047, |b| u16::from_be_bytes([b[0], b[1]]));
    let fr_max = tune.get(6..10).map_or(131_072, |b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    let mut tok = Vec::with_capacity(8);
    tok.extend_from_slice(&ch_max.to_be_bytes()); tok.extend_from_slice(&fr_max.to_be_bytes()); tok.extend_from_slice(&0u16.to_be_bytes());
    write_amqp_method(&mut s, 0, 10, 31, &tok, timeout).await?;

    let mut open = Vec::new(); push_shortstr(&mut open, if req.vhost.trim().is_empty() { "/" } else { req.vhost.trim() }); open.extend_from_slice(&[0, 0]);
    write_amqp_method(&mut s, 0, 10, 40, &open, timeout).await?;
    let (_, _, open_ok) = read_amqp_frame(&mut s, timeout).await?;
    if amqp_method_id(&open_ok)? == (10, 50) { return Ok(amqp_err(&action, queue, started, banner, parse_amqp_close_err(&open_ok))); }

    write_amqp_method(&mut s, 1, 20, 10, &[0], timeout).await?;
    let (_, _, ch_ok) = read_amqp_frame(&mut s, timeout).await?;
    if amqp_method_id(&ch_ok)? != (20, 11) { return Ok(amqp_err(&action, queue, started, banner, parse_amqp_close_err(&ch_ok))); }

    let resp = match action.as_str() {
        "declare" => {
            let mut a = vec![0u8, 0]; push_shortstr(&mut a, queue); a.extend_from_slice(&[0; 5]);
            write_amqp_method(&mut s, 1, 50, 10, &a, timeout).await?;
            let (_, _, r) = read_amqp_frame(&mut s, timeout).await?;
            if amqp_method_id(&r)? != (50, 11) { amqp_err(&action, queue, started, banner, parse_amqp_close_err(&r)) } else {
                let mut p = 4usize; let qname = read_shortstr(&r, &mut p).unwrap_or_else(|| queue.to_string());
                let mc = r.get(p..p + 4).map_or(0, |b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
                let cc = r.get(p + 4..p + 8).map_or(0, |b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
                AmqpActionResponse { ok: true, action, queue: qname.clone(), duration_ms: started.elapsed().as_millis() as u64, server_banner: banner, message_count: Some(mc), payload: None, summary: format!("Declared queue '{qname}' ({mc} msg, {cc} consumers)"), error: None }
            }
        }
        "publish" => {
            let rk = if req.routing_key.trim().is_empty() { queue } else { req.routing_key.trim() };
            let mut a = vec![0u8, 0]; push_shortstr(&mut a, req.exchange.trim()); push_shortstr(&mut a, rk); a.push(0);
            write_amqp_method(&mut s, 1, 60, 40, &a, timeout).await?;
            let mut chdr = Vec::with_capacity(14);
            chdr.extend_from_slice(&60u16.to_be_bytes()); chdr.extend_from_slice(&0u16.to_be_bytes());
            chdr.extend_from_slice(&(req.payload.len() as u64).to_be_bytes()); chdr.extend_from_slice(&0u16.to_be_bytes());
            write_amqp_frame(&mut s, 2, 1, &chdr, timeout).await?;
            if !req.payload.is_empty() { write_amqp_frame(&mut s, 3, 1, req.payload.as_bytes(), timeout).await?; }
            AmqpActionResponse { ok: true, action, queue: rk.into(), duration_ms: started.elapsed().as_millis() as u64, server_banner: banner, message_count: None, payload: None, summary: format!("Published {} bytes to '{rk}'", req.payload.len()), error: None }
        }
        _ => {
            let mut a = vec![0u8, 0]; push_shortstr(&mut a, queue); a.push(1);
            write_amqp_method(&mut s, 1, 60, 70, &a, timeout).await?;
            let (_, _, r) = read_amqp_frame(&mut s, timeout).await?;
            match amqp_method_id(&r)? {
                (60, 72) => AmqpActionResponse { ok: true, action, queue: queue.into(), duration_ms: started.elapsed().as_millis() as u64, server_banner: banner, message_count: Some(0), payload: None, summary: format!("Queue '{queue}' is empty"), error: None },
                (60, 71) => {
                    let mut p = 13usize; let _ex = read_shortstr(&r, &mut p); let _rk = read_shortstr(&r, &mut p);
                    let mc = r.get(p..p + 4).map_or(0, |b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
                    let (ft, _, chdr) = read_amqp_frame(&mut s, timeout).await?;
                    let body_sz = if ft == 2 && chdr.len() >= 12 { u64::from_be_bytes(chdr[4..12].try_into().unwrap_or([0; 8])) as usize } else { 0 };
                    let mut msg = Vec::with_capacity(body_sz.min(MAX_FRAME_BYTES));
                    while msg.len() < body_sz.min(MAX_FRAME_BYTES) {
                        let (bft, _, chunk) = read_amqp_frame(&mut s, timeout).await?;
                        if bft != 3 { break; }
                        msg.extend_from_slice(&chunk);
                    }
                    AmqpActionResponse { ok: true, action, queue: queue.into(), duration_ms: started.elapsed().as_millis() as u64, server_banner: banner, message_count: Some(mc), payload: Some(String::from_utf8_lossy(&msg).into_owned()), summary: format!("Fetched {} bytes from '{queue}' ({mc} remaining)", msg.len()), error: None }
                }
                _ => amqp_err(&action, queue, started, banner, parse_amqp_close_err(&r)),
            }
        }
    };
    let mut cl = 200u16.to_be_bytes().to_vec(); push_shortstr(&mut cl, "OK"); cl.extend_from_slice(&[0; 4]);
    let _ = write_amqp_method(&mut s, 0, 10, 50, &cl, Duration::from_millis(500)).await;
    Ok(resp)
}

fn stomp_escape(s: &str) -> String { s.replace('\\', "\\\\").replace('\r', "\\r").replace('\n', "\\n").replace(':', "\\c") }
fn stomp_unescape(s: &str) -> String {
    let (mut out, mut chars) = (String::with_capacity(s.len()), s.chars());
    while let Some(c) = chars.next() {
        if c == '\\' { match chars.next() { Some('r') => out.push('\r'), Some('n') => out.push('\n'), Some('c') => out.push(':'), Some('\\') => out.push('\\'), Some(o) => { out.push('\\'); out.push(o); } None => out.push('\\') } }
        else { out.push(c); }
    }
    out
}

pub fn encode_stomp_frame(cmd: &str, headers: &[(&str, &str)], body: &str) -> Vec<u8> {
    let mut out = format!("{cmd}\n");
    for (k, v) in headers { out.push_str(&format!("{}:{}\n", stomp_escape(k), stomp_escape(v))); }
    out.push('\n');
    let mut bytes = out.into_bytes(); bytes.extend_from_slice(body.as_bytes()); bytes.push(0); bytes
}

fn try_parse_stomp(buf: &mut Vec<u8>) -> Option<StompFrameItem> {
    let trim_n = buf.iter().take_while(|&&b| b == b'\r' || b == b'\n').count();
    if trim_n > 0 { buf.drain(..trim_n); }
    if buf.is_empty() { return None; }
    let (h_len, sep) = buf.windows(2).position(|w| w == b"\n\n").map(|i| (i, 2))
        .or_else(|| buf.windows(4).position(|w| w == b"\r\n\r\n").map(|i| (i, 4)))?;
    let hdr_text = String::from_utf8_lossy(&buf[..h_len]).into_owned();
    let mut lines = hdr_text.lines();
    let command = lines.next()?.trim_end_matches('\r').to_string();
    let mut headers = BTreeMap::new();
    for line in lines {
        if let Some((k, v)) = line.trim_end_matches('\r').split_once(':') {
            headers.entry(stomp_unescape(k)).or_insert_with(|| stomp_unescape(v));
        }
    }
    let body_start = h_len + sep;
    let (body_end, drain_end) = if let Some(n) = headers.get("content-length").and_then(|s| s.parse::<usize>().ok()) {
        if buf.len() < body_start + n + 1 { return None; }
        (body_start + n, body_start + n + 1)
    } else {
        let nul = buf[body_start..].iter().position(|&b| b == 0)?;
        (body_start + nul, body_start + nul + 1)
    };
    let body = String::from_utf8_lossy(&buf[body_start..body_end]).into_owned();
    buf.drain(..drain_end);
    Some(StompFrameItem { command, headers, body })
}

async fn read_stomp_frame(s: &mut DbStream, buf: &mut Vec<u8>, timeout: Duration) -> Result<Option<StompFrameItem>, ApiForgeError> {
    let (deadline, mut tmp) = (Instant::now() + timeout, [0u8; 4096]);
    loop {
        if let Some(f) = try_parse_stomp(buf) { return Ok(Some(f)); }
        if buf.len() >= MAX_FRAME_BYTES { return Err(ApiForgeError::Stream("STOMP frame exceeded 2 MiB".into())); }
        let Some(rem) = deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()) else { return Ok(None); };
        match tokio::time::timeout(rem, s.read(&mut tmp)).await {
            Err(_) | Ok(Ok(0)) => return Ok(None),
            Ok(Err(e)) => return Err(ApiForgeError::Stream(format!("STOMP read failed: {e}"))),
            Ok(Ok(n)) => buf.extend_from_slice(&tmp[..n]),
        }
    }
}

/// Executes a STOMP 1.2 `send` or `subscribe` action over TCP or TLS.
pub async fn execute_stomp_action(req: StompActionRequest) -> Result<StompActionResponse, ApiForgeError> {
    let (host, dest, action) = (req.host.trim(), req.destination.trim(), req.action.trim().to_ascii_lowercase());
    if host.is_empty() || dest.is_empty() { return Err(ApiForgeError::InvalidInput("STOMP host and destination are required".into())); }
    if action != "send" && action != "subscribe" { return Err(ApiForgeError::InvalidInput(format!("unsupported STOMP action: {action}"))); }
    let port = if req.port == 0 { if req.use_tls { 61614 } else { 61613 } } else { req.port };
    let (started, io_t) = (Instant::now(), Duration::from_secs(8));
    let tcp = io_to(io_t, TcpStream::connect((host, port)), "STOMP connect").await?;
    let mut s = if req.use_tls { upgrade_to_tls(tcp, host, req.verify_tls, io_t).await? } else { DbStream::Plain(tcp) };
    let mut rbuf = Vec::new();

    let mut ch = vec![("accept-version", "1.2,1.1,1.0"), ("host", host)];
    if !req.login.is_empty() { ch.push(("login", req.login.as_str())); }
    if !req.passcode.is_empty() { ch.push(("passcode", req.passcode.as_str())); }
    io_to(io_t, s.write_all(&encode_stomp_frame("CONNECT", &ch, "")), "STOMP CONNECT").await?;
    let Some(conn) = read_stomp_frame(&mut s, &mut rbuf, io_t).await? else { return Err(ApiForgeError::Stream("STOMP broker closed before CONNECTED".into())); };
    if conn.command != "CONNECTED" {
        let msg = conn.headers.get("message").cloned().unwrap_or_else(|| format!("unexpected STOMP {}", conn.command));
        return Ok(StompActionResponse { ok: false, action, destination: dest.into(), duration_ms: started.elapsed().as_millis() as u64, server_version: String::new(), frames: vec![conn], summary: msg.clone(), error: Some(msg) });
    }
    let srv_ver = conn.headers.get("version").cloned().unwrap_or_else(|| "1.2".into());

    if action == "send" {
        let ct = if req.content_type.trim().is_empty() { "text/plain" } else { req.content_type.trim() };
        let cl = req.payload.len().to_string();
        io_to(io_t, s.write_all(&encode_stomp_frame("SEND", &[("destination", dest), ("content-type", ct), ("content-length", &cl)], &req.payload)), "STOMP SEND").await?;
        let _ = s.write_all(&encode_stomp_frame("DISCONNECT", &[], "")).await;
        return Ok(StompActionResponse { ok: true, action, destination: dest.into(), duration_ms: started.elapsed().as_millis() as u64, server_version: srv_ver, frames: Vec::new(), summary: format!("Sent {} bytes to '{dest}'", req.payload.len()), error: None });
    }

    io_to(io_t, s.write_all(&encode_stomp_frame("SUBSCRIBE", &[("id", "sub-0"), ("destination", dest), ("ack", "auto")], "")), "STOMP SUBSCRIBE").await?;
    let (deadline, max_f, mut frames) = (Instant::now() + Duration::from_millis(req.timeout_ms.clamp(200, 15_000)), req.max_frames.clamp(1, 200), Vec::new());
    while frames.len() < max_f {
        let Some(rem) = deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()) else { break; };
        let Some(f) = read_stomp_frame(&mut s, &mut rbuf, rem).await? else { break; };
        let is_err = f.command == "ERROR"; frames.push(f); if is_err { break; }
    }
    let _ = s.write_all(&encode_stomp_frame("UNSUBSCRIBE", &[("id", "sub-0")], "")).await;
    let _ = s.write_all(&encode_stomp_frame("DISCONNECT", &[], "")).await;
    Ok(StompActionResponse { ok: true, action, destination: dest.into(), duration_ms: started.elapsed().as_millis() as u64, server_version: srv_ver, summary: format!("Received {} frame(s) from '{dest}'", frames.len()), frames, error: None })
}

#[cfg(test)]
#[path = "amqp_stomp_tests.rs"]
mod tests;
