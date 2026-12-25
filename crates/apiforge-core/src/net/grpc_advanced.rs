use std::{collections::{HashMap, HashSet}, io::Read, time::{Duration, Instant}};
use flate2::read::GzDecoder;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use crate::{error::ApiForgeError, models::KeyValueItem};
use crate::net::{
    aws_sigv4::hex_lower, grpc_client::{encode_grpc_frame, GrpcInvokeResponse},
    http_client::{clamped_timeout, MAX_RESPONSE_BODY_BYTES},
    proto_codec::{decode_proto_to_json, encode_json_to_proto, parse_proto_schema, ProtoField, ProtoMessage, ProtoMethod, ProtoSchema, ProtoService},
    redact::{now_ms, redact_header_value},
};

const MAX_IMPORT_DEPTH: usize = 16;
const MAX_DECOMPRESSED_BYTES: usize = 16 * 1024 * 1024;
const MAX_RAW_HEX_BYTES: usize = 64 * 1024;
const REFLECT_V1: &str = "/grpc.reflection.v1.ServerReflection/ServerReflectionInfo";
const REFLECT_V1A: &str = "/grpc.reflection.v1alpha.ServerReflection/ServerReflectionInfo";
fn default_timeout_ms() -> u64 { 30_000 }
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcReflectRequest {
    pub endpoint: String, #[serde(default)] pub metadata: Vec<KeyValueItem>,
    #[serde(default = "default_timeout_ms")] pub timeout_ms: u64, #[serde(default = "default_true")] pub verify_tls: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcStreamRequest {
    pub endpoint: String, #[serde(default)] pub proto_source: String, #[serde(default)] pub proto_imports: HashMap<String, String>,
    pub service_name: String, pub method_name: String, pub messages_json: Vec<String>,
    #[serde(default)] pub metadata: Vec<KeyValueItem>, #[serde(default = "default_timeout_ms")] pub timeout_ms: u64, #[serde(default = "default_true")] pub verify_tls: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcStreamFrame { pub index: usize, pub payload_json: String, pub size_bytes: usize, pub timestamp_ms: u64 }
/// Recursively resolves `import "path/file.proto";` directives (depth cap 16, cycle-safe, deduplicated).
pub fn resolve_proto_imports(main_source: &str, imports: &HashMap<String, String>) -> String {
    if imports.is_empty() { return main_source.to_string(); }
    let Ok(re) = regex::Regex::new(r#"\bimport\s+(?:public\s+|weak\s+)?"([^"]+)"\s*;"#) else { return main_source.into(); };
    resolve_imports_rec(main_source, imports, &re, &mut HashSet::new(), 0)
}
fn resolve_imports_rec(src: &str, imports: &HashMap<String, String>, re: &regex::Regex, seen: &mut HashSet<String>, depth: usize) -> String {
    if depth >= MAX_IMPORT_DEPTH { return src.to_string(); }
    let (mut out, mut last) = (String::with_capacity(src.len()), 0usize);
    for caps in re.captures_iter(src) {
        let (Some(full), Some(pm)) = (caps.get(0), caps.get(1)) else { continue };
        out.push_str(&src[last..full.start()]); last = full.end();
        let (raw_p, norm) = (pm.as_str().trim(), pm.as_str().trim().trim_start_matches("./"));
        let sfx = format!("/{norm}");
        let found = imports.get(raw_p).map(|v| (raw_p.to_string(), v)).or_else(|| imports.get(norm).map(|v| (norm.to_string(), v)))
            .or_else(|| imports.iter().find(|(k, _)| k.trim_start_matches("./") == norm || k.ends_with(&sfx)).map(|(k, v)| (k.clone(), v)));
        match found {
            Some((key, body)) if seen.insert(key.clone()) => {
                let clean: String = body.lines().filter(|l| { let t = l.trim_start(); !t.starts_with("syntax ") && !t.starts_with("syntax=") && !t.starts_with("package ") }).collect::<Vec<_>>().join("\n");
                out.push('\n'); out.push_str(&resolve_imports_rec(&clean, imports, re, seen, depth + 1)); out.push('\n');
            }
            Some(_) => {}
            None => out.push_str(full.as_str()),
        }
    }
    out.push_str(&src[last..]); out
}

/// Decompresses a gRPC frame payload (`0x00` uncompressed, `0x01` gzip capped at 16 MiB against zip bombs).
pub fn decompress_grpc_frame(flag: u8, payload: &[u8]) -> Result<Vec<u8>, ApiForgeError> {
    match flag {
        0x00 => Ok(payload.to_vec()),
        0x01 => {
            let mut out = Vec::new();
            GzDecoder::new(payload).take((MAX_DECOMPRESSED_BYTES + 1) as u64).read_to_end(&mut out)
                .map_err(|e| ApiForgeError::Http(format!("gRPC gzip decompress failed: {e}")))?;
            if out.len() > MAX_DECOMPRESSED_BYTES { return Err(ApiForgeError::Http("gRPC decompressed frame exceeds 16 MiB limit".into())); }
            Ok(out)
        }
        other => Err(ApiForgeError::Http(format!("unsupported gRPC compression flag: 0x{other:02x}"))),
    }
}
fn prepare_h2_rpc(raw_ep: &str, verify_tls: bool, meta: &[KeyValueItem]) -> Result<(String, reqwest::Client, HeaderMap), ApiForgeError> {
    let ep = raw_ep.trim().trim_end_matches('/');
    let u = url::Url::parse(ep).map_err(|e| ApiForgeError::InvalidUrl(format!("invalid gRPC endpoint: {e}")))?;
    let is_http = match u.scheme() { "http" => true, "https" => false, _ => return Err(ApiForgeError::InvalidUrl("gRPC endpoint must use http:// or https://".into())) };
    let mut b = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).user_agent(concat!("ApiForge/", env!("CARGO_PKG_VERSION")));
    if is_http { b = b.http2_prior_knowledge(); }
    if !verify_tls { b = b.danger_accept_invalid_certs(true); }
    let client = b.build().map_err(|e| ApiForgeError::Http(format!("failed to build gRPC HTTP/2 client: {e}")))?;
    let mut h = HeaderMap::new();
    h.insert(CONTENT_TYPE, HeaderValue::from_static("application/grpc"));
    h.insert(HeaderName::from_static("te"), HeaderValue::from_static("trailers"));
    h.insert(HeaderName::from_static("grpc-accept-encoding"), HeaderValue::from_static("gzip, identity"));
    for item in meta.iter().filter(|m| m.enabled && !m.key.trim().is_empty()) {
        if let (Ok(n), Ok(v)) = (HeaderName::from_bytes(item.key.trim().as_bytes()), HeaderValue::from_str(&item.value)) { h.append(n, v); }
    }
    Ok((ep.into(), client, h))
}
fn percent_decode(raw: &str) -> String {
    let (b, mut out, mut i) = (raw.as_bytes(), Vec::with_capacity(raw.len()), 0);
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() { if let Ok(v) = u8::from_str_radix(&raw[i + 1..i + 3], 16) { out.push(v); i += 3; continue; } }
        out.push(b[i]); i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}
fn http_to_grpc_status(s: u16) -> i32 { match s { 200 => 0, 400 => 13, 401 => 16, 403 => 7, 404 => 12, 429 | 502..=504 => 14, _ => 2 } }
fn apply_trailer_bytes(sl: &[u8], st: &mut Option<i32>, msg: &mut String, mut hdrs: Option<&mut Vec<KeyValueItem>>) {
    for l in String::from_utf8_lossy(sl).lines() {
        if let Some((k, v)) = l.split_once(':') {
            let (key, val) = (k.trim().to_ascii_lowercase(), v.trim().to_string());
            if key == "grpc-status" { if let Ok(c) = val.parse() { *st = Some(c); } } else if key == "grpc-message" { *msg = percent_decode(&val); }
            if let Some(list) = hdrs.as_mut() { list.push(KeyValueItem { value: redact_header_value(&key, &val), key, enabled: true }); }
        }
    }
}
fn write_varint(mut v: u64, out: &mut Vec<u8>) { loop { let b = (v & 0x7f) as u8; v >>= 7; out.push(if v != 0 { b | 0x80 } else { b }); if v == 0 { break; } } }
fn write_ld(field: u32, data: &[u8], out: &mut Vec<u8>) { write_varint((u64::from(field) << 3) | 2, out); write_varint(data.len() as u64, out); out.extend_from_slice(data); }
fn read_varint(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let (mut res, mut sh) = (0u64, 0u32);
    while *pos < buf.len() && sh < 64 { let b = buf[*pos]; *pos += 1; res |= u64::from(b & 0x7f) << sh; if (b & 0x80) == 0 { return Some(res); } sh += 7; }
    None
}
fn walk_wire<'a>(buf: &'a [u8], mut f: impl FnMut(u32, u8, u64, &'a [u8])) {
    let mut pos = 0usize;
    while pos < buf.len() {
        let Some(tag) = read_varint(buf, &mut pos) else { break };
        match ((tag >> 3) as u32, (tag & 7) as u8) {
            (n, 0) => if let Some(v) = read_varint(buf, &mut pos) { f(n, 0, v, &[]); } else { break; },
            (n, 1) if pos.saturating_add(8) <= buf.len() => { f(n, 1, 0, &buf[pos..pos + 8]); pos += 8; }
            (n, 2) => {
                let Some(len) = read_varint(buf, &mut pos).map(|x| x as usize) else { break };
                let Some(end) = pos.checked_add(len).filter(|&e| e <= buf.len()) else { break };
                f(n, 2, 0, &buf[pos..end]); pos = end;
            }
            (n, 5) if pos.saturating_add(4) <= buf.len() => { f(n, 5, 0, &buf[pos..pos + 4]); pos += 4; }
            _ => break,
        }
    }
}
#[derive(Default)]
struct ReflectResp { services: Vec<String>, file_protos: Vec<Vec<u8>>, error: Option<String> }
fn parse_reflection_resp(buf: &[u8]) -> ReflectResp {
    let mut out = ReflectResp::default();
    walk_wire(buf, |fn_, wt, _, sl| match (fn_, wt) {
        (4, 2) => walk_wire(sl, |k, w, _, fd| if k == 1 && w == 2 { out.file_protos.push(fd.to_vec()); }),
        (6, 2) => walk_wire(sl, |k, w, _, s| if k == 1 && w == 2 { walk_wire(s, |a, b, _, n| if a == 1 && b == 2 { out.services.push(String::from_utf8_lossy(n).into_owned()); }); }),
        (7, 2) => walk_wire(sl, |k, w, _, m| if k == 2 && w == 2 { out.error = Some(String::from_utf8_lossy(m).into_owned()); }),
        _ => {}
    });
    out
}
fn proto_scalar_type(tid: u64, tn: &str) -> String {
    match tid {
        1 => "double", 2 => "float", 3 => "int64", 4 => "uint64", 5 => "int32", 6 => "fixed64", 7 => "fixed32", 8 => "bool",
        9 => "string", 12 => "bytes", 13 => "uint32", 15 => "sfixed32", 16 => "sfixed64", 17 => "sint32", 18 => "sint64",
        _ => if tn.is_empty() { "string" } else { tn.trim_start_matches('.') },
    }.into()
}
fn decode_msg_desc(prefix: &str, buf: &[u8], out: &mut Vec<ProtoMessage>) {
    let (mut name, mut fields, mut nested) = (String::new(), Vec::new(), Vec::new());
    walk_wire(buf, |fn_, wt, _, sl| match (fn_, wt) {
        (1, 2) => name = String::from_utf8_lossy(sl).into_owned(),
        (2, 2) => {
            let (mut fnm, mut num, mut lbl, mut tid, mut tnm) = (String::new(), 0u32, 0u64, 0u64, String::new());
            walk_wire(sl, |k, w, v, s| match (k, w) {
                (1, 2) => fnm = String::from_utf8_lossy(s).into(), (3, 0) => num = v as u32,
                (4, 0) => lbl = v, (5, 0) => tid = v, (6, 2) => tnm = String::from_utf8_lossy(s).into(), _ => {}
            });
            if !fnm.is_empty() && num != 0 { fields.push(ProtoField { number: num, name: fnm, field_type: proto_scalar_type(tid, &tnm), repeated: lbl == 3 }); }
        }
        (3, 2) => nested.push(sl), _ => {}
    });
    if name.is_empty() { return; }
    let full = if prefix.is_empty() { name } else { format!("{prefix}.{name}") };
    for sub in nested { decode_msg_desc(&full, sub, out); }
    out.push(ProtoMessage { name: full, fields });
}
pub(crate) fn decode_file_descriptor_proto(buf: &[u8]) -> ProtoSchema {
    let mut schema = ProtoSchema::default();
    walk_wire(buf, |fn_, wt, _, sl| match (fn_, wt) {
        (2, 2) => schema.package = String::from_utf8_lossy(sl).into_owned(),
        (4, 2) => decode_msg_desc("", sl, &mut schema.messages),
        (6, 2) => {
            let (mut sname, mut methods) = (String::new(), Vec::new());
            walk_wire(sl, |k, w, _, ms| match (k, w) {
                (1, 2) => sname = String::from_utf8_lossy(ms).into(),
                (2, 2) => {
                    let (mut mn, mut inp, mut outp, mut cs, mut ss) = (String::new(), String::new(), String::new(), false, false);
                    walk_wire(ms, |mk, mw, mv, mb| match (mk, mw) {
                        (1, 2) => mn = String::from_utf8_lossy(mb).into(), (2, 2) => inp = String::from_utf8_lossy(mb).trim_start_matches('.').into(),
                        (3, 2) => outp = String::from_utf8_lossy(mb).trim_start_matches('.').into(), (5, 0) => cs = mv != 0, (6, 0) => ss = mv != 0, _ => {}
                    });
                    if !mn.is_empty() { methods.push(ProtoMethod { name: mn, input_type: inp, output_type: outp, client_streaming: cs, server_streaming: ss }); }
                }
                _ => {}
            });
            if !sname.is_empty() { schema.services.push(ProtoService { name: sname, methods }); }
        }
        _ => {}
    });
    schema
}
async fn send_reflect(c: &reqwest::Client, url: &str, hdrs: &HeaderMap, to: Duration, body: &[u8]) -> Result<(i32, Vec<Vec<u8>>), ApiForgeError> {
    let mut res = c.post(url).headers(hdrs.clone()).timeout(to).body(encode_grpc_frame(body)).send().await.map_err(|e| ApiForgeError::Http(format!("gRPC reflection failed: {e}")))?;
    let mut st = res.headers().get("grpc-status").and_then(|v| v.to_str().ok()).and_then(|s| s.trim().parse::<i32>().ok());
    let (hs, mut raw, mut msg) = (res.status().as_u16(), Vec::new(), String::new());
    while let Some(ch) = res.chunk().await.map_err(|e| ApiForgeError::Http(format!("reflection read failed: {e}")))? {
        if raw.len().saturating_add(ch.len()) > MAX_RESPONSE_BODY_BYTES { break; }
        raw.extend_from_slice(&ch);
    }
    let (mut pos, mut frames) = (0usize, Vec::new());
    while pos + 5 <= raw.len() {
        let (flag, len) = (raw[pos], u32::from_be_bytes([raw[pos + 1], raw[pos + 2], raw[pos + 3], raw[pos + 4]]) as usize);
        pos += 5;
        if pos.saturating_add(len) > raw.len() { break; }
        let sl = &raw[pos..pos + len]; pos += len;
        if (flag & 0x80) != 0 { apply_trailer_bytes(sl, &mut st, &mut msg, None); } else { frames.push(decompress_grpc_frame(flag, sl)?); }
    }
    Ok((st.unwrap_or_else(|| http_to_grpc_status(hs)), frames))
}

/// Queries gRPC Server Reflection (`v1`, fallback `v1alpha`) and decodes `FileDescriptorProto` into `ProtoSchema`.
pub async fn grpc_reflect_services(req: GrpcReflectRequest) -> Result<ProtoSchema, ApiForgeError> {
    let (ep, client, hdrs) = prepare_h2_rpc(&req.endpoint, req.verify_tls, &req.metadata)?;
    let to = clamped_timeout(req.timeout_ms);
    let mut list_req = Vec::new(); write_ld(7, b"", &mut list_req);
    let (mut path, (st, mut frames)) = (REFLECT_V1, send_reflect(&client, &format!("{ep}{REFLECT_V1}"), &hdrs, to, &list_req).await?);
    if st == 12 || frames.is_empty() {
        path = REFLECT_V1A;
        let (st2, f2) = send_reflect(&client, &format!("{ep}{REFLECT_V1A}"), &hdrs, to, &list_req).await?;
        if st2 != 0 && f2.is_empty() { return Err(ApiForgeError::Http(format!("gRPC reflection unavailable (status {st2})"))); }
        frames = f2;
    }
    let mut names = Vec::new();
    for f in &frames {
        let parsed = parse_reflection_resp(f);
        if let Some(m) = parsed.error { return Err(ApiForgeError::Http(format!("gRPC reflection error: {m}"))); }
        names.extend(parsed.services);
    }
    let (mut merged, mut seen_s, mut seen_m) = (ProtoSchema::default(), HashSet::new(), HashSet::new());
    for sym in names.iter().filter(|s| !s.starts_with("grpc.reflection.")) {
        let mut sym_req = Vec::new(); write_ld(4, sym.as_bytes(), &mut sym_req);
        let Ok((_, rframes)) = send_reflect(&client, &format!("{ep}{path}"), &hdrs, to, &sym_req).await else { continue };
        for fd in rframes.iter().flat_map(|rf| parse_reflection_resp(rf).file_protos) {
            let part = decode_file_descriptor_proto(&fd);
            if merged.package.is_empty() && !part.package.is_empty() { merged.package = part.package; }
            for svc in part.services { if seen_s.insert(svc.name.clone()) { merged.services.push(svc); } }
            for msg in part.messages { if seen_m.insert(msg.name.clone()) { merged.messages.push(msg); } }
        }
    }
    Ok(merged)
}

/// Invokes a streaming gRPC RPC over HTTP/2, emitting decoded frames live via `on_frame`.
pub async fn invoke_grpc_stream<F>(req: GrpcStreamRequest, on_frame: F) -> Result<GrpcInvokeResponse, ApiForgeError>
where F: Fn(GrpcStreamFrame) + Send + Sync + 'static {
    let (ep, client, hdrs) = prepare_h2_rpc(&req.endpoint, req.verify_tls, &req.metadata)?;
    let (svc, meth) = (req.service_name.trim(), req.method_name.trim());
    if svc.is_empty() || meth.is_empty() { return Err(ApiForgeError::InvalidInput("serviceName and methodName are required".into())); }
    let schema = parse_proto_schema(&resolve_proto_imports(&req.proto_source, &req.proto_imports));
    let full_svc = if !schema.package.is_empty() && !svc.contains('.') { format!("{}.{svc}", schema.package) } else { svc.into() };
    let matched = schema.services.iter().find(|s| s.name == svc || s.name == svc.rsplit('.').next().unwrap_or(svc)).and_then(|s| s.methods.iter().find(|m| m.name == meth));
    let mut body = Vec::new();
    for raw in &req.messages_json {
        let val: Value = serde_json::from_str(if raw.trim().is_empty() { "{}" } else { raw.trim() }).map_err(|e| ApiForgeError::InvalidInput(format!("invalid stream JSON: {e}")))?;
        let wire = match matched { Some(m) => encode_json_to_proto(&schema, &m.input_type, &val)?, None => Vec::new() };
        body.extend_from_slice(&encode_grpc_frame(&wire));
    }
    let started = Instant::now();
    let mut res = client.post(format!("{ep}/{full_svc}/{meth}")).headers(hdrs).timeout(clamped_timeout(req.timeout_ms)).body(body).send().await.map_err(|e| ApiForgeError::Http(format!("gRPC stream request failed: {e}")))?;
    let http_status = res.status().as_u16();
    let mut grpc_status = res.headers().get("grpc-status").and_then(|v| v.to_str().ok()).and_then(|s| s.trim().parse().ok());
    let mut grpc_message = res.headers().get("grpc-message").and_then(|v| v.to_str().ok()).map(percent_decode).unwrap_or_default();
    let mut response_headers: Vec<KeyValueItem> = res.headers().iter().map(|(k, v)| {
        let (key, val) = (k.as_str().to_string(), v.to_str().unwrap_or("").to_string());
        KeyValueItem { value: redact_header_value(&key, &val), key, enabled: true }
    }).collect();
    let (sc_opt, out_ty) = ((!schema.messages.is_empty()).then_some(&schema), matched.map(|m| m.output_type.as_str()));
    let (mut pend, mut sample, mut vals, mut size_bytes, mut idx) = (Vec::new(), Vec::new(), Vec::new(), 0usize, 0usize);
    while let Some(ch) = res.chunk().await.map_err(|e| ApiForgeError::Http(format!("gRPC stream read failed: {e}")))? {
        if size_bytes.saturating_add(ch.len()) > MAX_RESPONSE_BODY_BYTES { break; }
        size_bytes += ch.len();
        if sample.len() < MAX_RAW_HEX_BYTES { sample.extend_from_slice(&ch[..(MAX_RAW_HEX_BYTES - sample.len()).min(ch.len())]); }
        pend.extend_from_slice(&ch);
        while pend.len() >= 5 {
            let (flag, len) = (pend[0], u32::from_be_bytes([pend[1], pend[2], pend[3], pend[4]]) as usize);
            if len > MAX_RESPONSE_BODY_BYTES { return Err(ApiForgeError::Http("gRPC stream frame exceeds size limit".into())); }
            if pend.len() < 5usize.saturating_add(len) { break; }
            let frame: Vec<u8> = pend.drain(..5 + len).collect();
            if (flag & 0x80) != 0 { apply_trailer_bytes(&frame[5..], &mut grpc_status, &mut grpc_message, Some(&mut response_headers)); } else {
                let msg = decompress_grpc_frame(flag, &frame[5..])?;
                let dec = if msg.is_empty() { Value::Object(Default::default()) } else { decode_proto_to_json(&msg, sc_opt, out_ty) };
                on_frame(GrpcStreamFrame { index: idx, payload_json: serde_json::to_string(&dec).unwrap_or_else(|_| "{}".into()), size_bytes: msg.len(), timestamp_ms: now_ms() });
                idx += 1; vals.push(dec);
            }
        }
    }
    let response_json = match vals.len() { 0 => "[]".into(), 1 => serde_json::to_string_pretty(&vals[0]).unwrap_or_else(|_| "{}".into()), _ => serde_json::to_string_pretty(&Value::Array(vals)).unwrap_or_else(|_| "[]".into()) };
    Ok(GrpcInvokeResponse { grpc_status: grpc_status.unwrap_or_else(|| http_to_grpc_status(http_status)), grpc_message, http_status, duration_ms: started.elapsed().as_millis() as u64, size_bytes, response_json, response_headers, raw_hex: hex_lower(&sample) })
}
#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};
    use std::io::Write;
    #[test]
    fn resolves_proto_imports_deduplicating_and_preventing_cycles() {
        let imports = HashMap::from([
            ("common/meta.proto".into(), "syntax = \"proto3\";\npackage common;\nimport \"common/cycle.proto\";\nmessage Meta { string id = 1; }".into()),
            ("common/cycle.proto".into(), "import \"common/meta.proto\";\nmessage Tag { string k = 1; }".into()),
        ]);
        let merged = resolve_proto_imports("syntax = \"proto3\";\npackage app.v1;\nimport \"common/meta.proto\";\nimport \"common/meta.proto\";\nmessage Req { Meta m = 1; Tag t = 2; }", &imports);
        let schema = parse_proto_schema(&merged);
        assert_eq!((schema.package.as_str(), merged.matches("message Meta").count()), ("app.v1", 1));
        assert!(schema.find_message("Meta").is_some() && schema.find_message("Tag").is_some());
    }
    #[test]
    fn decompresses_uncompressed_and_gzip_grpc_frames() {
        let raw = b"hello grpc compressed payload";
        assert_eq!(decompress_grpc_frame(0x00, raw).unwrap(), raw);
        let mut enc = GzEncoder::new(Vec::new(), Compression::default()); enc.write_all(raw).unwrap();
        assert_eq!(decompress_grpc_frame(0x01, &enc.finish().unwrap()).unwrap(), raw);
        assert!(decompress_grpc_frame(0x02, raw).is_err());
    }
    #[test]
    fn decodes_file_descriptor_proto_into_proto_schema() {
        let (mut field, mut msg, mut method, mut svc, mut fd) = (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        write_ld(1, b"title", &mut field); write_varint(3 << 3, &mut field); write_varint(1, &mut field);
        write_varint(4 << 3, &mut field); write_varint(3, &mut field); write_varint(5 << 3, &mut field); write_varint(9, &mut field);
        write_ld(1, b"Book", &mut msg); write_ld(2, &field, &mut msg);
        write_ld(1, b"Watch", &mut method); write_ld(2, b".lib.Book", &mut method); write_ld(3, b".lib.Book", &mut method);
        write_varint(6 << 3, &mut method); write_varint(1, &mut method); write_ld(1, b"BookSvc", &mut svc); write_ld(2, &method, &mut svc);
        write_ld(2, b"lib", &mut fd); write_ld(4, &msg, &mut fd); write_ld(6, &svc, &mut fd);
        let schema = decode_file_descriptor_proto(&fd);
        assert_eq!((schema.package.as_str(), schema.services[0].name.as_str()), ("lib", "BookSvc"));
        assert!(schema.services[0].methods[0].server_streaming && !schema.services[0].methods[0].client_streaming);
        assert_eq!(schema.messages[0].fields[0], ProtoField { number: 1, name: "title".into(), field_type: "string".into(), repeated: true });
    }
}
