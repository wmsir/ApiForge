use super::*;
use crate::models::{
    ExtractorSource, HttpRequestSpec, MultipartField, ResponseExtractor, SavedResponseExample,
};
use crate::workspace::import::import_api_spec;

fn sample_collection() -> CollectionFile {
    CollectionFile {
        id: "col-demo".into(),
        name: "Payments API".into(),
        file_name: "payments-api.yaml".into(),
        description: "Payment endpoints".into(),
        auth: AuthConfig::None,
        headers: Vec::new(),
        requests: vec![
            HttpRequestSpec {
                id: "r1".into(),
                name: "Create Charge".into(),
                method: "POST".into(),
                url: "https://api.pay.test/v1/accounts/:accountId/charges".into(),
                path_params: vec![KeyValueItem {
                    key: "accountId".into(),
                    value: "acct_1".into(),
                    enabled: true,
                }],
                params: vec![KeyValueItem {
                    key: "currency".into(),
                    value: "usd".into(),
                    enabled: true,
                }],
                headers: vec![
                    KeyValueItem {
                        key: "Authorization".into(),
                        value: "Bearer raw-live-secret".into(),
                        enabled: true,
                    },
                    KeyValueItem {
                        key: "X-Api-Key".into(),
                        value: "ak-secret-42".into(),
                        enabled: true,
                    },
                    KeyValueItem {
                        key: "Accept".into(),
                        value: "application/json".into(),
                        enabled: true,
                    },
                ],
                auth: AuthConfig::Bearer {
                    token: "bearer-raw-secret".into(),
                },
                body: BodyConfig::Json {
                    content: r#"{"amount":100,"capture":true}"#.into(),
                },
                assertions: vec![],
                extractors: vec![ResponseExtractor {
                    id: "ex1".into(),
                    enabled: true,
                    name: "Charge ID".into(),
                    source: ExtractorSource::JsonPath,
                    expression: "$.id".into(),
                    target_var: "charge_id".into(),
                    secret: false,
                }],
                examples: vec![SavedResponseExample {
                    id: "ex-201".into(),
                    name: "Created Charge".into(),
                    status: 201,
                    status_text: "Created".into(),
                    content_type: "application/json".into(),
                    headers: vec![],
                    body: r#"{"id":"ch_1","status":"paid"}"#.into(),
                    created_at_ms: 1_700_000_000_000,
                }],
                timeout_ms: 15_000,
                follow_redirects: true,
                verify_tls: true,
                use_cookie_jar: true,
                description: "Creates a payment charge.".into(),
                pre_request_script: String::new(),
                post_response_script: String::new(),
                status_tag: String::new(),
            },
            HttpRequestSpec {
                id: "r2".into(),
                name: "Upload Receipt".into(),
                method: "POST".into(),
                url: "https://api.pay.test/v1/receipts".into(),
                path_params: vec![],
                params: vec![],
                headers: vec![],
                auth: AuthConfig::None,
                body: BodyConfig::Multipart {
                    fields: vec![
                        MultipartField {
                            key: "memo".into(),
                            value: "invoice".into(),
                            field_type: "text".into(),
                            content_type: String::new(),
                            enabled: true,
                        },
                        MultipartField {
                            key: "file".into(),
                            value: "/tmp/receipt.pdf".into(),
                            field_type: "file".into(),
                            content_type: "application/pdf".into(),
                            enabled: true,
                        },
                    ],
                },
                assertions: vec![],
                extractors: vec![],
                examples: vec![],
                timeout_ms: 15_000,
                follow_redirects: true,
                verify_tls: true,
                use_cookie_jar: true,
                description: "Uploads receipt PDF".into(),
                pre_request_script: String::new(),
                post_response_script: String::new(),
                status_tag: String::new(),
            },
        ],
    }
}

#[test]
fn exports_markdown_postman_and_openapi_with_secret_redaction() {
    let col = sample_collection();
    let envs = vec![EnvVariable {
        key: "envSecret".into(),
        value: "ak-secret-42".into(),
        secret: true,
        enabled: true,
    }];

    let md = export_collection(&col, &envs, ExportFormat::Markdown, true).expect("md");
    assert!(md.content.contains("# Payments API"));
    assert!(md.content.contains("Path Parameters"));
    assert!(md.content.contains("Multipart Body"));
    assert!(md.content.contains("Creates a payment charge."));
    assert!(!md.content.contains("raw-live-secret"));
    assert!(!md.content.contains("bearer-raw-secret"));
    assert!(!md.content.contains("ak-secret-42"));

    let pm = export_collection(&col, &envs, ExportFormat::PostmanV21, true).expect("postman");
    assert!(!pm.content.contains("raw-live-secret"));
    assert!(!pm.content.contains("bearer-raw-secret"));
    assert!(pm.content.contains("formdata"));
    let reimported = import_api_spec(&pm.content).expect("roundtrip postman");
    assert_eq!(reimported.requests.len(), 2);
    assert_eq!(reimported.requests[0].description, "Creates a payment charge.");
    assert!(matches!(reimported.requests[1].body, BodyConfig::Multipart { .. }));

    let oapi = export_collection(&col, &envs, ExportFormat::OpenApi30, true).expect("openapi");
    assert!(oapi.content.contains("openapi: 3.0.3"));
    assert!(oapi.content.contains("/v1/accounts/{accountId}/charges"));
    assert!(oapi.content.contains("multipart/form-data"));
    assert!(!oapi.content.contains("raw-live-secret"));
    let reimported_oapi = import_api_spec(&oapi.content).expect("roundtrip openapi");
    assert_eq!(reimported_oapi.requests.len(), 2);
}

#[test]
fn preserves_template_placeholders_when_masking_secrets() {
    let mut col = sample_collection();
    col.requests[0].auth = AuthConfig::Bearer {
        token: "{{apiToken}}".into(),
    };
    col.requests[0].headers[0].value = "{{authHeader}}".into();
    let md = export_collection(&col, &[], ExportFormat::Markdown, true).expect("md");
    assert!(md.content.contains("{{apiToken}}"));
    assert!(md.content.contains("{{authHeader}}"));
    assert!(md.content.contains("Created Charge"));

    let http_doc = export_collection(&col, &[], ExportFormat::HttpFile, true).expect("http file");
    assert_eq!(http_doc.suggested_filename, "payments-api.http");
    assert!(http_doc.content.contains("### Create Charge"));
    assert!(http_doc.content.contains("POST https://api.pay.test/v1/accounts/:accountId/charges"));
    let reimported_http = import_api_spec(&http_doc.content).expect("roundtrip http");
    assert_eq!(reimported_http.requests.len(), 2);
}
