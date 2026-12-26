use serde::{Deserialize, Serialize};
use serde_json::Value;
use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, ProxyTrafficEntry};
use crate::net::proto_wkt::parse_rfc3339;
use crate::net::redact::{now_ms, redact_header_value};

const MAX_IMPORT_ENTRIES: usize = 2_000;
const MAX_PREVIEW_BYTES: usize = 16 * 1024;
fn default_auto() -> String { "auto".into() }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureImportRequest { #[serde(default = "default_auto")] pub format: String, pub content: String }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureImportResult {
    pub ok: bool, pub detected_format: String, pub imported_count: usize,
    pub entries: Vec<ProxyTrafficEntry>, pub warnings: Vec<String>,
}

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes { return s.into(); }
    let mut e = max_bytes; while e > 0 && !s.is_char_boundary(e) { e -= 1; } s[..e].into()
}
fn parse_iso_ms(raw: Option<&str>) -> u64 {
    raw.and_then(|s| parse_rfc3339(s).ok())
        .map(|(sec, nan)| (sec.max(0) as u64).saturating_mul(1000).saturating_add((nan.max(0) as u64) / 1_000_000))
        .unwrap_or_else(now_ms)
}

fn extract_headers_val(val: Option<&Value>) -> Vec<KeyValueItem> {
    let mut out = Vec::new();
    match val {
        Some(Value::Array(arr)) => for item in arr {
            if let Some(o) = item.as_object() {
                let k = o.get("name").or_else(|| o.get("key")).and_then(Value::as_str).unwrap_or("").trim();
                let v = o.get("value").and_then(Value::as_str).unwrap_or("");
                if !k.is_empty() { out.push(KeyValueItem { key: k.into(), value: redact_header_value(k, v), enabled: true }); }
            }
        },
        Some(Value::Object(map)) => for (k, v) in map {
            let vs = v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string());
            if !k.trim().is_empty() { out.push(KeyValueItem { key: k.trim().into(), value: redact_header_value(k, &vs), enabled: true }); }
        },
        _ => {}
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn build_entry(
    method: &str, url: &str, status: u16, duration_ms: u64, timestamp_ms: u64,
    req_hdrs: Vec<KeyValueItem>, res_hdrs: Vec<KeyValueItem>, req_body: &str, res_body: &str,
    size_hint: Option<usize>, ct_hint: Option<&str>, proto_hint: Option<&str>, proc_name: &str, fmt_tag: &str,
) -> ProxyTrafficEntry {
    let parsed = url::Url::parse(url).ok();
    let host = parsed.as_ref().and_then(|u| u.host_str()).unwrap_or("").to_string();
    let protocol = proto_hint.filter(|s| !s.trim().is_empty()).map(str::to_string)
        .unwrap_or_else(|| parsed.as_ref().map(|u| u.scheme().to_string()).unwrap_or_else(|| "http".into()));
    let content_type = ct_hint.filter(|s| !s.trim().is_empty()).map(str::to_string)
        .or_else(|| res_hdrs.iter().find(|h| h.key.eq_ignore_ascii_case("content-type")).map(|h| h.value.clone()))
        .unwrap_or_default();
    ProxyTrafficEntry {
        id: format!("imp-{}", uuid::Uuid::new_v4()), timestamp_ms,
        method: if method.trim().is_empty() { "GET".into() } else { method.trim().to_ascii_uppercase() },
        url: url.into(), status, duration_ms, request_headers: req_hdrs, response_headers: res_hdrs,
        request_body_preview: truncate_utf8(req_body, MAX_PREVIEW_BYTES),
        response_body_preview: truncate_utf8(res_body, MAX_PREVIEW_BYTES),
        size_bytes: size_hint.filter(|&n| n > 0).unwrap_or(res_body.len()),
        protocol, host, content_type, tags: vec!["imported".into(), fmt_tag.into()],
        process_name: if proc_name.trim().is_empty() { fmt_tag.into() } else { proc_name.trim().into() },
        ws_frames: Vec::new(),
    }
}

fn parse_har(root: &Value, warnings: &mut Vec<String>) -> Vec<ProxyTrafficEntry> {
    let Some(list) = root.pointer("/log/entries").and_then(Value::as_array) else {
        warnings.push("HAR missing log.entries array".into()); return Vec::new();
    };
    let creator = root.pointer("/log/creator/name").and_then(Value::as_str).unwrap_or("HAR");
    let mut entries = Vec::with_capacity(list.len().min(MAX_IMPORT_ENTRIES));
    for item in list.iter().take(MAX_IMPORT_ENTRIES) {
        let (rq, rs) = (item.get("request").unwrap_or(&Value::Null), item.get("response").unwrap_or(&Value::Null));
        let Some(url) = rq.get("url").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else { continue };
        let dur = item.get("time").and_then(Value::as_f64).map(|t| t.max(0.0).round() as u64).unwrap_or(0);
        let sz = rs.pointer("/content/size").and_then(Value::as_i64).or_else(|| rs.get("bodySize").and_then(Value::as_i64)).filter(|&n| n > 0).map(|n| n as usize);
        entries.push(build_entry(
            rq.get("method").and_then(Value::as_str).unwrap_or("GET"), url,
            rs.get("status").and_then(Value::as_u64).unwrap_or(0) as u16, dur,
            parse_iso_ms(item.get("startedDateTime").and_then(Value::as_str)),
            extract_headers_val(rq.get("headers")), extract_headers_val(rs.get("headers")),
            rq.pointer("/postData/text").and_then(Value::as_str).unwrap_or(""),
            rs.pointer("/content/text").and_then(Value::as_str).unwrap_or(""),
            sz, rs.pointer("/content/mimeType").and_then(Value::as_str),
            rq.get("httpVersion").and_then(Value::as_str),
            item.get("_processName").and_then(Value::as_str).unwrap_or(creator), "har",
        ));
    }
    if list.len() > MAX_IMPORT_ENTRIES { warnings.push(format!("Truncated to {MAX_IMPORT_ENTRIES} entries")); }
    entries
}

fn parse_charles_json(root: &Value, warnings: &mut Vec<String>) -> Vec<ProxyTrafficEntry> {
    let Some(arr) = root.as_array() else { warnings.push("Charles JSON expects top-level array".into()); return Vec::new(); };
    let mut out = Vec::with_capacity(arr.len().min(MAX_IMPORT_ENTRIES));
    for item in arr.iter().take(MAX_IMPORT_ENTRIES) {
        let scheme = item.get("scheme").and_then(Value::as_str).unwrap_or("https");
        let (host, path) = (item.get("host").and_then(Value::as_str).unwrap_or(""), item.get("path").and_then(Value::as_str).unwrap_or("/"));
        let port = item.get("actualPort").or_else(|| item.get("port")).and_then(Value::as_u64);
        let query = item.get("query").and_then(Value::as_str).unwrap_or("");
        let url = item.get("url").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| {
            let ps = match (scheme, port) { ("http", Some(80)) | ("https", Some(443)) | (_, None) => String::new(), (_, Some(p)) => format!(":{p}") };
            let qs = if query.is_empty() { String::new() } else { format!("?{query}") };
            format!("{scheme}://{host}{ps}{path}{qs}")
        });
        if host.is_empty() && item.get("url").and_then(Value::as_str).unwrap_or("").trim().is_empty() { continue; }
        let status = item.pointer("/response/status").and_then(Value::as_u64).or_else(|| item.get("status").and_then(Value::as_u64)).unwrap_or(0) as u16;
        let dur = item.pointer("/durations/total").or_else(|| item.pointer("/times/duration")).and_then(Value::as_u64).unwrap_or(0);
        out.push(build_entry(
            item.get("method").and_then(Value::as_str).unwrap_or("GET"), &url, status, dur,
            parse_iso_ms(item.pointer("/times/start").and_then(Value::as_str)),
            extract_headers_val(item.pointer("/request/header/headers").or_else(|| item.pointer("/request/headers"))),
            extract_headers_val(item.pointer("/response/header/headers").or_else(|| item.pointer("/response/headers"))),
            item.pointer("/request/body/text").and_then(Value::as_str).unwrap_or(""),
            item.pointer("/response/body/text").and_then(Value::as_str).unwrap_or(""),
            item.get("totalSize").and_then(Value::as_u64).map(|n| n as usize),
            item.pointer("/response/mimeType").and_then(Value::as_str), Some(scheme),
            item.get("clientAddress").and_then(Value::as_str).unwrap_or("Charles"), "charles",
        ));
    }
    out
}

fn unescape_xml(raw: &str) -> String {
    let s = raw.trim().strip_prefix("<![CDATA[").and_then(|r| r.strip_suffix("]]>")).unwrap_or(raw);
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}
fn xml_attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let pat = format!("{name}=\""); let s = tag.find(&pat)? + pat.len(); Some(&tag[s..s + tag[s..].find('"')?])
}
fn xml_tag_text<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let (open, mut off) = (format!("<{tag}"), 0usize);
    while let Some(rel) = xml[off..].find(&open) {
        let s = off + rel;
        if matches!(xml.as_bytes().get(s + open.len()), Some(b'>' | b' ' | b'\t' | b'\r' | b'\n')) {
            let gt = xml[s..].find('>')? + s + 1;
            return Some(&xml[gt..gt + xml[gt..].find(&format!("</{tag}>"))?]);
        }
        off = s + open.len();
    }
    None
}
fn xml_headers(section: &str) -> Vec<KeyValueItem> {
    let (mut out, mut pos) = (Vec::new(), 0usize);
    while let Some(rel) = section[pos..].find("<header>") {
        let s = pos + rel + 8;
        let Some(end) = section[s..].find("</header>") else { break };
        if let (Some(n), Some(v)) = (xml_tag_text(&section[s..s + end], "name"), xml_tag_text(&section[s..s + end], "value")) {
            let (k, val) = (unescape_xml(n), unescape_xml(v));
            if !k.trim().is_empty() { out.push(KeyValueItem { value: redact_header_value(&k, &val), key: k.trim().into(), enabled: true }); }
        }
        pos = s + end + 9;
    }
    out
}

fn parse_charles_xml(xml: &str, warnings: &mut Vec<String>) -> Vec<ProxyTrafficEntry> {
    let (mut out, mut pos) = (Vec::new(), 0usize);
    while out.len() < MAX_IMPORT_ENTRIES {
        let Some(rel) = xml[pos..].find("<transaction ") else { break };
        let start = pos + rel;
        let Some(gt_rel) = xml[start..].find('>') else { break };
        let (open_tag, body_start) = (&xml[start..start + gt_rel + 1], start + gt_rel + 1);
        let Some(end_rel) = xml[body_start..].find("</transaction>") else { break };
        let inner = &xml[body_start..body_start + end_rel]; pos = body_start + end_rel + 14;
        let (scheme, host, path) = (xml_attr(open_tag, "protocol").unwrap_or("https"), xml_attr(open_tag, "host").unwrap_or(""), xml_attr(open_tag, "path").unwrap_or("/"));
        let (port, query) = (xml_attr(open_tag, "port").unwrap_or(""), xml_attr(open_tag, "query").unwrap_or(""));
        let ps = if port.is_empty() || (scheme == "http" && port == "80") || (scheme == "https" && port == "443") { String::new() } else { format!(":{port}") };
        let qs = if query.is_empty() { String::new() } else { format!("?{}", unescape_xml(query)) };
        let url = format!("{scheme}://{host}{ps}{}{qs}", unescape_xml(path));
        let (req_sec, res_sec) = (xml_tag_text(inner, "request").unwrap_or(""), xml_tag_text(inner, "response").unwrap_or(""));
        let res_open = inner.find("<response").and_then(|i| inner[i..].find('>').map(|g| &inner[i..i + g + 1])).unwrap_or("");
        out.push(build_entry(
            xml_attr(open_tag, "method").unwrap_or("GET"), &url, xml_attr(res_open, "status").and_then(|s| s.parse().ok()).unwrap_or(0),
            xml_attr(open_tag, "totalDuration").and_then(|s| s.parse().ok()).unwrap_or(0), xml_attr(open_tag, "startTimeMillis").and_then(|s| s.parse().ok()).unwrap_or_else(now_ms),
            xml_headers(req_sec), xml_headers(res_sec), &xml_tag_text(req_sec, "body").map(unescape_xml).unwrap_or_default(),
            &xml_tag_text(res_sec, "body").map(unescape_xml).unwrap_or_default(), None, xml_attr(res_open, "mime-type"), Some(scheme), "Charles XML", "charles",
        ));
    }
    if out.is_empty() { warnings.push("No <transaction> elements found in Charles XML".into()); }
    out
}

fn parse_generic_json_list(root: &Value, fmt: &str, warnings: &mut Vec<String>) -> Vec<ProxyTrafficEntry> {
    let list = root.as_array().or_else(|| root.get("sessions").and_then(Value::as_array))
        .or_else(|| root.get("requests").and_then(Value::as_array)).or_else(|| root.get("items").and_then(Value::as_array))
        .or_else(|| root.get("entries").and_then(Value::as_array));
    let Some(arr) = list else { warnings.push(format!("{fmt} JSON has no sessions/requests array")); return Vec::new(); };
    let mut out = Vec::with_capacity(arr.len().min(MAX_IMPORT_ENTRIES));
    for item in arr.iter().take(MAX_IMPORT_ENTRIES) {
        let (rq, rs) = (item.get("request").unwrap_or(item), item.get("response").unwrap_or(item));
        let url = item.get("url").or_else(|| item.get("fullUrl")).or_else(|| item.get("RequestUrl"))
            .or_else(|| rq.get("url")).or_else(|| rq.get("fullPath")).and_then(Value::as_str).unwrap_or("");
        if url.trim().is_empty() { continue; }
        let method = item.get("method").or_else(|| item.get("RequestMethod")).or_else(|| rq.get("method")).and_then(Value::as_str).unwrap_or("GET");
        let status = item.get("statusCode").or_else(|| item.get("ResponseCode")).or_else(|| rs.get("statusCode")).or_else(|| rs.get("status")).and_then(Value::as_u64).unwrap_or(0) as u16;
        let dur = item.get("durationMs").or_else(|| item.get("duration")).and_then(Value::as_f64).map(|d| d.max(0.0).round() as u64).unwrap_or(0);
        let rq_h = extract_headers_val(item.get("requestHeaders").or_else(|| item.get("RequestHeaders")).or_else(|| rq.get("headers")).or_else(|| rq.get("header")));
        let rs_h = extract_headers_val(item.get("responseHeaders").or_else(|| item.get("ResponseHeaders")).or_else(|| rs.get("headers")).or_else(|| rs.get("header")));
        let rq_b = item.get("requestBody").or_else(|| item.get("RequestBody")).or_else(|| rq.get("body")).and_then(Value::as_str).unwrap_or("");
        let rs_b = item.get("responseBody").or_else(|| item.get("ResponseBody")).or_else(|| rs.get("body")).and_then(Value::as_str).unwrap_or("");
        let proc_n = item.get("clientApp").or_else(|| item.get("appName")).or_else(|| item.get("processName")).or_else(|| item.get("Process"))
            .or_else(|| item.pointer("/client/name")).and_then(Value::as_str).unwrap_or(fmt);
        out.push(build_entry(method, url, status, dur, now_ms(), rq_h, rs_h, rq_b, rs_b, None, None, None, proc_n, fmt));
    }
    out
}

fn parse_fiddler_text(text: &str, warnings: &mut Vec<String>) -> Vec<ProxyTrafficEntry> {
    let (norm, mut out) = (text.replace("\r\n", "\n"), Vec::new());
    for block in norm.split("==================================================================") {
        let parts: Vec<&str> = block.trim().split("\n\n").collect();
        let mut rlines = parts.first().copied().unwrap_or("").lines();
        let mut fp = rlines.next().unwrap_or("").split_whitespace();
        let (Some(method), Some(target)) = (fp.next(), fp.next()) else { continue };
        if !matches!(method, "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS") { continue; }
        let (mut rq_h, mut host) = (Vec::new(), String::new());
        for l in rlines {
            if let Some((k, v)) = l.split_once(':') {
                if k.trim().eq_ignore_ascii_case("host") { host = v.trim().into(); }
                rq_h.push(KeyValueItem { key: k.trim().into(), value: redact_header_value(k.trim(), v.trim()), enabled: true });
            }
        }
        let url = if target.starts_with("http://") || target.starts_with("https://") { target.into() } else { format!("http://{host}{target}") };
        let (mut status, mut rs_h, mut rq_b, mut rs_b) = (0u16, Vec::new(), String::new(), String::new());
        if let Some(ri) = parts.iter().position(|p| p.trim_start().starts_with("HTTP/")) {
            if ri > 1 { rq_b = parts[1..ri].join("\n\n"); }
            let mut slines = parts[ri].lines();
            if let Some(sl) = slines.next() { status = sl.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0); }
            for l in slines { if let Some((k, v)) = l.split_once(':') { rs_h.push(KeyValueItem { key: k.trim().into(), value: redact_header_value(k.trim(), v.trim()), enabled: true }); } }
            if ri + 1 < parts.len() { rs_b = parts[ri + 1..].join("\n\n"); }
        }
        out.push(build_entry(method, &url, status, 0, now_ms(), rq_h, rs_h, &rq_b, &rs_b, None, None, None, "Fiddler", "fiddler"));
        if out.len() >= MAX_IMPORT_ENTRIES { break; }
    }
    if out.is_empty() { warnings.push("No HTTP exchanges detected in Fiddler text export".into()); }
    out
}

fn detect_format(raw: &str, json_val: Option<&Value>) -> &'static str {
    let t = raw.trim_start_matches('\u{feff}').trim_start();
    if t.starts_with('<') && (t.contains("<charles-session") || t.contains("<transaction ")) { return "charles-xml"; }
    if let Some(v) = json_val {
        if v.pointer("/log/entries").is_some() { return "har"; }
        if v.get("sessions").is_some() || t.contains("\"RequestHeaders\"") || t.contains("\"ResponseCode\"") { return "fiddler"; }
        if t.contains("\"clientApp\"") || t.contains("\"proxyman\"") || v.get("requests").is_some() || v.get("items").is_some() { return "proxyman"; }
        if v.as_array().is_some_and(|a| a.first().is_some_and(|x| x.get("host").is_some() && x.get("path").is_some())) { return "charles"; }
        return "proxyman";
    }
    "fiddler-text"
}

/// Imports captured HTTP sessions from HAR 1.2, Charles (`.chlsj`/XML), Fiddler (JSON/text), or Proxyman JSON.
pub fn import_capture_session(req: CaptureImportRequest) -> Result<CaptureImportResult, ApiForgeError> {
    let raw = req.content.trim_start_matches('\u{feff}').trim();
    if raw.is_empty() { return Err(ApiForgeError::InvalidInput("capture content is empty".into())); }
    let json_val: Option<Value> = serde_json::from_str(raw).ok();
    let requested = req.format.trim().to_ascii_lowercase();
    let mode = match requested.as_str() {
        "" | "auto" => detect_format(raw, json_val.as_ref()),
        "charles" if raw.starts_with('<') => "charles-xml",
        "fiddler" if json_val.is_none() => "fiddler-text",
        "har" => "har", "charles" => "charles", "fiddler" => "fiddler", "proxyman" => "proxyman",
        _ => detect_format(raw, json_val.as_ref()),
    };
    let mut warnings = Vec::new();
    let entries = match mode {
        "har" => parse_har(json_val.as_ref().ok_or_else(|| ApiForgeError::InvalidInput("HAR must be valid JSON".into()))?, &mut warnings),
        "charles" => parse_charles_json(json_val.as_ref().ok_or_else(|| ApiForgeError::InvalidInput("Charles JSON invalid".into()))?, &mut warnings),
        "charles-xml" => parse_charles_xml(raw, &mut warnings),
        "fiddler" => parse_generic_json_list(json_val.as_ref().ok_or_else(|| ApiForgeError::InvalidInput("Fiddler JSON invalid".into()))?, "fiddler", &mut warnings),
        "proxyman" => parse_generic_json_list(json_val.as_ref().ok_or_else(|| ApiForgeError::InvalidInput("Proxyman JSON invalid".into()))?, "proxyman", &mut warnings),
        _ => parse_fiddler_text(raw, &mut warnings),
    };
    let detected_format = match mode { "charles-xml" => "charles", "fiddler-text" => "fiddler", other => other }.to_string();
    let imported_count = entries.len();
    Ok(CaptureImportResult { ok: imported_count > 0 || warnings.is_empty(), detected_format, imported_count, entries, warnings })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_har_charles_xml_fiddler_and_proxyman_sessions() {
        let har = r#"{"log":{"version":"1.2","creator":{"name":"Browser"},"entries":[{"startedDateTime":"2026-01-01T00:00:00Z","time":42,"request":{"method":"POST","url":"https://api.test/v1/login","headers":[{"name":"Authorization","value":"Bearer secret"}],"postData":{"text":"{\"u\":\"a\"}"}},"response":{"status":200,"headers":[{"name":"Content-Type","value":"application/json"}],"content":{"mimeType":"application/json","size":11,"text":"{\"ok\":true}"}}}]}}"#;
        let r1 = import_capture_session(CaptureImportRequest { format: "auto".into(), content: har.into() }).expect("har");
        assert_eq!((r1.detected_format.as_str(), r1.imported_count, r1.entries[0].status, r1.entries[0].request_headers[0].value.as_str()), ("har", 1, 200, "[REDACTED]"));
        let chlsj = r#"[{"scheme":"https","host":"shop.test","actualPort":443,"path":"/items","query":"p=1","method":"GET","durations":{"total":15},"response":{"status":200,"body":{"text":"[]"}}}]"#;
        let r2 = import_capture_session(CaptureImportRequest { format: "auto".into(), content: chlsj.into() }).expect("chlsj");
        assert_eq!((r2.detected_format.as_str(), r2.entries[0].url.as_str()), ("charles", "https://shop.test/items?p=1"));
        let cxml = r#"<charles-session><transaction method="GET" protocol="https" host="xml.test" port="443" path="/ok" totalDuration="9"><request><headers><header><name>Accept</name><value>*/*</value></header></headers></request><response status="201"><body>done</body></response></transaction></charles-session>"#;
        let r3 = import_capture_session(CaptureImportRequest { format: "auto".into(), content: cxml.into() }).expect("cxml");
        assert_eq!((r3.detected_format.as_str(), r3.entries[0].status, r3.entries[0].response_body_preview.as_str()), ("charles", 201, "done"));
        let fid = "GET https://fid.test/ping HTTP/1.1\r\nHost: fid.test\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\npong";
        let r4 = import_capture_session(CaptureImportRequest { format: "auto".into(), content: fid.into() }).expect("fid");
        assert_eq!((r4.detected_format.as_str(), r4.entries[0].response_body_preview.as_str()), ("fiddler", "pong"));
        let pman = r#"{"items":[{"url":"https://pm.test/u","method":"DELETE","statusCode":204,"clientApp":"Safari","requestHeaders":{"X-Id":"1"}}]}"#;
        let r5 = import_capture_session(CaptureImportRequest { format: "auto".into(), content: pman.into() }).expect("pman");
        assert_eq!((r5.detected_format.as_str(), r5.entries[0].process_name.as_str(), r5.entries[0].status), ("proxyman", "Safari", 204));
    }
}
