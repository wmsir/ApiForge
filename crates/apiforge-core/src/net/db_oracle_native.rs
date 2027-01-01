#[path = "db_oracle_wire.rs"]
mod wire;

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::error::ApiForgeError;
use crate::net::db_client::{DbQueryRequest, DbQueryResponse};
use crate::net::db_oracle::execute_oracle_query;
use crate::net::db_oracle_tns::{
    build_tns_connect_packet, build_ttc_negotiation_packet, parse_tns_packet_header,
    parse_tns_redirect_address, parse_ttc_negotiation_reply, TnsPacketHeader, TNS_TYPE_ACCEPT,
    TNS_TYPE_DATA, TNS_TYPE_REDIRECT, TNS_TYPE_REFUSE, TNS_TYPE_RESEND,
};

pub use wire::{
    build_oall8_sql_frame, build_ttc_auth_frame, build_ttc_data_types_packet, parse_ora_error,
    parse_ttc_data_types_reply, OracleErrorInfo, CHARSET_AL16UTF16, CHARSET_AL32UTF8,
    TTC_CODE_DATA_TYPES, TTC_CODE_ERROR, TTC_CODE_FUNCTION, TTC_CODE_PROTOCOL,
    TTC_CODE_RETURN_STATUS, TTC_FN_OALL8, TTC_FN_OAUTH, TTC_FN_OSESSKEY,
};

fn default_oracle_port() -> u16 { 1521 }
fn default_timeout_ms() -> u64 { 10_000 }
fn default_true() -> bool { true }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleNativeSqlRequest {
    pub host: String,
    #[serde(default = "default_oracle_port")]
    pub port: u16,
    #[serde(default)]
    pub service_name: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub sql: String,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_true")]
    pub use_ords_fallback: bool,
}

async fn read_tns_frame(
    stream: &mut TcpStream, timeout: Duration,
) -> Result<(TnsPacketHeader, Vec<u8>), ApiForgeError> {
    let mut hdr_bytes = [0u8; 8];
    tokio::time::timeout(timeout, stream.read_exact(&mut hdr_bytes))
        .await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS header read timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS header read failed: {e}")))?;
    let hdr = parse_tns_packet_header(&hdr_bytes)?;
    let total = usize::from(hdr.length).max(8);
    let mut frame = vec![0u8; total];
    frame[..8].copy_from_slice(&hdr_bytes);
    if total > 8 {
        tokio::time::timeout(timeout, stream.read_exact(&mut frame[8..]))
            .await
            .map_err(|_| ApiForgeError::Stream("Oracle TNS body read timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS body read failed: {e}")))?;
    }
    Ok((hdr, frame))
}

async fn connect_tns(
    host: &str, port: u16, service: &str, timeout: Duration,
) -> Result<(TcpStream, TnsPacketHeader, Vec<u8>), ApiForgeError> {
    let pkt = build_tns_connect_packet(host, port, service)?;
    let mut stream = tokio::time::timeout(timeout, TcpStream::connect((host, port)))
        .await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS TCP connect timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS connect failed: {e}")))?;
    tokio::time::timeout(timeout, stream.write_all(&pkt))
        .await
        .map_err(|_| ApiForgeError::Stream("Oracle TNS Connect write timed out".into()))?
        .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS Connect write failed: {e}")))?;
    let (hdr, frame) = read_tns_frame(&mut stream, timeout).await?;
    if hdr.packet_type == TNS_TYPE_RESEND {
        tokio::time::timeout(timeout, stream.write_all(&pkt))
            .await
            .map_err(|_| ApiForgeError::Stream("Oracle TNS Resend write timed out".into()))?
            .map_err(|e| ApiForgeError::Stream(format!("Oracle TNS Resend write failed: {e}")))?;
        let (h2, f2) = read_tns_frame(&mut stream, timeout).await?;
        return Ok((stream, h2, f2));
    }
    Ok((stream, hdr, frame))
}

fn make_oracle_resp(
    ok: bool, started: Instant, banner: String, result: Value, error: Option<String>,
) -> DbQueryResponse {
    let raw_text = serde_json::to_string_pretty(&result).unwrap_or_else(|_| result.to_string());
    DbQueryResponse {
        ok, engine: "oracle".into(), duration_ms: started.elapsed().as_millis() as u64,
        banner, result, raw_text, error,
    }
}

async fn try_ords_fallback(
    req: &OracleNativeSqlRequest, host: &str, service: &str, timeout: Duration, started: Instant,
) -> Option<DbQueryResponse> {
    let ords_timeout = timeout.min(Duration::from_secs(5));
    let ords_req = DbQueryRequest {
        engine: "oracle".into(), host: host.to_string(), port: 443,
        username: req.username.clone(), password: req.password.clone(),
        database: if req.username.trim().is_empty() { service.to_string() } else { req.username.trim().to_string() },
        command: req.sql.clone(), timeout_ms: ords_timeout.as_millis() as u64,
        use_tls: true, verify_tls: true, ssh_tunnel_id: String::new(),
    };
    match execute_oracle_query(&ords_req, 443, ords_timeout, started).await {
        Ok(mut resp) if resp.ok => {
            if let Some(obj) = resp.result.as_object_mut() {
                obj.insert("fallbackFrom".into(), json!("tns-ttc8"));
            }
            Some(resp)
        }
        _ => None,
    }
}

async fn write_and_read(stream: &mut TcpStream, pkt: &[u8], timeout: Duration) -> Option<Vec<u8>> {
    if matches!(tokio::time::timeout(timeout, stream.write_all(pkt)).await, Ok(Ok(()))) {
        read_tns_frame(stream, timeout).await.ok().map(|(_, f)| f)
    } else {
        None
    }
}

/// Executes Oracle TNS + TTC8 Protocol/DataTypes/OSESSKEY/OALL8 handshake and SQL execution,
/// with structured `ORA-xxxxx` parsing and optional automatic ORDS REST-SQL fallback.
pub async fn execute_oracle_native_sql(
    req: OracleNativeSqlRequest,
) -> Result<DbQueryResponse, ApiForgeError> {
    let host = req.host.trim();
    if host.is_empty() {
        return Err(ApiForgeError::InvalidInput("Oracle host is required".into()));
    }
    let timeout = Duration::from_millis(req.timeout_ms.clamp(500, 60_000));
    let started = Instant::now();
    let lower_host = host.to_ascii_lowercase();
    if lower_host.starts_with("http://") || lower_host.starts_with("https://") {
        let ords_req = DbQueryRequest {
            engine: "oracle".into(), host: host.to_string(), port: req.port,
            username: req.username, password: req.password, database: req.service_name,
            command: req.sql, timeout_ms: req.timeout_ms,
            use_tls: lower_host.starts_with("https://"), verify_tls: true, ssh_tunnel_id: String::new(),
        };
        return execute_oracle_query(&ords_req, req.port, timeout, started).await;
    }

    let port = if req.port == 0 { 1521 } else { req.port };
    let service = if req.service_name.trim().is_empty() { "ORCL" } else { req.service_name.trim() };
    let (mut cur_host, mut cur_port) = (host.to_string(), port);
    let (mut stream, mut hdr, mut frame) = connect_tns(&cur_host, cur_port, service, timeout).await?;

    if hdr.packet_type == TNS_TYPE_REDIRECT {
        let dlen = frame.get(8..10).map_or(0, |s| usize::from(u16::from_be_bytes([s[0], s[1]])));
        let detail = frame.get(10..10usize.saturating_add(dlen))
            .map(|s| String::from_utf8_lossy(s).into_owned())
            .unwrap_or_default();
        if let Some((rh, rp)) = parse_tns_redirect_address(&detail) {
            cur_host = rh;
            cur_port = rp;
            (stream, hdr, frame) = connect_tns(&cur_host, cur_port, service, timeout).await?;
        }
    }

    let mut banner = format!("Oracle TTC8 ({cur_host}:{cur_port}/{service})");
    if hdr.packet_type == TNS_TYPE_REFUSE {
        let ora = parse_ora_error(&frame);
        let msg = ora.as_ref().map(|o| o.message.clone())
            .unwrap_or_else(|| "Oracle TNS listener refused connection".into());
        return Ok(make_oracle_resp(
            false, started, banner,
            json!({ "tnsPacketType": "Refuse", "serviceName": service, "oraError": ora, "detail": msg }),
            Some(msg),
        ));
    }
    if hdr.packet_type != TNS_TYPE_ACCEPT {
        let msg = format!("Unexpected Oracle TNS reply: {}", hdr.packet_type_name);
        return Ok(make_oracle_resp(
            false, started, banner,
            json!({ "tnsPacketType": hdr.packet_type_name, "detail": msg }),
            Some(msg),
        ));
    }

    let step_to = timeout.min(Duration::from_secs(3));
    let (mut ttc_ver, mut srv_banner) = (None::<u8>, String::new());
    if let Some(tf) = write_and_read(&mut stream, &build_ttc_negotiation_packet(), step_to).await {
        if let Some((v, sb)) = parse_ttc_negotiation_reply(&tf) {
            ttc_ver = Some(v);
            srv_banner = sb.clone();
            if !sb.is_empty() { banner = format!("Oracle TTC v{v} ({cur_host}:{cur_port}/{service}) — {sb}"); }
        }
    }
    let data_types = write_and_read(&mut stream, &build_ttc_data_types_packet(), step_to)
        .await
        .and_then(|df| parse_ttc_data_types_reply(&df));

    let sql_trimmed = req.sql.trim();
    let (mut auth_challenge, mut ora_err, mut oall8_bytes) = (false, None::<OracleErrorInfo>, 0usize);

    if !req.username.trim().is_empty() {
        let auth_pkt = build_ttc_auth_frame(&req.username, service, true)?;
        if let Some(af) = write_and_read(&mut stream, &auth_pkt, step_to).await {
            ora_err = parse_ora_error(&af);
            let upper = String::from_utf8_lossy(&af).to_ascii_uppercase();
            auth_challenge = upper.contains("AUTH_SESSKEY") || upper.contains("AUTH_VFR_DATA");
            if ora_err.is_none() && !auth_challenge && !sql_trimmed.is_empty() {
                let sql_pkt = build_oall8_sql_frame(sql_trimmed, 1, 500)?;
                oall8_bytes = sql_pkt.len();
                if let Some(sf) = write_and_read(&mut stream, &sql_pkt, step_to).await {
                    ora_err = parse_ora_error(&sf);
                    if ora_err.is_none() && sf.len() > 11 && sf[4] == TNS_TYPE_DATA && sf[10] == TTC_CODE_RETURN_STATUS {
                        let body_txt = String::from_utf8_lossy(&sf[11..]).trim().to_string();
                        let payload = serde_json::from_str::<Value>(&body_txt)
                            .unwrap_or_else(|_| json!({ "rawReply": body_txt }));
                        return Ok(make_oracle_resp(
                            true, started, banner,
                            json!({
                                "mode": "ttc8-native", "ttcVersion": ttc_ver,
                                "charsetId": data_types.map(|d| d.0), "ncharsetId": data_types.map(|d| d.1),
                                "oall8FrameBytes": oall8_bytes, "payload": payload,
                            }),
                            None,
                        ));
                    }
                }
            }
        }
    }

    if !sql_trimmed.is_empty() && oall8_bytes == 0 {
        oall8_bytes = build_oall8_sql_frame(sql_trimmed, 1, 500).map_or(0, |v| v.len());
    }
    if req.use_ords_fallback && !sql_trimmed.is_empty() && ora_err.is_none() {
        if let Some(ords_resp) = try_ords_fallback(&req, &cur_host, service, timeout, started).await {
            return Ok(ords_resp);
        }
    }

    let needs_ords = !sql_trimmed.is_empty();
    let err_msg = ora_err.as_ref().map(|e| e.message.clone()).or_else(|| {
        needs_ords.then(|| if auth_challenge {
            format!("Oracle server requested O5LOGON challenge on {cur_host}:{cur_port}/{service}; configure ORDS endpoint for SQL execution")
        } else {
            format!("TTC8 handshake completed on {cur_host}:{cur_port}/{service}, but SQL execution requires an ORDS REST-SQL endpoint")
        })
    });
    let diag = json!({
        "tnsPacketType": "Accept", "serviceName": service, "ttcVersion": ttc_ver,
        "serverBanner": srv_banner, "dataTypesNegotiated": data_types.is_some(),
        "charsetId": data_types.map(|d| d.0), "ncharsetId": data_types.map(|d| d.1),
        "authChallenge": auth_challenge, "oall8FrameBytes": oall8_bytes,
        "oraError": ora_err, "requiresOrdsForSql": needs_ords,
    });
    Ok(make_oracle_resp(!needs_ords && ora_err.is_none(), started, banner, diag, err_msg))
}

#[cfg(test)]
#[path = "db_oracle_native_tests.rs"]
mod tests;
