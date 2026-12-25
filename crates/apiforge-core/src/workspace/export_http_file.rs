use crate::models::{AuthConfig, BodyConfig, CollectionFile};
use crate::net::http_exec::apply_collection_defaults;
use crate::workspace::export::{
    mask_header_if_needed, mask_param_if_needed, mask_url_if_needed, mask_value_if_needed,
};

/// Exports a `CollectionFile` to VS Code REST Client / JetBrains `.http` format.
pub(crate) fn export_http_file(col: &CollectionFile, mask_secrets: bool) -> String {
    let mut out = String::new();
    out.push_str(&format!("# {}\n", col.name));
    if !col.description.trim().is_empty() {
        for line in col.description.trim().lines() {
            out.push_str(&format!("# {line}\n"));
        }
    }
    out.push('\n');

    for (idx, raw_req) in col.requests.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        let req = apply_collection_defaults(raw_req, Some(&col.auth), Some(&col.headers));
        out.push_str(&format!("### {}\n", req.name));
        if !req.description.trim().is_empty() {
            for line in req.description.trim().lines() {
                out.push_str(&format!("# {line}\n"));
            }
        }

        let mut url = mask_url_if_needed(&req.url, mask_secrets);
        let mut query_parts: Vec<String> = req
            .params
            .iter()
            .filter(|p| p.enabled && !p.key.trim().is_empty())
            .map(|p| {
                format!(
                    "{}={}",
                    p.key.trim(),
                    mask_param_if_needed(&p.key, &p.value, mask_secrets)
                )
            })
            .collect();
        if let AuthConfig::ApiKey { key, value, in_location } = &req.auth {
            if in_location == "query" && !key.trim().is_empty() {
                query_parts.push(format!(
                    "{}={}",
                    key.trim(),
                    mask_value_if_needed(value, mask_secrets)
                ));
            }
        }
        if !query_parts.is_empty() {
            let sep = if url.contains('?') { '&' } else { '?' };
            url = format!("{url}{sep}{}", query_parts.join("&"));
        }

        out.push_str(&format!("{} {}\n", req.method.to_ascii_uppercase(), url));

        let mut has_content_type = false;
        for h in req.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
            if h.key.eq_ignore_ascii_case("content-type") {
                has_content_type = true;
            }
            out.push_str(&format!(
                "{}: {}\n",
                h.key.trim(),
                mask_header_if_needed(h, mask_secrets)
            ));
        }

        match &req.auth {
            AuthConfig::None | AuthConfig::Inherit => {}
            AuthConfig::Bearer { token } if !token.trim().is_empty() => {
                out.push_str(&format!(
                    "Authorization: Bearer {}\n",
                    mask_value_if_needed(token, mask_secrets)
                ));
            }
            AuthConfig::Basic { username, password } => {
                let user = if password.is_empty() {
                    mask_value_if_needed(username, mask_secrets)
                } else {
                    username.clone()
                };
                out.push_str(&format!(
                    "Authorization: Basic {} {}\n",
                    user,
                    mask_value_if_needed(password, mask_secrets)
                ));
            }
            AuthConfig::ApiKey { key, value, in_location }
                if in_location == "header" && !key.trim().is_empty() =>
            {
                out.push_str(&format!(
                    "{}: {}\n",
                    key.trim(),
                    mask_value_if_needed(value, mask_secrets)
                ));
            }
            AuthConfig::AwsSigV4 { region, service, .. } => {
                out.push_str(&format!(
                    "# Auth: AWS SigV4 (region={region}, service={service})\n"
                ));
            }
            AuthConfig::JwtBearer { algorithm, header_prefix, .. } => {
                out.push_str(&format!("# Auth: JWT Bearer ({algorithm}, prefix={header_prefix})\n"));
            }
            AuthConfig::Digest { username, algorithm, .. } => {
                out.push_str(&format!("# Auth: Digest ({algorithm}, user={username})\n"));
            }
            AuthConfig::Hawk { id, algorithm, .. } => {
                out.push_str(&format!("# Auth: Hawk ({algorithm}, id={id})\n"));
            }
            AuthConfig::Ntlm { username, domain, .. } => {
                out.push_str(&format!("# Auth: NTLM ({domain}\\{username})\n"));
            }
            AuthConfig::OAuth1 { consumer_key, signature_method, .. } => {
                out.push_str(&format!("# Auth: OAuth 1.0a ({signature_method}, consumerKey={consumer_key})\n"));
            }
            AuthConfig::AkamaiEdgeGrid { client_token, .. } => {
                out.push_str(&format!("# Auth: Akamai EdgeGrid (clientToken={client_token})\n"));
            }
            _ => {}
        }

        match &req.body {
            BodyConfig::None => {}
            BodyConfig::Json { content } => {
                if !has_content_type {
                    out.push_str("Content-Type: application/json\n");
                }
                out.push('\n');
                out.push_str(content);
                out.push('\n');
            }
            BodyConfig::Raw { content, content_type } => {
                if !has_content_type && !content_type.trim().is_empty() {
                    out.push_str(&format!("Content-Type: {}\n", content_type.trim()));
                }
                out.push('\n');
                out.push_str(content);
                out.push('\n');
            }
            BodyConfig::Form { fields } => {
                if !has_content_type {
                    out.push_str("Content-Type: application/x-www-form-urlencoded\n");
                }
                let encoded = fields
                    .iter()
                    .filter(|f| f.enabled && !f.key.trim().is_empty())
                    .map(|f| {
                        format!(
                            "{}={}",
                            f.key.trim(),
                            mask_param_if_needed(&f.key, &f.value, mask_secrets)
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("&");
                out.push('\n');
                out.push_str(&encoded);
                out.push('\n');
            }
            BodyConfig::Multipart { fields } => {
                if !has_content_type {
                    out.push_str("Content-Type: multipart/form-data; boundary=ApiForgeBoundary\n");
                }
                out.push('\n');
                for f in fields.iter().filter(|f| f.enabled && !f.key.trim().is_empty()) {
                    out.push_str("--ApiForgeBoundary\n");
                    if f.field_type.eq_ignore_ascii_case("file") {
                        out.push_str(&format!(
                            "Content-Disposition: form-data; name=\"{}\"; filename=\"{}\"\n\n< {}\n",
                            f.key, f.value, f.value
                        ));
                    } else {
                        out.push_str(&format!(
                            "Content-Disposition: form-data; name=\"{}\"\n\n{}\n",
                            f.key,
                            mask_param_if_needed(&f.key, &f.value, mask_secrets)
                        ));
                    }
                }
                out.push_str("--ApiForgeBoundary--\n");
            }
            BodyConfig::Graphql { query, variables } => {
                if !has_content_type {
                    out.push_str("Content-Type: application/json\n");
                }
                let vars_val: serde_json::Value =
                    serde_json::from_str(variables).unwrap_or(serde_json::json!({}));
                let payload = serde_json::json!({ "query": query, "variables": vars_val });
                out.push('\n');
                out.push_str(&serde_json::to_string_pretty(&payload).unwrap_or_default());
                out.push('\n');
            }
        }
    }

    out
}
