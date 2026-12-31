use std::net::{IpAddr, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Semaphore};
use tokio::task::JoinHandle;

use crate::error::ApiForgeError;
use crate::models::{AuthConfig, BodyConfig, HttpRequestSpec, KeyValueItem};
use crate::net::http_client::execute_http_request;

const MAX_CONNS: usize = 64;
const MAX_TRY_REQ_BYTES: usize = 256 * 1024;
const MAX_TRY_RESP_BYTES: usize = 1024 * 1024;
const IO_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveDocsConfig {
    pub port: u16,
    #[serde(default)] pub title: String,
    pub collection_json: String,
    #[serde(default)] pub allow_try_it: bool,
    #[serde(default)] pub bind_lan: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InteractiveDocsStatus {
    pub running: bool, pub port: u16, pub url: String, pub local_url: String,
    pub title: String, pub allow_try_it: bool, pub hits: u64, pub try_count: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TryItRequest {
    method: String, url: String,
    #[serde(default)] headers: Vec<KeyValueItem>,
    #[serde(default)] params: Vec<KeyValueItem>,
    #[serde(default)] body: String,
    #[serde(default)] content_type: String,
    #[serde(default)] timeout_ms: u64,
}

struct DocsState {
    html: Vec<u8>, collection_json: Vec<u8>, allow_try_it: bool, block_loopback: bool,
    hits: Arc<AtomicU64>, try_count: Arc<AtomicU64>,
}

struct DocsHandle {
    port: u16, url: String, local_url: String, title: String, allow_try_it: bool,
    hits: Arc<AtomicU64>, try_count: Arc<AtomicU64>,
    shutdown_tx: Option<oneshot::Sender<()>>, task: JoinHandle<()>,
}

#[derive(Default)]
pub struct InteractiveDocsService {
    inner: Mutex<Option<DocsHandle>>,
}

fn stopped_status() -> InteractiveDocsStatus {
    InteractiveDocsStatus {
        running: false, port: 0, url: String::new(), local_url: String::new(),
        title: String::new(), allow_try_it: false, hits: 0, try_count: 0,
    }
}

fn detect_lan_ipv4() -> String {
    let ip = UdpSocket::bind("0.0.0.0:0").ok()
        .and_then(|s| s.connect("8.8.8.8:80").ok().and_then(|()| s.local_addr().ok()))
        .map(|a| a.ip());
    match ip {
        Some(IpAddr::V4(v4)) if !v4.is_loopback() && !v4.is_unspecified() => v4.to_string(),
        _ => "127.0.0.1".to_string(),
    }
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

pub fn validate_try_it_url(raw: &str, block_loopback: bool) -> Result<url::Url, ApiForgeError> {
    let parsed = url::Url::parse(raw.trim())
        .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid target URL: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiForgeError::InvalidUrl("only http:// and https:// URLs are allowed".into()));
    }
    let host = parsed.host_str().unwrap_or("").trim().to_ascii_lowercase();
    if host.is_empty() || host == "metadata.google.internal" || host == "169.254.169.254" || host == "169.254.170.2" {
        return Err(ApiForgeError::InvalidUrl("blocked metadata or empty host".into()));
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        let blocked = match ip {
            IpAddr::V4(v4) => v4.is_link_local() || v4.is_unspecified() || (block_loopback && v4.is_loopback()),
            IpAddr::V6(v6) => v6.is_unspecified() || (block_loopback && v6.is_loopback()),
        };
        if blocked {
            return Err(ApiForgeError::InvalidUrl("target address is blocked by security policy".into()));
        }
    } else if block_loopback && (host == "localhost" || host.ends_with(".localhost")) {
        return Err(ApiForgeError::InvalidUrl("loopback host is blocked in LAN mode".into()));
    }
    Ok(parsed)
}

pub fn render_interactive_docs_html(title: &str, collection_json: &str, allow_try_it: bool) -> String {
    let safe_title = escape_html(if title.trim().is_empty() { "API Documentation" } else { title.trim() });
    let safe_json = collection_json.replace("</", "<\\/");
    let try_flag = if allow_try_it { "true" } else { "false" };
    format!(r#"<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>{safe_title}</title>
<style>:root{{--bg:#0f172a;--p:#1e293b;--b:#334155;--t:#e2e8f0;--m:#94a3b8;--a:#38bdf8}}*{{box-sizing:border-box}}body{{margin:0;font-family:system-ui,sans-serif;background:var(--bg);color:var(--t);display:flex;height:100vh}}aside{{width:300px;border-right:1px solid var(--b);background:var(--p);display:flex;flex-direction:column;padding:12px;gap:8px}}#q,textarea,input.u{{width:100%;padding:8px;border-radius:6px;border:1px solid var(--b);background:#020617;color:var(--t)}}#list{{overflow:auto;flex:1;display:flex;flex-direction:column;gap:4px}}.item{{padding:8px;border-radius:6px;cursor:pointer;display:flex;gap:8px;align-items:center;border:1px solid transparent}}.item:hover,.item.active{{background:rgba(56,189,248,.12);border-color:var(--a)}}.badge{{font-size:11px;font-weight:700;padding:2px 6px;border-radius:4px;min-width:52px;text-align:center}}.GET{{background:#065f46;color:#a7f3d0}}.POST{{background:#1e3a8a;color:#bfdbfe}}.PUT{{background:#78350f;color:#fde68a}}.PATCH{{background:#4c1d95;color:#ddd6fe}}.DELETE{{background:#7f1d1d;color:#fecaca}}main{{flex:1;overflow:auto;padding:24px;max-width:1000px}}pre{{background:#020617;padding:12px;border-radius:8px;overflow:auto;border:1px solid var(--b);font-size:13px}}table{{width:100%;border-collapse:collapse;margin:8px 0 16px}}th,td{{text-align:left;padding:6px 8px;border-bottom:1px solid var(--b);font-size:13px}}.tabs{{display:flex;gap:6px;margin:8px 0}}.tab,button{{background:var(--p);color:var(--t);border:1px solid var(--b);padding:6px 12px;border-radius:6px;cursor:pointer}}.tab.active,button.primary{{background:var(--a);color:#0f172a;border-color:var(--a);font-weight:600}}</style></head><body>
<aside><h2 style="margin:0;font-size:16px">{safe_title}</h2><input id="q" placeholder="Search endpoints..."/><div id="list"></div></aside>
<main id="detail"><p style="color:var(--m)">Select an endpoint from the sidebar.</p></main>
<script>
const ALLOW_TRY={try_flag},COL={safe_json},REQS=Array.isArray(COL.requests)?COL.requests:[];
let idx=0,lang="curl";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}})[c]);
function snip(r,l){{const m=(r.method||"GET").toUpperCase(),u=r.url||"",b=r.body&&r.body.content?r.body.content:"";if(l==="js")return `fetch(${{JSON.stringify(u)}},{{method:${{JSON.stringify(m)}}${{b?`,body:${{JSON.stringify(b)}}`:""}}}}).then(r=>r.text()).then(console.log);`;if(l==="py")return `import requests\nresp=requests.request(${{JSON.stringify(m)}},${{JSON.stringify(u)}}${{b?`,data=${{JSON.stringify(b)}}`:""}})\nprint(resp.status_code,resp.text)`;return `curl -X ${{m}} ${{JSON.stringify(u)}}${{b?` -d ${{JSON.stringify(b)}}`:""}}`;}}
function tbl(t,rows){{return rows&&rows.length?`<h3>${{t}}</h3><table><thead><tr><th>Key</th><th>Value</th></tr></thead><tbody>${{rows.map(x=>`<tr><td>${{esc(x.key)}}</td><td>${{esc(x.value)}}</td></tr>`).join("")}}</tbody></table>`:"";}}
function renderList(){{const q=document.getElementById("q").value.toLowerCase(),el=document.getElementById("list");el.innerHTML="";REQS.forEach((r,i)=>{{const m=(r.method||"GET").toUpperCase();if(q&&!`${{m}} ${{r.name||""}} ${{r.url||""}}`.toLowerCase().includes(q))return;const d=document.createElement("div");d.className="item"+(i===idx?" active":"");d.innerHTML=`<span class="badge ${{esc(m)}}">${{esc(m)}}</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${{esc(r.name||r.url)}}</span>`;d.onclick=()=>{{idx=i;renderList();renderDetail();}};el.appendChild(d);}});}}
function renderDetail(){{const r=REQS[idx],el=document.getElementById("detail");if(!r){{el.innerHTML="<p>No endpoints.</p>";return;}}const m=(r.method||"GET").toUpperCase(),body=r.body&&r.body.content?r.body.content:"";el.innerHTML=`<div style="display:flex;align-items:center;gap:10px"><span class="badge ${{esc(m)}}">${{esc(m)}}</span><h1 style="margin:0;font-size:20px">${{esc(r.name||r.url)}}</h1></div><pre>${{esc(r.url||"")}}</pre>${{r.description?`<p>${{esc(r.description)}}</p>`:""}}${{tbl("Query Parameters",r.params)}}${{tbl("Headers",r.headers)}}${{body?`<h3>Request Body</h3><pre>${{esc(body)}}</pre>`:""}}<h3>Code Snippet</h3><div class="tabs">${{["curl","js","py"].map(k=>`<button class="tab ${{lang===k?"active":""}}" data-l="${{k}}">${{k.toUpperCase()}}</button>`).join("")}}</div><pre>${{esc(snip(r,lang))}}</pre>${{ALLOW_TRY?`<h3>Try It Live</h3><input class="u" id="tu" value="${{esc(r.url||"")}}"/><textarea id="tb" rows="4" style="margin-top:8px">${{esc(body)}}</textarea><div style="margin-top:8px"><button class="primary" id="go">Send Request</button></div><pre id="out" style="margin-top:8px">Ready.</pre>`:""}}`;el.querySelectorAll(".tab").forEach(b=>b.onclick=()=>{{lang=b.dataset.l;renderDetail();}});const go=document.getElementById("go");if(go)go.onclick=async()=>{{const out=document.getElementById("out");out.textContent="Sending...";try{{const res=await fetch("/__try",{{method:"POST",headers:{{"Content-Type":"application/json"}},body:JSON.stringify({{method:m,url:document.getElementById("tu").value,headers:r.headers||[],params:r.params||[],body:document.getElementById("tb").value}})}});out.textContent=JSON.stringify(await res.json(),null,2);}}catch(e){{out.textContent=String(e);}}}};}}
document.getElementById("q").oninput=renderList;renderList();renderDetail();
</script></body></html>"#)
}

async fn write_http(stream: &mut TcpStream, status: &str, ct: &str, body: &[u8], head_only: bool) {
    let hdr = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        body.len()
    );
    if tokio::time::timeout(IO_TIMEOUT, stream.write_all(hdr.as_bytes())).await.is_err() { return; }
    if !head_only && !body.is_empty() {
        let _ = tokio::time::timeout(IO_TIMEOUT, stream.write_all(body)).await;
    }
    let _ = tokio::time::timeout(IO_TIMEOUT, stream.flush()).await;
    let _ = stream.shutdown().await;
}

async fn read_http_request(stream: &mut TcpStream) -> Option<(String, String, Vec<u8>)> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    let mut header_end: Option<usize> = None;
    let mut content_len: usize = 0;

    while buf.len() < MAX_TRY_REQ_BYTES + 8192 {
        match tokio::time::timeout(IO_TIMEOUT, stream.read(&mut chunk)).await {
            Ok(Ok(0)) | Err(_) | Ok(Err(_)) => break,
            Ok(Ok(n)) => {
                buf.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let hdr_str = String::from_utf8_lossy(&buf[..pos]);
                        for line in hdr_str.lines().skip(1) {
                            if let Some(v) = line.split_once(':').and_then(|(k, v)| k.trim().eq_ignore_ascii_case("content-length").then_some(v)) {
                                content_len = v.trim().parse::<usize>().unwrap_or(0).min(MAX_TRY_REQ_BYTES);
                            }
                        }
                    }
                }
                if header_end.is_some_and(|end| buf.len().saturating_sub(end) >= content_len) {
                    break;
                }
            }
        }
    }
    let end = header_end?;
    let head = String::from_utf8_lossy(&buf[..end]);
    let mut parts = head.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next()?.to_ascii_uppercase();
    let path = parts.next().unwrap_or("/").split('?').next().unwrap_or("/").to_string();
    Some((method, path, buf[end..buf.len().min(end + content_len)].to_vec()))
}

async fn handle_try_it(body: &[u8], block_loopback: bool) -> (String, Vec<u8>) {
    let req: TryItRequest = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(e) => return ("400 Bad Request".into(), serde_json::json!({ "ok": false, "error": format!("invalid JSON payload: {e}") }).to_string().into_bytes()),
    };
    let parsed_url = match validate_try_it_url(&req.url, block_loopback) {
        Ok(u) => u,
        Err(e) => return ("400 Bad Request".into(), serde_json::json!({ "ok": false, "error": e.to_string() }).to_string().into_bytes()),
    };
    let body_cfg = if req.body.is_empty() {
        BodyConfig::None
    } else if req.content_type.trim().is_empty() || req.content_type.to_ascii_lowercase().contains("json") {
        BodyConfig::Json { content: req.body }
    } else {
        BodyConfig::Raw { content: req.body, content_type: req.content_type }
    };
    let spec = HttpRequestSpec {
        id: "docs-try".into(), name: "Interactive Try It".into(), method: req.method,
        url: parsed_url.to_string(), path_params: Vec::new(), params: req.params,
        headers: req.headers, auth: AuthConfig::None, body: body_cfg,
        assertions: Vec::new(), extractors: Vec::new(), examples: Vec::new(),
        timeout_ms: if req.timeout_ms == 0 { 10_000 } else { req.timeout_ms.clamp(500, 15_000) },
        follow_redirects: false, verify_tls: true, use_cookie_jar: false,
        description: String::new(), pre_request_script: String::new(),
        post_response_script: String::new(), status_tag: String::new(),
    };
    match execute_http_request(&spec, &[]).await {
        Ok(mut resp) => {
            if resp.body.len() > MAX_TRY_RESP_BYTES {
                let mut end = MAX_TRY_RESP_BYTES;
                while end > 0 && !resp.body.is_char_boundary(end) { end -= 1; }
                resp.body.truncate(end);
                resp.truncated = true;
            }
            let payload = serde_json::json!({
                "ok": true, "status": resp.status, "statusText": resp.status_text,
                "durationMs": resp.duration_ms, "sizeBytes": resp.size_bytes,
                "headers": resp.headers, "body": resp.body,
                "contentType": resp.content_type, "truncated": resp.truncated
            });
            ("200 OK".into(), payload.to_string().into_bytes())
        }
        Err(e) => ("502 Bad Gateway".into(), serde_json::json!({ "ok": false, "error": e.to_string() }).to_string().into_bytes()),
    }
}

async fn handle_conn(mut stream: TcpStream, state: Arc<DocsState>) {
    let Some((method, path, body)) = read_http_request(&mut stream).await else { return; };
    match (method.as_str(), path.as_str()) {
        ("GET" | "HEAD", "/" | "/index.html") => {
            let head = method == "HEAD";
            if !head { state.hits.fetch_add(1, Ordering::Relaxed); }
            write_http(&mut stream, "200 OK", "text/html; charset=utf-8", &state.html, head).await;
        }
        ("GET" | "HEAD", "/collection.json") => {
            write_http(&mut stream, "200 OK", "application/json; charset=utf-8", &state.collection_json, method == "HEAD").await;
        }
        ("GET" | "HEAD", "/health") => {
            write_http(&mut stream, "200 OK", "application/json; charset=utf-8", br#"{"ok":true,"service":"apiforge-interactive-docs"}"#, method == "HEAD").await;
        }
        ("POST", "/__try") => {
            if !state.allow_try_it {
                write_http(&mut stream, "403 Forbidden", "application/json; charset=utf-8", br#"{"ok":false,"error":"try-it mode is disabled"}"#, false).await;
                return;
            }
            state.try_count.fetch_add(1, Ordering::Relaxed);
            let (status, resp_body) = handle_try_it(&body, state.block_loopback).await;
            write_http(&mut stream, &status, "application/json; charset=utf-8", &resp_body, false).await;
        }
        _ => write_http(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", method == "HEAD").await,
    }
}

impl InteractiveDocsService {
    fn take_handle(&self) -> Option<DocsHandle> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    pub async fn start(&self, config: InteractiveDocsConfig) -> Result<InteractiveDocsStatus, ApiForgeError> {
        if let Some(mut prev) = self.take_handle() {
            if let Some(tx) = prev.shutdown_tx.take() { let _ = tx.send(()); }
            let _ = tokio::time::timeout(Duration::from_secs(1), prev.task).await;
        }
        let _: serde_json::Value = serde_json::from_str(&config.collection_json)
            .map_err(|e| ApiForgeError::InvalidInput(format!("invalid collection JSON: {e}")))?;
        let bind_ip = if config.bind_lan { "0.0.0.0" } else { "127.0.0.1" };
        let listener = TcpListener::bind((bind_ip, config.port)).await
            .map_err(|e| ApiForgeError::Server(format!("failed to bind interactive docs port {}: {e}", config.port)))?;
        let actual_port = listener.local_addr()
            .map_err(|e| ApiForgeError::Server(format!("failed to inspect docs port: {e}")))?.port();
        let url = if config.bind_lan { format!("http://{}:{actual_port}", detect_lan_ipv4()) } else { format!("http://127.0.0.1:{actual_port}") };
        let local_url = format!("http://127.0.0.1:{actual_port}");
        let html = render_interactive_docs_html(&config.title, &config.collection_json, config.allow_try_it);
        let hits = Arc::new(AtomicU64::new(0));
        let try_count = Arc::new(AtomicU64::new(0));
        let state = Arc::new(DocsState {
            html: html.into_bytes(), collection_json: config.collection_json.into_bytes(),
            allow_try_it: config.allow_try_it, block_loopback: config.bind_lan,
            hits: Arc::clone(&hits), try_count: Arc::clone(&try_count),
        });
        let sem = Arc::new(Semaphore::new(MAX_CONNS));
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = &mut shutdown_rx => break,
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { continue; };
                        let Ok(permit) = Arc::clone(&sem).try_acquire_owned() else { continue; };
                        let st = Arc::clone(&state);
                        tokio::spawn(async move { let _permit = permit; handle_conn(stream, st).await; });
                    }
                }
            }
        });
        let status = InteractiveDocsStatus {
            running: true, port: actual_port, url: url.clone(), local_url: local_url.clone(),
            title: config.title.clone(), allow_try_it: config.allow_try_it, hits: 0, try_count: 0,
        };
        *self.inner.lock().unwrap_or_else(|e| e.into_inner()) = Some(DocsHandle {
            port: actual_port, url, local_url, title: config.title, allow_try_it: config.allow_try_it,
            hits, try_count, shutdown_tx: Some(shutdown_tx), task,
        });
        Ok(status)
    }

    pub fn stop(&self) -> InteractiveDocsStatus {
        if let Some(tx) = self.take_handle().and_then(|mut h| h.shutdown_tx.take()) { let _ = tx.send(()); }
        stopped_status()
    }

    pub fn status(&self) -> InteractiveDocsStatus {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_ref() {
            Some(h) => InteractiveDocsStatus {
                running: true, port: h.port, url: h.url.clone(), local_url: h.local_url.clone(),
                title: h.title.clone(), allow_try_it: h.allow_try_it,
                hits: h.hits.load(Ordering::Relaxed), try_count: h.try_count.load(Ordering::Relaxed),
            },
            None => stopped_status(),
        }
    }
}

#[cfg(test)]
#[path = "interactive_docs_server_tests.rs"]
mod tests;
