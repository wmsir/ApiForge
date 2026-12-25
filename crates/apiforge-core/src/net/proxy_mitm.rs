use std::sync::Arc;

use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tokio_rustls::TlsAcceptor;

use crate::net::proxy_http::{
    read_http_request, validate_connect_target, ParsedHttpRequest, ReadHttpOutcome,
};
use crate::net::proxy_pipeline::execute_http_pipeline;
use crate::net::proxy_rules::{evaluate_gateway, gateway_is_block};
use crate::net::proxy_tunnel::{
    handle_connect_tunnel, write_custom_response, write_simple_response, ProxyContext,
};

/// Serves the Root CA certificate over plain HTTP (`http://<lan-ip>:<port>/apiforge-ca.crt` or `http://apiforge.ca/cert`)
/// so mobile devices can download and install it in one tap via QR code.
pub(crate) async fn try_serve_ca_download(
    stream: &mut TcpStream,
    req: &ParsedHttpRequest,
    ctx: &ProxyContext,
) -> bool {
    if !req.method.eq_ignore_ascii_case("GET") {
        return false;
    }
    let lower = req.target.to_ascii_lowercase();
    let is_ca_path = lower == "/apiforge-ca.crt"
        || lower == "/apiforge-ca.pem"
        || lower == "/ca.crt"
        || lower.ends_with("/apiforge-ca.crt")
        || lower.starts_with("http://apiforge.ca/");
    if !is_ca_path {
        return false;
    }
    match ctx.ca.ca_pem() {
        Ok(pem) => {
            let hdrs = vec![
                ("Content-Type".into(), "application/x-x509-ca-cert".into()),
                (
                    "Content-Disposition".into(),
                    "attachment; filename=\"ApiForge-Root-CA.crt\"".into(),
                ),
            ];
            write_custom_response(stream, 200, &hdrs, pem.as_bytes()).await;
        }
        Err(err) => {
            write_simple_response(stream, 500, "Internal Server Error", &err.to_string()).await;
        }
    }
    true
}

/// Handles HTTPS `CONNECT` with pure-Rustls MITM TLS decryption when enabled;
/// falls back cleanly to transparent `CONNECT` tunnel when MITM is disabled or host is excluded.
pub(crate) async fn handle_connect_with_mitm(
    mut stream: TcpStream,
    req: ParsedHttpRequest,
    ctx: Arc<ProxyContext>,
) {
    let Some((host, port)) = validate_connect_target(&req.target) else {
        write_simple_response(&mut stream, 400, "Bad Request", "Invalid CONNECT host:port target.")
            .await;
        return;
    };

    // Apply Gateway Block rules even on HTTPS CONNECT before handshake
    let rules = ctx.snapshot_rules();
    let connect_url = format!("https://{host}:{port}");
    if let Some(gw) = evaluate_gateway(&rules.gateway_rules, "CONNECT", &connect_url, &host) {
        if gateway_is_block(gw) {
            let st = if gw.block_status == 0 { 403 } else { gw.block_status };
            let body = if gw.block_body.is_empty() {
                format!("Blocked HTTPS host by ApiForge Gateway: {}", gw.name)
            } else {
                gw.block_body.clone()
            };
            write_simple_response(&mut stream, st, "Blocked", &body).await;
            return;
        }
    }

    if !ctx.mitm_enabled || ctx.is_excluded(&host) || (!req.body.is_empty() && req.body[0] != 0x16) {
        handle_connect_tunnel(stream, req, ctx).await;
        return;
    }

    let Ok(server_cfg) = ctx.ca.server_config_for_host(&host) else {
        handle_connect_tunnel(stream, req, ctx).await;
        return;
    };

    if stream
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
        .await
        .is_err()
    {
        return;
    }
    let _ = stream.flush().await;

    // Peek first byte: only decrypt real TLS ClientHello (0x16); fall back to raw TCP relay otherwise.
    let mut first = [0u8; 1];
    let is_tls = matches!(
        tokio::time::timeout(std::time::Duration::from_secs(5), stream.peek(&mut first)).await,
        Ok(Ok(1)) if first[0] == 0x16
    );
    if !is_tls {
        if let Ok(Ok(mut upstream)) = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            TcpStream::connect(&req.target),
        )
        .await
        {
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut upstream).await;
        }
        return;
    }

    let acceptor = TlsAcceptor::from(server_cfg);
    let Ok(mut tls_stream) = acceptor.accept(stream).await else {
        return;
    };

    // Handle 1+ HTTP/1.1 requests inside the decrypted TLS connection
    for _ in 0..16 {
        let inner_req = match read_http_request(&mut tls_stream).await {
            ReadHttpOutcome::Eof => break,
            ReadHttpOutcome::PayloadTooLarge => {
                write_simple_response(
                    &mut tls_stream,
                    413,
                    "Payload Too Large",
                    "Request payload exceeds ApiForge 4 MiB proxy limit.",
                )
                .await;
                break;
            }
            ReadHttpOutcome::BadRequest(msg) => {
                write_simple_response(&mut tls_stream, 400, "Bad Request", msg).await;
                break;
            }
            ReadHttpOutcome::Request(r) => r,
        };

        let authority = if port == 443 {
            host.clone()
        } else {
            format!("{host}:{port}")
        };
        let full_url = if inner_req.target.starts_with("http://")
            || inner_req.target.starts_with("https://")
        {
            inner_req.target.clone()
        } else {
            format!("https://{authority}{}", inner_req.target)
        };

        execute_http_pipeline(
            &mut tls_stream,
            inner_req,
            full_url,
            "https-mitm",
            false,
            Arc::clone(&ctx),
        )
        .await;
        // Pipeline sets Connection: close on upstream responses, so exit loop cleanly.
        break;
    }
}
