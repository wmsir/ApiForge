use super::*;

#[test]
fn imports_postman_v21_with_auth_multipart_description_and_path_vars() {
    let json = r#"{
        "info": { "_postman_id": "abc", "name": "Demo Postman" },
        "item": [
            {
                "name": "Users",
                "item": [{
                    "name": "Upload Avatar",
                    "request": {
                        "method": "POST",
                        "description": "Uploads user avatar image",
                        "url": {
                            "raw": "https://api.test/users/:id/avatar?resize=true",
                            "query": [{"key":"resize","value":"true"}],
                            "variable": [{"key":"id","value":"42"}]
                        },
                        "auth": {
                            "type": "apikey",
                            "apikey": [
                                {"key":"key","value":"X-Api-Key"},
                                {"key":"value","value":"k-123"},
                                {"key":"in","value":"header"}
                            ]
                        },
                        "body": {
                            "mode": "formdata",
                            "formdata": [
                                {"key":"caption","value":"hi","type":"text"},
                                {"key":"file","src":"/tmp/pic.png","type":"file","contentType":"image/png"}
                            ]
                        }
                    }
                }]
            },
            {
                "name": "Basic Check",
                "request": {
                    "method": "GET",
                    "url": "https://api.test/ping",
                    "auth": {
                        "type": "basic",
                        "basic": [
                            {"key":"username","value":"alice"},
                            {"key":"password","value":"secret"}
                        ]
                    }
                }
            }
        ]
    }"#;

    let col = import_api_spec(json).expect("import postman");
    assert_eq!(col.name, "Demo Postman");
    assert_eq!(col.requests.len(), 2);
    let r0 = &col.requests[0];
    assert_eq!(r0.name, "Users / Upload Avatar");
    assert_eq!(r0.description, "Uploads user avatar image");
    assert_eq!(r0.path_params.len(), 1);
    assert_eq!(r0.path_params[0].key, "id");
    assert!(matches!(
        &r0.auth,
        AuthConfig::ApiKey { key, value, in_location }
            if key == "X-Api-Key" && value == "k-123" && in_location == "header"
    ));
    match &r0.body {
        BodyConfig::Multipart { fields } => {
            assert_eq!(fields.len(), 2);
            assert_eq!(fields[1].field_type, "file");
            assert_eq!(fields[1].value, "/tmp/pic.png");
            assert_eq!(fields[1].content_type, "image/png");
        }
        other => panic!("expected multipart, got {other:?}"),
    }
    assert!(matches!(
        &col.requests[1].auth,
        AuthConfig::Basic { username, password } if username == "alice" && password == "secret"
    ));
}

#[test]
fn imports_openapi_3_yaml() {
    let yaml = "openapi: 3.0.3\ninfo:\n  title: Pet API\nservers:\n  - url: https://pets.dev\npaths:\n  /pets/{id}:\n    get:\n      summary: Get Pet\n      description: Fetch single pet\n      parameters:\n        - name: id\n          in: path\n          required: true\n    post:\n      summary: Create Pet\n      requestBody:\n        content:\n          application/json: {}\n";
    let col = import_api_spec(yaml).expect("import openapi");
    assert_eq!(col.name, "Pet API");
    assert_eq!(col.requests.len(), 2);
    let get_req = col.requests.iter().find(|r| r.method == "GET").expect("get");
    assert_eq!(get_req.description, "Fetch single pet");
    assert_eq!(get_req.path_params.len(), 1);
    assert!(col
        .requests
        .iter()
        .any(|r| r.method == "POST" && matches!(r.body, BodyConfig::Json { .. })));
}

#[test]
fn imports_swagger_2_and_har() {
    let swagger = r#"{
        "swagger": "2.0",
        "info": { "title": "Legacy Store", "description": "Swagger 2 test" },
        "host": "store.example.com",
        "basePath": "/v2",
        "schemes": ["https"],
        "paths": {
            "/orders/{orderId}": {
                "post": {
                    "summary": "Upload Receipt",
                    "parameters": [
                        { "name": "orderId", "in": "path" },
                        { "name": "receipt", "in": "formData", "type": "file" }
                    ]
                }
            }
        }
    }"#;
    let sw_col = import_api_spec(swagger).expect("swagger 2");
    assert_eq!(sw_col.name, "Legacy Store");
    assert_eq!(sw_col.requests.len(), 1);
    assert_eq!(sw_col.requests[0].url, "https://store.example.com/v2/orders/{orderId}");
    assert_eq!(sw_col.requests[0].path_params.len(), 1);
    assert!(matches!(sw_col.requests[0].body, BodyConfig::Multipart { .. }));

    let har = r#"{
        "log": {
            "version": "1.2",
            "creator": { "name": "Browser DevTools" },
            "entries": [{
                "request": {
                    "method": "POST",
                    "url": "https://api.example.com/v1/login?remember=1",
                    "headers": [
                        { "name": ":method", "value": "POST" },
                        { "name": "Authorization", "value": "Bearer har-tok" },
                        { "name": "Content-Type", "value": "application/json" }
                    ],
                    "postData": {
                        "mimeType": "application/json",
                        "text": "{\"user\":\"bob\"}"
                    }
                }
            }]
        }
    }"#;
    let har_col = import_api_spec(har).expect("har");
    assert_eq!(har_col.name, "Browser DevTools");
    assert_eq!(har_col.requests.len(), 1);
    assert_eq!(har_col.requests[0].url, "https://api.example.com/v1/login");
    assert_eq!(har_col.requests[0].params.len(), 1);
    assert!(matches!(
        &har_col.requests[0].auth,
        AuthConfig::Bearer { token } if token == "har-tok"
    ));
    assert!(matches!(har_col.requests[0].body, BodyConfig::Json { .. }));
}

#[test]
fn imports_insomnia_v4_and_http_files() {
    let insomnia = r#"{
        "_type": "export",
        "__export_format": 4,
        "resources": [
            { "_id": "wrk_1", "_type": "workspace", "name": "Insomnia API", "description": "Exported" },
            { "_id": "fld_1", "_type": "request_group", "parentId": "wrk_1", "name": "Orders" },
            {
                "_id": "req_1",
                "_type": "request",
                "parentId": "fld_1",
                "name": "Create Order",
                "method": "POST",
                "url": "https://api.shop.test/orders",
                "parameters": [{ "name": "dryRun", "value": "true" }],
                "headers": [{ "name": "X-Trace", "value": "abc" }],
                "authentication": { "type": "bearer", "token": "ins-tok" },
                "body": { "mimeType": "application/json", "text": "{\"sku\":\"A1\"}" }
            }
        ]
    }"#;
    let ins_col = import_api_spec(insomnia).expect("insomnia");
    assert_eq!(ins_col.name, "Insomnia API");
    assert_eq!(ins_col.requests.len(), 1);
    assert_eq!(ins_col.requests[0].name, "Orders / Create Order");
    assert!(matches!(&ins_col.requests[0].auth, AuthConfig::Bearer { token } if token == "ins-tok"));

    let http_file = "@host = https://api.rest.test\n\n### List Users\nGET {{host}}/users?page=2\nAccept: application/json\n\n### Create User\nPOST {{host}}/users\nAuthorization: Bearer http-tok\nContent-Type: application/json\n\n{\"name\":\"Ada\"}\n";
    let http_col = import_api_spec(http_file).expect("http file");
    assert_eq!(http_col.requests.len(), 2);
    assert_eq!(http_col.requests[0].name, "List Users");
    assert_eq!(http_col.requests[0].url, "https://api.rest.test/users");
    assert_eq!(http_col.requests[0].params.len(), 1);
    assert_eq!(http_col.requests[1].method, "POST");
    assert!(matches!(&http_col.requests[1].auth, AuthConfig::Bearer { token } if token == "http-tok"));
    assert!(matches!(http_col.requests[1].body, BodyConfig::Json { .. }));
}
