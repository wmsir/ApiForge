use std::time::{SystemTime, UNIX_EPOCH};

use reqwest::header::{HeaderMap, HeaderName};

use crate::error::ApiForgeError;
use crate::net::aws_sigv4::{hmac_sha256, sha256};

const DEFAULT_MAX_BODY: usize = 131_072;

#[derive(Debug, Clone)]
pub struct AkamaiEdgeGridCredentials {
    pub client_token: String,
    pub client_secret: String,
    pub access_token: String,
    pub headers_to_sign: String,
    pub max_body: usize,
}

fn b64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (if chunk.len() > 1 { u32::from(chunk[1]) << 8 } else { 0 })
            | (if chunk.len() > 2 { u32::from(chunk[2]) } else { 0 });
        out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 0x3F) as usize] as char } else { '=' });
    }
    out
}

/// Formats Unix epoch seconds into Akamai EdgeGrid UTC timestamp `YYYYMMDDTHH:MM:SS+0000`.
pub fn format_edgegrid_timestamp(epoch_secs: u64) -> String {
    let days = (epoch_secs / 86_400) as i64;
    let rem = epoch_secs % 86_400;
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}{m:02}{d:02}T{hh:02}:{mm:02}:{ss:02}+0000")
}

fn canonicalize_headers(headers_to_sign: &str, headers: &HeaderMap) -> String {
    let mut out = String::new();
    for raw_name in headers_to_sign.split([',', ';']) {
        let lower = raw_name.trim().to_ascii_lowercase();
        if lower.is_empty() {
            continue;
        }
        let Ok(hname) = HeaderName::from_bytes(lower.as_bytes()) else {
            continue;
        };
        let joined = headers
            .get_all(&hname)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .collect::<Vec<_>>()
            .join(",");
        let collapsed = joined.split_whitespace().collect::<Vec<_>>().join(" ");
        if !collapsed.is_empty() {
            out.push_str(&lower);
            out.push(':');
            out.push_str(&collapsed);
            out.push('\t');
        }
    }
    out
}

/// Builds an Akamai EdgeGrid `EG1-HMAC-SHA256` `Authorization` header value.
pub fn build_edgegrid_auth_header(
    creds: &AkamaiEdgeGridCredentials,
    method: &str,
    url: &url::Url,
    headers: &HeaderMap,
    body: &[u8],
    ts_override: Option<&str>,
    nonce_override: Option<&str>,
) -> Result<String, ApiForgeError> {
    let client_token = creds.client_token.trim();
    let client_secret = creds.client_secret.trim();
    let access_token = creds.access_token.trim();
    if client_token.is_empty() || client_secret.is_empty() || access_token.is_empty() {
        return Err(ApiForgeError::InvalidInput(
            "Akamai EdgeGrid requires client_token, client_secret, and access_token".into(),
        ));
    }

    let host_base = url
        .host_str()
        .ok_or_else(|| ApiForgeError::InvalidUrl("URL missing host for EdgeGrid auth".into()))?;
    let host = match url.port() {
        Some(p) => format!("{host_base}:{p}").to_ascii_lowercase(),
        None => host_base.to_ascii_lowercase(),
    };
    let scheme = url.scheme().to_ascii_lowercase();
    let path_and_query = match url.query() {
        Some(q) => format!("{}?{q}", url.path()),
        None => url.path().to_string(),
    };
    let upper_method = method.trim().to_ascii_uppercase();
    if upper_method.is_empty() {
        return Err(ApiForgeError::InvalidInput("HTTP method is required for EdgeGrid auth".into()));
    }

    let timestamp = match ts_override.map(str::trim).filter(|s| !s.is_empty()) {
        Some(ts) => ts.to_string(),
        None => {
            let secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            format_edgegrid_timestamp(secs)
        }
    };
    let nonce = match nonce_override.map(str::trim).filter(|s| !s.is_empty()) {
        Some(n) => n.to_string(),
        None => uuid::Uuid::new_v4().to_string(),
    };

    let auth_prefix = format!(
        "EG1-HMAC-SHA256 client_token={client_token};access_token={access_token};timestamp={timestamp};nonce={nonce};"
    );

    let max_body = if creds.max_body == 0 { DEFAULT_MAX_BODY } else { creds.max_body };
    let content_hash = if upper_method == "POST" && !body.is_empty() {
        b64_encode(&sha256(&body[..body.len().min(max_body)]))
    } else {
        String::new()
    };

    let canonical_headers = canonicalize_headers(&creds.headers_to_sign, headers);
    let data_to_sign = format!(
        "{upper_method}\t{scheme}\t{host}\t{path_and_query}\t{canonical_headers}\t{content_hash}\t{auth_prefix}"
    );
    let signing_key = b64_encode(&hmac_sha256(client_secret.as_bytes(), timestamp.as_bytes()));
    let signature = b64_encode(&hmac_sha256(signing_key.as_bytes(), data_to_sign.as_bytes()));
    Ok(format!("{auth_prefix}signature={signature}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    #[test]
    fn formats_utc_civil_timestamps_accurately() {
        assert_eq!(format_edgegrid_timestamp(0), "19700101T00:00:00+0000");
        assert_eq!(format_edgegrid_timestamp(1_709_251_199), "20240229T23:59:59+0000");
        assert_eq!(format_edgegrid_timestamp(1_395_405_135), "20140321T12:32:15+0000");
    }

    #[test]
    fn builds_deterministic_eg1_hmac_sha256_headers() {
        let creds = AkamaiEdgeGridCredentials {
            client_token: "akab-client-token-xxx".into(),
            client_secret: "akab-client-secret-xxx".into(),
            access_token: "akab-access-token-xxx".into(),
            headers_to_sign: "X-Custom-A; X-Missing, X-Custom-B".into(),
            max_body: 16,
        };
        let url = url::Url::parse("https://akab-host.luna.akamaiapis.net/papi/v1/groups?active=1")
            .expect("url");
        let mut headers = HeaderMap::new();
        headers.insert("x-custom-a", HeaderValue::from_static("  hello   world  "));
        headers.insert("x-custom-b", HeaderValue::from_static("v2"));

        let ts = "20240229T23:59:59+0000";
        let nonce = "nonce-1234";
        let body = b"0123456789abcdef_ignored_tail";

        let header = build_edgegrid_auth_header(
            &creds, "POST", &url, &headers, body, Some(ts), Some(nonce),
        )
        .expect("auth");

        let expected_prefix =
            "EG1-HMAC-SHA256 client_token=akab-client-token-xxx;access_token=akab-access-token-xxx;timestamp=20240229T23:59:59+0000;nonce=nonce-1234;";
        let expected_hash = b64_encode(&sha256(&body[..16]));
        let expected_data = format!(
            "POST\thttps\takab-host.luna.akamaiapis.net\t/papi/v1/groups?active=1\tx-custom-a:hello world\tx-custom-b:v2\t\t{expected_hash}\t{expected_prefix}"
        );
        let expected_key = b64_encode(&hmac_sha256(b"akab-client-secret-xxx", ts.as_bytes()));
        let expected_sig = b64_encode(&hmac_sha256(expected_key.as_bytes(), expected_data.as_bytes()));
        assert_eq!(header, format!("{expected_prefix}signature={expected_sig}"));

        let get_header = build_edgegrid_auth_header(
            &creds, "GET", &url, &headers, body, Some(ts), Some(nonce),
        )
        .expect("get auth");
        assert_ne!(header, get_header);
        assert!(get_header.starts_with(expected_prefix));
    }

    #[test]
    fn rejects_missing_credentials() {
        let bad = AkamaiEdgeGridCredentials {
            client_token: "".into(),
            client_secret: "s".into(),
            access_token: "a".into(),
            headers_to_sign: "".into(),
            max_body: 0,
        };
        let url = url::Url::parse("https://example.com/test").expect("url");
        assert!(build_edgegrid_auth_header(&bad, "GET", &url, &HeaderMap::new(), &[], None, None).is_err());
    }
}
