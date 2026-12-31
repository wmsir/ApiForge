use super::*;

#[test]
fn generates_mocks_from_openapi3_with_refs_and_fault_profile() {
    let oas = json!({
        "openapi": "3.0.3",
        "info": { "title": "Users API", "version": "1.0.0" },
        "paths": {
            "/users": {
                "get": {
                    "summary": "List Users",
                    "responses": {
                        "200": {
                            "description": "OK",
                            "content": {
                                "application/json": {
                                    "schema": { "type": "array", "minItems": 2, "items": { "$ref": "#/components/schemas/User" } }
                                }
                            }
                        }
                    }
                },
                "post": {
                    "summary": "Create User",
                    "responses": {
                        "201": {
                            "description": "Created",
                            "content": { "application/json": { "schema": { "$ref": "#/components/schemas/User" } } }
                        }
                    }
                }
            }
        },
        "components": {
            "schemas": {
                "User": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string", "format": "uuid" },
                        "email": { "type": "string", "format": "email" },
                        "role": { "type": "string", "enum": ["admin", "member"] },
                        "active": { "type": "boolean" },
                        "age": { "type": "integer", "minimum": 18 }
                    }
                }
            }
        }
    });

    let res = generate_mocks_from_schema(MockFromSchemaRequest {
        schema_json: oas.to_string(),
        base_path: "/v1".into(),
        fault_profile: Some(FaultInjectionProfile {
            latency_min_ms: 100,
            latency_max_ms: 300,
            error_rate_pct: 15,
            error_status: 503,
            drop_connection: false,
        }),
    }).expect("generate oas");

    assert!(res.ok && res.source_kind == "openapi3");
    assert_eq!(res.rules.len(), 2);
    assert_eq!(res.rules[0].path, "/v1/users");
    assert_eq!(res.rules[0].delay_ms, 200);
    assert!(res.rules[0].headers.iter().any(|h| h.key == "X-Fault-Error-Rate" && h.value == "15"));

    let list_body: Value = serde_json::from_str(&res.rules[0].body).expect("list json");
    assert_eq!(list_body.as_array().map(Vec::len), Some(2));
    assert_eq!(list_body[0]["email"], "user@example.com");
    assert_eq!(list_body[0]["role"], "admin");
    assert_eq!(list_body[0]["active"], true);
    assert_eq!(list_body[0]["age"], 42);
}

#[test]
fn generates_mocks_from_standalone_json_schema_and_hard_fault() {
    let schema = json!({
        "title": "Order",
        "type": "object",
        "properties": {
            "orderId": { "type": "string", "format": "uuid" },
            "total": { "type": "number", "minimum": 10.5 },
            "meta": {
                "type": "object",
                "properties": { "channel": { "type": "string", "enum": ["web", "mobile"] } }
            }
        }
    });

    let res = generate_mocks_from_schema(MockFromSchemaRequest {
        schema_json: schema.to_string(),
        base_path: "/api/orders".into(),
        fault_profile: Some(FaultInjectionProfile {
            latency_min_ms: 50,
            latency_max_ms: 50,
            error_rate_pct: 100,
            error_status: 503,
            drop_connection: true,
        }),
    }).expect("generate schema");

    assert!(res.ok && res.source_kind == "json_schema");
    assert_eq!(res.rules.len(), 2);
    assert_eq!(res.rules[0].status, 503);
    assert!(res.rules[0].body.contains("injected fault"));
    assert!(res.rules[0].headers.iter().any(|h| h.key == "X-Fault-Drop-Connection" && h.value == "true"));

    let sample: Value = serde_json::from_str(&res.sample_json).expect("sample");
    assert_eq!(sample["meta"]["channel"], "web");
    assert_eq!(sample["total"], 19.99);
}

#[test]
fn rejects_empty_or_invalid_schema() {
    assert!(generate_mocks_from_schema(MockFromSchemaRequest {
        schema_json: "   ".into(), base_path: String::new(), fault_profile: None,
    }).is_err());
}
