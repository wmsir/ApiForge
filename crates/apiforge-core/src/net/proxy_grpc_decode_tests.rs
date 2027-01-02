use std::io::Write;

use flate2::write::{DeflateEncoder, GzEncoder, ZlibEncoder};
use flate2::Compression;
use serde_json::json;

use super::*;
use crate::net::proto_codec::{b64_enc, encode_json_to_proto, parse_proto_schema, write_varint};

fn lpm_frame(flag: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(5 + payload.len());
    out.push(flag);
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(payload);
    out
}

fn build_all_wire_types_message() -> Vec<u8> {
    let mut nested = Vec::new();
    write_varint((1 << 3) | 2, &mut nested);
    write_varint(2, &mut nested);
    nested.extend_from_slice(b"ok");

    let mut msg = Vec::new();
    // field 1: varint 42
    write_varint(1 << 3, &mut msg);
    write_varint(42, &mut msg);
    // field 2: fixed64 1000
    write_varint((2 << 3) | 1, &mut msg);
    msg.extend_from_slice(&1000u64.to_le_bytes());
    // field 3: length-delimited UTF-8 string "hello"
    write_varint((3 << 3) | 2, &mut msg);
    write_varint(5, &mut msg);
    msg.extend_from_slice(b"hello");
    // field 4: fixed32 7
    write_varint((4 << 3) | 5, &mut msg);
    msg.extend_from_slice(&7u32.to_le_bytes());
    // field 5: length-delimited nested message
    write_varint((5 << 3) | 2, &mut msg);
    write_varint(nested.len() as u64, &mut msg);
    msg.extend_from_slice(&nested);
    msg
}

#[test]
fn decodes_schemaless_lpm_frame_across_all_wire_types() {
    let payload = build_all_wire_types_message();
    let framed = lpm_frame(0x00, &payload);
    let res = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&framed),
        content_encoding: None,
        proto_source: None,
        message_type: None,
    })
    .expect("decode");

    assert!(res.ok);
    assert!(!res.compressed);
    assert_eq!(res.frame_count, 1);
    assert_eq!(res.total_bytes, framed.len());
    assert_eq!(res.decoded_messages[0]["field_1"], json!(42));
    assert_eq!(res.decoded_messages[0]["field_2"], json!(1000));
    assert_eq!(res.decoded_messages[0]["field_3"], json!("hello"));
    assert_eq!(res.decoded_messages[0]["field_4"], json!(7));
    assert_eq!(res.decoded_messages[0]["field_5"]["field_1"], json!("ok"));
    assert!(res.pretty_json.contains("\"field_3\": \"hello\""));
}

#[test]
fn maps_proto_field_names_with_explicit_and_auto_selected_message() {
    let proto = r#"
        syntax = "proto3";
        package order.v1;
        message Other { string unused = 99; }
        message OrderResp {
            int64 order_id = 1;
            string customer = 2;
            bool paid = 3;
        }
    "#;
    let schema = parse_proto_schema(proto);
    let wire = encode_json_to_proto(
        &schema,
        "OrderResp",
        &json!({ "order_id": 7788, "customer": "Alice", "paid": true }),
    )
    .expect("encode");
    let framed = lpm_frame(0x00, &wire);

    let explicit = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&framed),
        content_encoding: None,
        proto_source: Some(proto.into()),
        message_type: Some("OrderResp".into()),
    })
    .expect("explicit decode");
    assert!(explicit.ok);
    assert_eq!(explicit.decoded_messages[0]["order_id"], json!(7788));
    assert_eq!(explicit.decoded_messages[0]["customer"], json!("Alice"));
    assert_eq!(explicit.decoded_messages[0]["paid"], json!(true));

    let auto = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&framed),
        content_encoding: None,
        proto_source: Some(proto.into()),
        message_type: None,
    })
    .expect("auto decode");
    assert!(auto.ok);
    assert_eq!(auto.decoded_messages[0]["customer"], json!("Alice"));
}

#[test]
fn decompresses_gzip_deflate_and_outer_http_gzip_frames() {
    let payload = build_all_wire_types_message();

    // 1) gRPC LPM gzip compressed frame (flag = 0x01)
    let mut gz = GzEncoder::new(Vec::new(), Compression::default());
    gz.write_all(&payload).expect("gz write");
    let gz_frame = lpm_frame(0x01, &gz.finish().expect("gz finish"));
    let res_gz = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&gz_frame),
        content_encoding: Some("gzip".into()),
        proto_source: None,
        message_type: None,
    })
    .expect("gzip decode");
    assert!(res_gz.ok);
    assert!(res_gz.compressed);
    assert_eq!(res_gz.decoded_messages[0]["field_3"], json!("hello"));

    // 2) gRPC LPM zlib deflate compressed frame
    let mut zl = ZlibEncoder::new(Vec::new(), Compression::default());
    zl.write_all(&payload).expect("zl write");
    let zl_frame = lpm_frame(0x01, &zl.finish().expect("zl finish"));
    let res_zl = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&zl_frame),
        content_encoding: Some("deflate".into()),
        proto_source: None,
        message_type: None,
    })
    .expect("zlib decode");
    assert!(res_zl.ok);
    assert!(res_zl.compressed);
    assert_eq!(res_zl.decoded_messages[0]["field_1"], json!(42));

    // 3) gRPC LPM raw deflate compressed frame
    let mut raw_df = DeflateEncoder::new(Vec::new(), Compression::default());
    raw_df.write_all(&payload).expect("df write");
    let df_frame = lpm_frame(0x01, &raw_df.finish().expect("df finish"));
    let res_df = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&df_frame),
        content_encoding: Some("deflate".into()),
        proto_source: None,
        message_type: None,
    })
    .expect("raw deflate decode");
    assert!(res_df.ok);
    assert!(res_df.compressed);
    assert_eq!(res_df.decoded_messages[0]["field_4"], json!(7));

    // 4) Outer HTTP-level gzip wrapping an uncompressed LPM frame
    let plain_lpm = lpm_frame(0x00, &payload);
    let mut outer_gz = GzEncoder::new(Vec::new(), Compression::default());
    outer_gz.write_all(&plain_lpm).expect("outer gz");
    let res_outer = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&outer_gz.finish().expect("outer finish")),
        content_encoding: Some("gzip".into()),
        proto_source: None,
        message_type: None,
    })
    .expect("outer gz decode");
    assert!(res_outer.ok);
    assert!(res_outer.compressed);
    assert_eq!(res_outer.frame_count, 1);
}

#[test]
fn decodes_multi_frame_stream_trailers_raw_fallback_and_rejects_bad_input() {
    let p1 = build_all_wire_types_message();
    let mut combined = lpm_frame(0x00, &p1);
    combined.extend_from_slice(&lpm_frame(0x00, &p1));
    combined.extend_from_slice(&lpm_frame(0x80, b"grpc-status: 0\r\n"));

    let stream_res = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&combined),
        content_encoding: None,
        proto_source: None,
        message_type: None,
    })
    .expect("stream decode");
    assert!(stream_res.ok);
    assert_eq!(stream_res.frame_count, 2);
    assert!(stream_res.pretty_json.starts_with('['));
    assert!(stream_res.warnings.iter().any(|w| w.contains("grpc-status")));

    // Raw protobuf fallback without 5-byte LPM header
    let raw_res = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&p1),
        content_encoding: None,
        proto_source: None,
        message_type: None,
    })
    .expect("raw fallback");
    assert!(raw_res.ok);
    assert_eq!(raw_res.frame_count, 1);
    assert!(!raw_res.warnings.is_empty());

    // Invalid base64 returns Err
    assert!(decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: "not!valid@base64".into(),
        content_encoding: None,
        proto_source: None,
        message_type: None,
    })
    .is_err());

    // Truncated LPM frame returns ok=false with error message
    let trunc = [0x00u8, 0x00, 0x00, 0x00, 0x20, 0x08, 0x01];
    let trunc_res = decode_captured_grpc_body(GrpcCaptureDecodeRequest {
        body_base64: b64_enc(&trunc),
        content_encoding: None,
        proto_source: None,
        message_type: None,
    })
    .expect("truncated result");
    assert!(!trunc_res.ok);
    assert!(trunc_res.error.is_some());
}
