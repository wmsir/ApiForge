use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::error::ApiForgeError;
use crate::models::{KeyValueItem, MockRule};

const MAX_SCHEMA_DEPTH: usize = 8;

fn default_error_status() -> u16 { 500 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaultInjectionProfile {
    #[serde(default)] pub latency_min_ms: u64,
    #[serde(default)] pub latency_max_ms: u64,
    #[serde(default)] pub error_rate_pct: u8,
    #[serde(default = "default_error_status")] pub error_status: u16,
    #[serde(default)] pub drop_connection: bool,
}

impl Default for FaultInjectionProfile {
    fn default() -> Self {
        Self {
            latency_min_ms: 0,
            latency_max_ms: 0,
            error_rate_pct: 0,
            error_status: default_error_status(),
            drop_connection: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockFromSchemaRequest {
    pub schema_json: String,
    #[serde(default)] pub base_path: String,
    #[serde(default)] pub fault_profile: Option<FaultInjectionProfile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockFromSchemaResponse {
    pub ok: bool,
    pub source_kind: String,
    pub rules: Vec<MockRule>,
    pub sample_json: String,
    #[serde(default)] pub fault_profile: Option<FaultInjectionProfile>,
    #[serde(default)] pub warnings: Vec<String>,
}

fn resolve_ref<'a>(root: &'a Value, ref_str: &str) -> Option<&'a Value> {
    let pointer = ref_str.strip_prefix('#')?;
    root.pointer(pointer)
}

fn synth_string(schema: &Value, prop_name: &str) -> Value {
    let fmt = schema.get("format").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
    let name = prop_name.to_ascii_lowercase();
    let s = match fmt.as_str() {
        "email" | "idn-email" => "user@example.com",
        "uuid" => "550e8400-e29b-41d4-a716-446655440000",
        "date-time" => "2026-01-15T10:30:00Z",
        "date" => "2026-01-15",
        "time" => "10:30:00Z",
        "uri" | "url" => "https://api.example.com/resource",
        "hostname" => "api.example.com",
        "ipv4" => "192.0.2.1",
        "ipv6" => "2001:db8::1",
        _ if name.contains("email") => "user@example.com",
        _ if name == "id" || name.ends_with("_id") || name.ends_with("id") || name.contains("uuid") => "550e8400-e29b-41d4-a716-446655440000",
        _ if name.contains("url") || name.contains("avatar") || name.contains("href") => "https://api.example.com/resource",
        _ if name.contains("phone") || name.contains("mobile") => "+1-555-0100",
        _ if name.contains("time") || name.contains("date") || name.ends_with("_at") => "2026-01-15T10:30:00Z",
        _ if name.contains("name") || name.contains("title") => "Sample Name",
        _ => "sample-string",
    };
    Value::String(s.to_string())
}

fn synth_number(schema: &Value, is_int: bool) -> Value {
    let min = schema.get("minimum").and_then(Value::as_f64);
    let max = schema.get("maximum").and_then(Value::as_f64);
    if is_int {
        let mut val = 42i64;
        if let Some(lo) = min { val = val.max(lo.ceil() as i64); }
        if let Some(hi) = max { val = val.min(hi.floor() as i64); }
        json!(val)
    } else {
        let mut val = 19.99f64;
        if let Some(lo) = min { val = val.max(lo); }
        if let Some(hi) = max { val = val.min(hi); }
        json!(val)
    }
}

pub fn synthesize_value_from_schema(root: &Value, schema: &Value, prop_name: &str, depth: usize) -> Value {
    if depth >= MAX_SCHEMA_DEPTH {
        return Value::Null;
    }
    if let Some(target) = schema.get("$ref").and_then(Value::as_str).and_then(|r| resolve_ref(root, r)) {
        return synthesize_value_from_schema(root, target, prop_name, depth + 1);
    }
    if let Some(ex) = schema.get("example").or_else(|| schema.get("const")).or_else(|| schema.get("default")) {
        return ex.clone();
    }
    if let Some(first_enum) = schema.get("enum").and_then(Value::as_array).and_then(|a| a.first()) {
        return first_enum.clone();
    }
    if let Some(all_of) = schema.get("allOf").and_then(Value::as_array) {
        let mut merged = Map::new();
        for sub in all_of {
            if let Value::Object(m) = synthesize_value_from_schema(root, sub, prop_name, depth + 1) {
                for (k, v) in m { merged.insert(k, v); }
            }
        }
        return Value::Object(merged);
    }
    if let Some(first_branch) = schema.get("oneOf").or_else(|| schema.get("anyOf")).and_then(Value::as_array).and_then(|a| a.first()) {
        return synthesize_value_from_schema(root, first_branch, prop_name, depth + 1);
    }

    let ty = schema.get("type").and_then(|t| {
        t.as_str().or_else(|| t.as_array().and_then(|arr| arr.iter().filter_map(Value::as_str).find(|s| *s != "null")))
    });

    match ty {
        Some("string") => synth_string(schema, prop_name),
        Some("integer") => synth_number(schema, true),
        Some("number") => synth_number(schema, false),
        Some("boolean") => Value::Bool(true),
        Some("null") => Value::Null,
        Some("array") => {
            let count = schema.get("minItems").and_then(Value::as_u64).unwrap_or(1).clamp(1, 3) as usize;
            let item_schema = schema.get("items").unwrap_or(&Value::Null);
            let items = (0..count).map(|_| synthesize_value_from_schema(root, item_schema, prop_name, depth + 1)).collect();
            Value::Array(items)
        }
        Some("object") | None if schema.get("properties").is_some() => {
            let mut obj = Map::new();
            if let Some(props) = schema.get("properties").and_then(Value::as_object) {
                let mut keys: Vec<&String> = props.keys().collect();
                keys.sort();
                for k in keys {
                    if let Some(sub) = props.get(k) {
                        obj.insert(k.clone(), synthesize_value_from_schema(root, sub, k, depth + 1));
                    }
                }
            }
            Value::Object(obj)
        }
        _ => json!({}),
    }
}

fn join_base_path(base_path: &str, route: &str) -> String {
    let base = base_path.trim().trim_end_matches('/');
    let rel = route.trim();
    if base.is_empty() || base == "/" {
        if rel.starts_with('/') { rel.to_string() } else { format!("/{rel}") }
    } else {
        let norm_base = if base.starts_with('/') { base.to_string() } else { format!("/{base}") };
        if rel.is_empty() || rel == "/" {
            norm_base
        } else if rel.starts_with('/') {
            format!("{norm_base}{rel}")
        } else {
            format!("{norm_base}/{rel}")
        }
    }
}

fn apply_fault_profile(mut rule: MockRule, fault: Option<&FaultInjectionProfile>) -> MockRule {
    let Some(fp) = fault else { return rule; };
    let lo = fp.latency_min_ms.min(30_000);
    let hi = fp.latency_max_ms.max(lo).min(30_000);
    rule.delay_ms = lo.saturating_add(hi) / 2;
    if fp.error_rate_pct > 0 {
        rule.headers.push(KeyValueItem { key: "X-Fault-Error-Rate".into(), value: fp.error_rate_pct.min(100).to_string(), enabled: true });
        rule.headers.push(KeyValueItem { key: "X-Fault-Error-Status".into(), value: fp.error_status.clamp(400, 599).to_string(), enabled: true });
    }
    if fp.drop_connection {
        rule.headers.push(KeyValueItem { key: "X-Fault-Drop-Connection".into(), value: "true".into(), enabled: true });
    }
    if fp.error_rate_pct >= 100 {
        let err_st = fp.error_status.clamp(400, 599);
        rule.status = err_st;
        rule.body = json!({ "error": "injected fault", "status": err_st, "dropConnection": fp.drop_connection }).to_string();
    }
    rule
}

fn build_rule(id: String, name: String, method: &str, path: String, status: u16, sample: &Value, fault: Option<&FaultInjectionProfile>) -> MockRule {
    let body = serde_json::to_string_pretty(sample).unwrap_or_else(|_| "{}".into());
    let base = MockRule {
        id,
        name,
        method: method.to_ascii_uppercase(),
        path,
        match_prefix: false,
        status,
        delay_ms: 0,
        headers: vec![KeyValueItem { key: "Content-Type".into(), value: "application/json; charset=utf-8".into(), enabled: true }],
        body,
        enabled: true,
        hit_count: 0,
    };
    apply_fault_profile(base, fault)
}

fn pick_openapi_response<'a>(op: &'a Value) -> (u16, Option<&'a Value>) {
    let Some(responses) = op.get("responses").and_then(Value::as_object) else {
        return (200, None);
    };
    for code_str in ["200", "201", "202", "204", "default"] {
        if let Some(resp_obj) = responses.get(code_str) {
            let status = code_str.parse::<u16>().unwrap_or(200);
            let schema = resp_obj
                .pointer("/content/application~1json/schema")
                .or_else(|| resp_obj.get("schema"));
            return (status, schema);
        }
    }
    (200, None)
}

/// Generates realistic `MockRule` entries and sample JSON payloads from an OpenAPI 3 or JSON Schema document.
pub fn generate_mocks_from_schema(req: MockFromSchemaRequest) -> Result<MockFromSchemaResponse, ApiForgeError> {
    let trimmed = req.schema_json.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("schema_json cannot be empty".into()));
    }
    let root: Value = serde_json::from_str(trimmed)
        .or_else(|_| serde_yaml::from_str::<Value>(trimmed).map_err(|e| ApiForgeError::InvalidInput(format!("invalid schema JSON/YAML: {e}"))))?;

    let mut warnings = Vec::new();
    let fault = req.fault_profile.as_ref();

    if let Some(paths) = root.get("paths").and_then(Value::as_object) {
        let mut rules = Vec::new();
        let mut path_keys: Vec<&String> = paths.keys().collect();
        path_keys.sort();
        let mut first_sample = json!({});

        for raw_path in path_keys {
            let Some(path_item) = paths.get(raw_path).and_then(Value::as_object) else { continue; };
            for method in ["get", "post", "put", "patch", "delete"] {
                let Some(op) = path_item.get(method) else { continue; };
                let (status, schema_opt) = pick_openapi_response(op);
                let sample = match schema_opt {
                    Some(s) => synthesize_value_from_schema(&root, s, "", 0),
                    None => json!({ "ok": true }),
                };
                if rules.is_empty() { first_sample = sample.clone(); }
                let full_path = join_base_path(&req.base_path, raw_path);
                let name = op.get("summary").and_then(Value::as_str).filter(|s| !s.trim().is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("{} {}", method.to_ascii_uppercase(), full_path));
                let id = format!("mock-oas-{}", rules.len() + 1);
                rules.push(build_rule(id, name, method, full_path, status, &sample, fault));
            }
        }
        if rules.is_empty() {
            warnings.push("OpenAPI document contained no supported HTTP operations under `paths`".into());
        }
        let sample_json = serde_json::to_string_pretty(&first_sample).unwrap_or_else(|_| "{}".into());
        return Ok(MockFromSchemaResponse {
            ok: true, source_kind: "openapi3".into(), rules, sample_json,
            fault_profile: req.fault_profile, warnings,
        });
    }

    let sample = synthesize_value_from_schema(&root, &root, "", 0);
    let sample_json = serde_json::to_string_pretty(&sample).unwrap_or_else(|_| "{}".into());
    let path = if req.base_path.trim().is_empty() { "/api/mock".into() } else { join_base_path("", &req.base_path) };
    let title = root.get("title").and_then(Value::as_str).unwrap_or("Schema Mock");
    let mut rules = vec![build_rule("mock-schema-get".into(), format!("GET {title}"), "GET", path.clone(), 200, &sample, fault)];
    if sample.is_object() {
        rules.push(build_rule("mock-schema-post".into(), format!("POST {title}"), "POST", path, 201, &sample, fault));
    }

    Ok(MockFromSchemaResponse {
        ok: true, source_kind: "json_schema".into(), rules, sample_json,
        fault_profile: req.fault_profile, warnings,
    })
}

#[cfg(test)]
#[path = "mock_from_schema_tests.rs"]
mod tests;
