use crate::models::{
    AssertionRule, AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, KeyValueItem,
    MultipartField, ResponseExtractor, SavedResponseExample,
};
use crate::net::redact::{
    is_sensitive_query_param, redact_headers, redact_query_params, redact_url_query, REDACTED_VALUE,
};
use crate::workspace::env::redact_secrets_in_text;

/// Produces a sanitized copy of `HttpRequestSpec` safe to store in Request History.
pub fn redact_request_for_history(
    request: &HttpRequestSpec,
    env_vars: &[EnvVariable],
) -> HttpRequestSpec {
    let url = redact_url_query(&redact_secrets_in_text(&request.url, env_vars));
    let path_params = redact_query_params(
        request
            .path_params
            .iter()
            .map(|p| KeyValueItem {
                key: p.key.clone(),
                value: redact_secrets_in_text(&p.value, env_vars),
                enabled: p.enabled,
            })
            .collect(),
    );
    let params = redact_query_params(
        request
            .params
            .iter()
            .map(|p| KeyValueItem {
                key: p.key.clone(),
                value: redact_secrets_in_text(&p.value, env_vars),
                enabled: p.enabled,
            })
            .collect(),
    );
    let headers = redact_headers(
        request
            .headers
            .iter()
            .map(|h| KeyValueItem {
                key: h.key.clone(),
                value: redact_secrets_in_text(&h.value, env_vars),
                enabled: h.enabled,
            })
            .collect(),
    );
    let auth = match &request.auth {
        AuthConfig::None => AuthConfig::None,
        AuthConfig::Inherit => AuthConfig::Inherit,
        AuthConfig::Bearer { token } => AuthConfig::Bearer {
            token: if token.is_empty() {
                String::new()
            } else {
                REDACTED_VALUE.to_string()
            },
        },
        AuthConfig::Basic { username, password } => AuthConfig::Basic {
            username: if password.is_empty() && !username.is_empty() {
                REDACTED_VALUE.to_string()
            } else {
                redact_secrets_in_text(username, env_vars)
            },
            password: if password.is_empty() {
                String::new()
            } else {
                REDACTED_VALUE.to_string()
            },
        },
        AuthConfig::ApiKey {
            key,
            value,
            in_location,
        } => AuthConfig::ApiKey {
            key: key.clone(),
            value: if value.is_empty() {
                String::new()
            } else {
                REDACTED_VALUE.to_string()
            },
            in_location: in_location.clone(),
        },
        AuthConfig::AwsSigV4 {
            access_key,
            secret_key,
            region,
            service,
            session_token,
        } => AuthConfig::AwsSigV4 {
            access_key: redact_secrets_in_text(access_key, env_vars),
            secret_key: if secret_key.is_empty() {
                String::new()
            } else {
                REDACTED_VALUE.to_string()
            },
            region: region.clone(),
            service: service.clone(),
            session_token: if session_token.is_empty() {
                String::new()
            } else {
                REDACTED_VALUE.to_string()
            },
        },
        AuthConfig::JwtBearer {
            secret,
            algorithm,
            payload,
            header_prefix,
            in_location,
            query_param,
        } => AuthConfig::JwtBearer {
            secret: if secret.is_empty() { String::new() } else { REDACTED_VALUE.to_string() },
            algorithm: algorithm.clone(),
            payload: redact_secrets_in_text(payload, env_vars),
            header_prefix: header_prefix.clone(),
            in_location: in_location.clone(),
            query_param: query_param.clone(),
        },
        AuthConfig::Digest { username, password, realm, algorithm } => AuthConfig::Digest {
            username: redact_secrets_in_text(username, env_vars),
            password: if password.is_empty() { String::new() } else { REDACTED_VALUE.to_string() },
            realm: realm.clone(),
            algorithm: algorithm.clone(),
        },
        AuthConfig::Hawk { id, key, algorithm, ext } => AuthConfig::Hawk {
            id: redact_secrets_in_text(id, env_vars),
            key: if key.is_empty() { String::new() } else { REDACTED_VALUE.to_string() },
            algorithm: algorithm.clone(),
            ext: ext.clone(),
        },
        AuthConfig::Ntlm { username, password, domain, workstation } => AuthConfig::Ntlm {
            username: redact_secrets_in_text(username, env_vars),
            password: if password.is_empty() { String::new() } else { REDACTED_VALUE.to_string() },
            domain: domain.clone(),
            workstation: workstation.clone(),
        },
        AuthConfig::OAuth1 { consumer_key, consumer_secret, token, token_secret, signature_method, realm } => AuthConfig::OAuth1 {
            consumer_key: redact_secrets_in_text(consumer_key, env_vars),
            consumer_secret: if consumer_secret.is_empty() { String::new() } else { REDACTED_VALUE.to_string() },
            token: redact_secrets_in_text(token, env_vars),
            token_secret: if token_secret.is_empty() { String::new() } else { REDACTED_VALUE.to_string() },
            signature_method: signature_method.clone(),
            realm: realm.clone(),
        },
        AuthConfig::AkamaiEdgeGrid { client_token, client_secret, access_token, headers_to_sign } => AuthConfig::AkamaiEdgeGrid {
            client_token: redact_secrets_in_text(client_token, env_vars),
            client_secret: if client_secret.is_empty() { String::new() } else { REDACTED_VALUE.to_string() },
            access_token: redact_secrets_in_text(access_token, env_vars),
            headers_to_sign: headers_to_sign.clone(),
        },
    };
    let body = match &request.body {
        BodyConfig::None => BodyConfig::None,
        BodyConfig::Json { content } => BodyConfig::Json {
            content: redact_secrets_in_text(content, env_vars),
        },
        BodyConfig::Raw {
            content,
            content_type,
        } => BodyConfig::Raw {
            content: redact_secrets_in_text(content, env_vars),
            content_type: content_type.clone(),
        },
        BodyConfig::Form { fields } => BodyConfig::Form {
            fields: redact_query_params(
                fields
                    .iter()
                    .map(|f| KeyValueItem {
                        key: f.key.clone(),
                        value: redact_secrets_in_text(&f.value, env_vars),
                        enabled: f.enabled,
                    })
                    .collect(),
            ),
        },
        BodyConfig::Multipart { fields } => BodyConfig::Multipart {
            fields: fields
                .iter()
                .map(|f| {
                    let value = if f.field_type.eq_ignore_ascii_case("file") {
                        redact_secrets_in_text(&f.value, env_vars)
                    } else {
                        let scrubbed = redact_secrets_in_text(&f.value, env_vars);
                        if is_sensitive_query_param(&f.key) && !scrubbed.is_empty() {
                            REDACTED_VALUE.to_string()
                        } else {
                            scrubbed
                        }
                    };
                    MultipartField {
                        key: f.key.clone(),
                        value,
                        field_type: f.field_type.clone(),
                        content_type: f.content_type.clone(),
                        enabled: f.enabled,
                    }
                })
                .collect(),
        },
        BodyConfig::Graphql { query, variables } => BodyConfig::Graphql {
            query: redact_secrets_in_text(query, env_vars),
            variables: redact_secrets_in_text(variables, env_vars),
        },
    };
    let assertions = request
        .assertions
        .iter()
        .map(|a| AssertionRule {
            id: a.id.clone(),
            kind: a.kind.clone(),
            target: redact_secrets_in_text(&a.target, env_vars),
            expected: redact_secrets_in_text(&a.expected, env_vars),
            enabled: a.enabled,
        })
        .collect();
    let extractors = request
        .extractors
        .iter()
        .map(|e| ResponseExtractor {
            id: e.id.clone(),
            enabled: e.enabled,
            name: e.name.clone(),
            source: e.source.clone(),
            expression: redact_secrets_in_text(&e.expression, env_vars),
            target_var: e.target_var.clone(),
            secret: e.secret,
        })
        .collect();

    let examples = request
        .examples
        .iter()
        .map(|ex| SavedResponseExample {
            id: ex.id.clone(),
            name: ex.name.clone(),
            status: ex.status,
            status_text: ex.status_text.clone(),
            content_type: ex.content_type.clone(),
            headers: redact_headers(
                ex.headers
                    .iter()
                    .map(|h| KeyValueItem {
                        key: h.key.clone(),
                        value: redact_secrets_in_text(&h.value, env_vars),
                        enabled: h.enabled,
                    })
                    .collect(),
            ),
            body: redact_secrets_in_text(&ex.body, env_vars),
            created_at_ms: ex.created_at_ms,
        })
        .collect();

    HttpRequestSpec {
        id: request.id.clone(),
        name: request.name.clone(),
        method: request.method.clone(),
        url,
        path_params,
        params,
        headers,
        auth,
        body,
        assertions,
        extractors,
        examples,
        timeout_ms: request.timeout_ms,
        follow_redirects: request.follow_redirects,
        verify_tls: request.verify_tls,
        use_cookie_jar: request.use_cookie_jar,
        description: redact_secrets_in_text(&request.description, env_vars),
        pre_request_script: redact_secrets_in_text(&request.pre_request_script, env_vars),
        post_response_script: redact_secrets_in_text(&request.post_response_script, env_vars),
        status_tag: request.status_tag.clone(),
    }
}
