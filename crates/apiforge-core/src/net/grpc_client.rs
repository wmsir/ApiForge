use std::time::Instant;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ApiForgeError;
use crate::models::KeyValueItem;
use crate::net::aws_sigv4::hex_lower;
use crate::net::http_client::{
    clamped_timeout, read_response_body_capped, shared_client_with_tls, MAX_RESPONSE_BODY_BYTES,
};
use crate::net::proto_codec::{
    decode_proto_to_json, encode_json_to_proto, parse_proto_schema, ProtoSchema,
};
use crate::net::redact::redact_header_value;

fn default_timeout_ms() -> u64 { 30_000 }
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcInvokeRequest {
    pub endpoint: String,
    #[serde(default)]
    pub proto_source: String,
    pub service_name: String,
    pub method_name: String,
    #[serde(default)]
    pub request_json: String,
    #[serde(default)]
    pub metadata: Vec<KeyValueItem>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
    #[serde(default)]
    pub client_cert_path: String,
    #[serde(default)]
    pub client_key_path: String,
    #[serde(default)]
    pub ca_cert_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrpcInvokeResponse {
    pub grpc_status: i32,
    pub grpc_message: String,
    pub http_status: u16,
    pub duration_ms: u64,
    pub size_bytes: usize,
    pub response_json: String,
    pub response_headers: Vec<KeyValueItem>,
    pub raw_hex: String,
}

pub fn parse_proto(proto_source: &str) -> ProtoSchema {
    parse_proto_schema(proto_source)
}

/// Wraps protobuf payload bytes into a 5-byte gRPC length-prefixed frame `[0, len_be_4]`.
pub fn encode_grpc_frame(payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(5 + payload.len());
    frame.push(0u8);
    frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    frame.extend_from_slice(payload);
    frame
}

/// Decodes gRPC 5-byte data frames and optional `0x80` embedded trailer frames.
pub fn decode_grpc_frame(raw: &[u8]) -> Result<(Vec<u8>, Vec<KeyValueItem>), ApiForgeError> {
    if raw.is_empty() { return Ok((Vec::new(), Vec::new())); }
    let (mut pos, mut payload, mut trailers) = (0usize, Vec::new(), Vec::new());
    while pos < raw.len() {
        if pos + 5 > raw.len() {
            return Err(ApiForgeError::Http(format!("truncated gRPC frame header at offset {pos}")));
        }
        let flag = raw[pos];
        let len = u32::from_be_bytes([raw[pos + 1], raw[pos + 2], raw[pos + 3], raw[pos + 4]]) as usize;
        pos += 5;
        if pos.saturating_add(len) > raw.len() {
            return Err(ApiForgeError::Http(format!("truncated gRPC frame body: expected {len}, got {}", raw.len() - pos)));
        }
        let slice = &raw[pos..pos + len];
        pos += len;
        if (flag & 0x80) != 0 {
            for line in String::from_utf8_lossy(slice).lines() {
                if let Some((k, v)) = line.split_once(':') {
                    trailers.push(KeyValueItem { key: k.trim().to_ascii_lowercase(), value: v.trim().into(), enabled: true });
                }
            }
        } else if (flag & 0x01) != 0 {
            let decompressed = crate::net::grpc_advanced::decompress_grpc_frame(flag, slice)?;
            payload.extend_from_slice(&decompressed);
        } else {
            payload.extend_from_slice(slice);
        }
    }
    Ok((payload, trailers))
}

fn percent_decode_msg(raw: &str) -> String {
    let (bytes, mut out, mut i) = (raw.as_bytes(), Vec::with_capacity(raw.len()), 0);
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(val) = u8::from_str_radix(&raw[i + 1..i + 3], 16) {
                out.push(val); i += 3; continue;
            }
        }
        out.push(bytes[i]); i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn http_to_grpc_status(http_status: u16) -> i32 {
    match http_status { 200 => 0, 400 => 13, 401 => 16, 403 => 7, 404 => 12, 429 | 502 | 503 | 504 => 14, _ => 2 }
}

pub async fn invoke_grpc_unary(req: GrpcInvokeRequest) -> Result<GrpcInvokeResponse, ApiForgeError> {
    let endpoint = req.endpoint.trim().trim_end_matches('/');
    let parsed = url::Url::parse(endpoint)
        .map_err(|e| ApiForgeError::InvalidUrl(format!("invalid gRPC endpoint: {e}")))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiForgeError::InvalidUrl("gRPC endpoint must use http:// or https://".into()));
    }
    let (service, method) = (req.service_name.trim(), req.method_name.trim());
    if service.is_empty() || method.is_empty() {
        return Err(ApiForgeError::InvalidInput("serviceName and methodName are required".into()));
    }

    let schema = parse_proto_schema(&req.proto_source);
    let full_service = if !schema.package.is_empty() && !service.contains('.') {
        format!("{}.{service}", schema.package)
    } else { service.to_string() };
    let short_service = service.rsplit('.').next().unwrap_or(service);
    let matched = schema.services.iter()
        .find(|s| s.name == service || s.name == short_service)
        .and_then(|s| s.methods.iter().find(|m| m.name == method));

    let json_text = if req.request_json.trim().is_empty() { "{}" } else { req.request_json.trim() };
    let json_val: Value = serde_json::from_str(json_text)
        .map_err(|e| ApiForgeError::InvalidInput(format!("invalid request JSON: {e}")))?;
    let proto_bytes = match matched {
        Some(m) => encode_json_to_proto(&schema, &m.input_type, &json_val)?,
        None => Vec::new(),
    };

    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/grpc"));
    headers.insert(HeaderName::from_static("te"), HeaderValue::from_static("trailers"));
    headers.insert(HeaderName::from_static("grpc-accept-encoding"), HeaderValue::from_static("identity"));
    for item in req.metadata.iter().filter(|m| m.enabled && !m.key.trim().is_empty()) {
        if let (Ok(name), Ok(val)) = (HeaderName::from_bytes(item.key.trim().as_bytes()), HeaderValue::from_str(&item.value)) {
            headers.append(name, val);
        }
    }

    let target_url = format!("{endpoint}/{full_service}/{method}");
    let has_custom_tls = !req.client_cert_path.trim().is_empty()
        || !req.client_key_path.trim().is_empty()
        || !req.ca_cert_path.trim().is_empty();
    let custom_client = if has_custom_tls {
        let tls_cfg = crate::net::grpc_bidi::build_grpc_tls_config(
            req.verify_tls, &req.ca_cert_path, &req.client_cert_path, &req.client_key_path,
            &[b"h2".as_slice(), b"http/1.1".as_slice()],
        )?;
        Some(
            reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .user_agent(concat!("ApiForge/", env!("CARGO_PKG_VERSION")))
                .use_preconfigured_tls((*tls_cfg).clone())
                .build()
                .map_err(|e| ApiForgeError::Http(format!("failed to create gRPC mTLS client: {e}")))?,
        )
    } else {
        None
    };
    let client = match custom_client.as_ref() {
        Some(c) => c,
        None => shared_client_with_tls(false, req.verify_tls)?,
    };
    let started = Instant::now();
    let response = client
        .post(&target_url)
        .headers(headers)
        .timeout(clamped_timeout(req.timeout_ms))
        .body(encode_grpc_frame(&proto_bytes))
        .send()
        .await
        .map_err(|e| ApiForgeError::Http(format!("gRPC request failed: {e}")))?;

    let http_status = response.status().as_u16();
    let mut raw_grpc_status = response.headers().get("grpc-status")
        .and_then(|v| v.to_str().ok()).and_then(|s| s.trim().parse::<i32>().ok());
    let mut raw_grpc_message = response.headers().get("grpc-message")
        .and_then(|v| v.to_str().ok()).map(percent_decode_msg).unwrap_or_default();

    let mut response_headers: Vec<KeyValueItem> = response.headers().iter().map(|(k, v)| {
        let (key, val) = (k.as_str().to_string(), v.to_str().unwrap_or("").to_string());
        KeyValueItem { value: redact_header_value(&key, &val), key, enabled: true }
    }).collect();

    let (body_bytes, _) = read_response_body_capped(response, MAX_RESPONSE_BODY_BYTES).await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let size_bytes = body_bytes.len();
    let raw_hex = hex_lower(&body_bytes);

    let (decoded_msg, trailers) = decode_grpc_frame(&body_bytes).unwrap_or((body_bytes, Vec::new()));
    for tr in trailers {
        if tr.key == "grpc-status" { if let Ok(c) = tr.value.parse::<i32>() { raw_grpc_status = Some(c); } }
        else if tr.key == "grpc-message" { raw_grpc_message = percent_decode_msg(&tr.value); }
        response_headers.push(KeyValueItem { value: redact_header_value(&tr.key, &tr.value), key: tr.key, enabled: true });
    }

    let grpc_status = raw_grpc_status.unwrap_or_else(|| http_to_grpc_status(http_status));
    let output_type = matched.map(|m| m.output_type.as_str());
    let decoded_val = if decoded_msg.is_empty() {
        Value::Object(serde_json::Map::new())
    } else {
        decode_proto_to_json(&decoded_msg, (!schema.messages.is_empty()).then_some(&schema), output_type)
    };
    let response_json = serde_json::to_string_pretty(&decoded_val).unwrap_or_else(|_| "{}".into());

    Ok(GrpcInvokeResponse {
        grpc_status, grpc_message: raw_grpc_message, http_status,
        duration_ms, size_bytes, response_json, response_headers, raw_hex,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn encodes_and_decodes_grpc_frame_and_trailers() {
        let payload = b"\x0a\x05hello";
        let mut framed = encode_grpc_frame(payload);
        assert_eq!(&framed[..5], &[0, 0, 0, 0, 7]);
        let trailer = b"grpc-status: 0\r\ngrpc-message: ok\r\n";
        framed.push(0x80);
        framed.extend_from_slice(&(trailer.len() as u32).to_be_bytes());
        framed.extend_from_slice(trailer);
        let (msg, tr) = decode_grpc_frame(&framed).expect("decode");
        assert_eq!(msg, payload);
        assert_eq!(tr[0].key, "grpc-status");
        assert!(decode_grpc_frame(&[0, 0, 0, 0, 10, 1, 2]).is_err());
        assert!(decode_grpc_frame(&[1, 0, 0, 0, 1, 0xaa]).is_err());
    }

    #[tokio::test]
    async fn invokes_unary_rpc_over_loopback() {
        let proto = "package echo; service Echo { rpc Say(Req) returns (Resp); } message Req { string msg = 1; } message Resp { string reply = 1; }";
        let resp_proto = encode_json_to_proto(&parse_proto(proto), "Resp", &serde_json::json!({"reply": "world"})).expect("enc");
        let resp_frame = encode_grpc_frame(&resp_proto);
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let srv = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = sock.read(&mut buf).await;
                let head = format!("HTTP/1.1 200 OK\r\ncontent-type: application/grpc\r\ngrpc-status: 0\r\ngrpc-message: OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", resp_frame.len());
                let _ = sock.write_all(head.as_bytes()).await;
                let _ = sock.write_all(&resp_frame).await;
            }
        });
        let out = invoke_grpc_unary(GrpcInvokeRequest {
            endpoint: format!("http://{addr}"), proto_source: proto.into(), service_name: "Echo".into(),
            method_name: "Say".into(), request_json: r#"{"msg":"hi"}"#.into(), metadata: vec![], timeout_ms: 5000, verify_tls: true,
            client_cert_path: String::new(), client_key_path: String::new(), ca_cert_path: String::new(),
        }).await.expect("invoke");
        assert_eq!(out.grpc_status, 0);
        assert!(out.response_json.contains("world"));
        let _ = srv.await;

        let dir = tempfile::tempdir().expect("tmp");
        let generated = rcgen::generate_simple_self_signed(vec!["localhost".into()]).expect("rcgen");
        let (cp, kp) = (dir.path().join("cli.pem"), dir.path().join("cli-key.pem"));
        std::fs::write(&cp, generated.cert.pem()).expect("cert");
        std::fs::write(&kp, generated.key_pair.serialize_pem()).expect("key");
        let bad_mtls = invoke_grpc_unary(GrpcInvokeRequest {
            endpoint: "https://127.0.0.1:1".into(), proto_source: String::new(), service_name: "Echo".into(),
            method_name: "Say".into(), request_json: "{}".into(), metadata: vec![], timeout_ms: 500, verify_tls: true,
            client_cert_path: cp.display().to_string(), client_key_path: String::new(), ca_cert_path: String::new(),
        }).await;
        assert!(bad_mtls.is_err());
        let tls_ok = crate::net::grpc_bidi::build_grpc_tls_config(true, &cp.display().to_string(), &cp.display().to_string(), &kp.display().to_string(), &[b"h2".as_slice(), b"http/1.1".as_slice()]).expect("mtls");
        assert!(reqwest::Client::builder().use_preconfigured_tls((*tls_ok).clone()).build().is_ok());
    }
}
