use super::*;
use crate::models::{ExtractorSource, ResponseExtractor};
use crate::workspace::import::import_api_spec;

fn sample_collection() -> CollectionFile {
    CollectionFile {
        id: "col-demo".into(),
        name: "Payments API".into(),
        file_name: "payments-api.yaml".into(),
        description: "Payment endpoints".into(),
        requests: vec![HttpRequestSpec {
            id: "r1".into(),
            name: "Create Charge".into(),
            method: "POST".into(),
            url: "https://api.pay.test/v1/charges".into(),
            params: vec![KeyValueItem { key: "currency".into(), value: "usd".into(), enabled: true }],
            headers: vec![
                KeyValueItem { key: "Authorization".into(), value: "Bearer raw-live-secret".into(), enabled: true },
                KeyValueItem { key: "X-Api-Key".into(), value: "ak-secret-42".into(), enabled: true },
                KeyValueItem { key: "Accept".into(), value: "application/json".into(), enabled: true },
            ],
            auth: AuthConfig::Bearer { token: "bearer-raw-secret".into() },
            body: BodyConfig::Json { content: r#"{"amount":100,"capture":true}"#.into() },
            assertions: vec![],
            extractors: vec![ResponseExtractor {
                id: "ex1".into(), enabled: true, name: "Charge ID".into(),
                source: ExtractorSource::JsonPath, expression: "$.id".into(),
                target_var: "charge_id".into(), secret: false,
            }],
            timeout_ms: 15_000,
            follow_redirects: true,
        }],
    }
}

#[test]
fn exports_markdown_postman_and_openapi_with_secret_redaction() {
    let col = sample_collection();
    let envs = vec![EnvVariable {
        key: "envSecret".into(), value: "ak-secret-42".into(), secret: true, enabled: true,
    }];

    let md = export_collection(&col, &envs, ExportFormat::Markdown, true).expect("md");
    assert!(md.content.contains("# Payments API"));
    assert!(md.content.contains("Variable Extractors"));
    assert!(!md.content.contains("raw-live-secret"));
    assert!(!md.content.contains("bearer-raw-secret"));
    assert!(!md.content.contains("ak-secret-42"));

    let pm = export_collection(&col, &envs, ExportFormat::PostmanV21, true).expect("postman");
    assert!(!pm.content.contains("raw-live-secret"));
    assert!(!pm.content.contains("bearer-raw-secret"));
    let reimported = import_api_spec(&pm.content).expect("roundtrip postman");
    assert_eq!(reimported.requests.len(), 1);
    assert_eq!(reimported.requests[0].method, "POST");

    let oapi = export_collection(&col, &envs, ExportFormat::OpenApi30, true).expect("openapi");
    assert!(oapi.content.contains("openapi: 3.0.3"));
    assert!(oapi.content.contains("/v1/charges"));
    assert!(!oapi.content.contains("raw-live-secret"));
    let reimported_oapi = import_api_spec(&oapi.content).expect("roundtrip openapi");
    assert_eq!(reimported_oapi.requests.len(), 1);
}

#[test]
fn preserves_template_placeholders_when_masking_secrets() {
    let mut col = sample_collection();
    col.requests[0].auth = AuthConfig::Bearer { token: "{{apiToken}}".into() };
    col.requests[0].headers[0].value = "{{authHeader}}".into();
    let md = export_collection(&col, &[], ExportFormat::Markdown, true).expect("md");
    assert!(md.content.contains("{{apiToken}}"));
    assert!(md.content.contains("{{authHeader}}"));
}
