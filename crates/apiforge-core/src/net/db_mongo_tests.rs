use std::sync::Arc;
use std::time::{Duration, Instant};

use rustls_pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsAcceptor;

use super::{decode_bson_doc, encode_bson_map, execute_mongodb_cmd, extract_sasl_text, parse_mongo_target, scram_sha256_client_final};
use crate::net::db_client::DbQueryRequest;

fn mk_req(host: &str, port: u16, user: &str, pass: &str, tls: bool) -> DbQueryRequest {
    DbQueryRequest { engine: "mongodb".into(), host: host.into(), port, username: user.into(), password: pass.into(), database: "app".into(), command: r#"{"ping":1}"#.into(), timeout_ms: 3000, use_tls: tls, verify_tls: false, ssh_tunnel_id: String::new() }
}

fn op_msg_reply(req_id: i32, bson: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(21 + bson.len());
    for n in [(21 + bson.len()) as i32, req_id + 10, req_id, 2013, 0] { out.extend_from_slice(&n.to_le_bytes()); }
    out.push(0); out.extend_from_slice(bson); out
}

fn sasl_reply_bson(done: bool, payload: &str) -> Vec<u8> {
    let mut b = vec![0u8; 4];
    b.push(0x10); b.extend_from_slice(b"conversationId\0"); b.extend_from_slice(&7i32.to_le_bytes());
    b.push(0x08); b.extend_from_slice(b"done\0"); b.push(u8::from(done));
    b.push(0x01); b.extend_from_slice(b"ok\0"); b.extend_from_slice(&1.0f64.to_le_bytes());
    b.push(0x05); b.extend_from_slice(b"payload\0"); b.extend_from_slice(&(payload.len() as i32).to_le_bytes()); b.push(0); b.extend_from_slice(payload.as_bytes());
    b.push(0); let l = (b.len() as i32).to_le_bytes(); b[..4].copy_from_slice(&l); b
}

#[test]
fn parses_mongo_and_srv_uris_and_rfc7677_scram() {
    let t = parse_mongo_target(&mk_req("mongodb+srv://adm:p%40ss+1@cluster.local/orders?authSource=admin", 27017, "", "", false), 27017).expect("srv");
    assert!(t.is_srv && t.use_tls && t.host == "cluster.local" && t.username == "adm" && t.password == "p@ss+1" && t.database == "orders" && t.auth_source == "admin");
    let t2 = parse_mongo_target(&mk_req("mongodb://h1:27018,h2:27019/mydb?tls=false", 27017, "", "", false), 27017).expect("seed");
    assert!(!t2.is_srv && !t2.use_tls && t2.host == "h1" && t2.port == 27018 && t2.database == "mydb");
    let (cf, sig) = scram_sha256_client_final("pencil", "rOprNGfwEbeRWgbNEkqO", "n=user,r=rOprNGfwEbeRWgbNEkqO", "r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096").expect("scram");
    assert!(cf.ends_with(",p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=") && sig == "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=");
}

async fn read_tls_doc(s: &mut tokio_rustls::server::TlsStream<TcpStream>) -> (i32, Value) {
    let mut h = [0u8; 16]; s.read_exact(&mut h).await.expect("h");
    let len = i32::from_le_bytes([h[0], h[1], h[2], h[3]]) as usize;
    let rid = i32::from_le_bytes([h[4], h[5], h[6], h[7]]);
    let mut b = vec![0u8; len - 16]; s.read_exact(&mut b).await.expect("b");
    let mut p = 5; (rid, decode_bson_doc(&b, &mut p, 0).expect("doc"))
}

#[tokio::test]
async fn authenticates_scram_sha256_over_tls_loopback() {
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".into()]).expect("rcgen");
    #[allow(deprecated)]
    let sc = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12]).expect("v").with_no_client_auth()
        .with_single_cert(vec![CertificateDer::from(cert.cert.der().to_vec())], PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(cert.key_pair.serialize_der()))).expect("c");
    let acc = TlsAcceptor::from(Arc::new(sc));
    let srv = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let port = srv.local_addr().expect("addr").port();
    tokio::spawn(async move {
        let (tcp, _) = srv.accept().await.expect("acc");
        let mut s = acc.accept(tcp).await.expect("tls");
        let (r1, d1) = read_tls_doc(&mut s).await;
        let cf = extract_sasl_text(&d1).expect("cf");
        let bare = cf.strip_prefix("n,,").expect("bare");
        let cn = bare.split(',').find_map(|x| x.strip_prefix("r=")).expect("cn");
        let sf = format!("r={cn}srvnonce,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096");
        let (_, exp_sig) = scram_sha256_client_final("secret", cn, bare, &sf).expect("srv scram");
        s.write_all(&op_msg_reply(r1, &sasl_reply_bson(false, &sf))).await.expect("w1");
        let (r2, _) = read_tls_doc(&mut s).await;
        s.write_all(&op_msg_reply(r2, &sasl_reply_bson(true, &format!("v={exp_sig}")))).await.expect("w2");
        let (r3, d3) = read_tls_doc(&mut s).await; assert_eq!(d3["ping"], json!(1));
        let mut rep = Map::new(); rep.insert("ok".into(), json!(1.0)); rep.insert("version".into(), json!("7.0"));
        s.write_all(&op_msg_reply(r3, &encode_bson_map(&rep, 0).expect("rep"))).await.expect("w3");
    });
    let resp = execute_mongodb_cmd(&mk_req("localhost", port, "alice", "secret", true), port, Duration::from_secs(3), Instant::now()).await.expect("mongo");
    assert!(resp.ok && resp.banner.contains("[TLS]") && resp.banner.contains("[SCRAM-SHA-256]") && resp.result["version"] == json!("7.0"));
}
