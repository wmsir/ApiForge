use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::models::{AssertionResult, AuthConfig, EnvVariable, HttpRequestSpec, KeyValueItem};

fn default_true_ext() -> bool {
    true
}

fn default_field_type() -> String {
    "text".to_string()
}

fn default_cookie_path() -> String {
    "/".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MultipartField {
    pub key: String,
    #[serde(default)]
    pub value: String,
    #[serde(default = "default_field_type")]
    pub field_type: String,
    #[serde(default)]
    pub content_type: String,
    #[serde(default = "default_true_ext")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredCookie {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub value: String,
    pub domain: String,
    #[serde(default = "default_cookie_path")]
    pub path: String,
    #[serde(default)]
    pub expires_at_ms: Option<u64>,
    #[serde(default)]
    pub http_only: bool,
    #[serde(default)]
    pub secure: bool,
    #[serde(default)]
    pub same_site: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResponseCookie {
    pub name: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub domain: String,
    #[serde(default = "default_cookie_path")]
    pub path: String,
    #[serde(default)]
    pub expires: String,
    #[serde(default)]
    pub http_only: bool,
    #[serde(default)]
    pub secure: bool,
    #[serde(default)]
    pub same_site: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExtractorSource {
    JsonPath,
    Header,
    Regex,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResponseExtractor {
    pub id: String,
    #[serde(default = "default_true_ext")]
    pub enabled: bool,
    #[serde(default)]
    pub name: String,
    pub source: ExtractorSource,
    pub expression: String,
    pub target_var: String,
    #[serde(default)]
    pub secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedVarResult {
    pub extractor_id: String,
    pub name: String,
    pub target_var: String,
    pub source: ExtractorSource,
    pub expression: String,
    pub value: Option<String>,
    pub secret: bool,
    pub matched: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRunRequest {
    pub collection_id: String,
    #[serde(default)]
    pub collection_name: String,
    #[serde(default)]
    pub requests: Vec<HttpRequestSpec>,
    #[serde(default)]
    pub selected_request_ids: Vec<String>,
    #[serde(default)]
    pub env_variables: Vec<EnvVariable>,
    #[serde(default)]
    pub delay_ms: u64,
    #[serde(default)]
    pub stop_on_failure: bool,
    #[serde(default)]
    pub persist_extracted_vars: bool,
    #[serde(default)]
    pub collection_auth: Option<AuthConfig>,
    #[serde(default)]
    pub collection_headers: Option<Vec<KeyValueItem>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRunProgress {
    pub run_id: String,
    pub step_index: usize,
    pub total_steps: usize,
    pub request_name: String,
    pub passed: bool,
    pub status: Option<u16>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRunStepResult {
    pub step_index: usize,
    pub request_id: String,
    pub request_name: String,
    pub method: String,
    pub resolved_url: String,
    pub status: Option<u16>,
    pub status_text: String,
    pub duration_ms: u64,
    pub size_bytes: usize,
    pub passed: bool,
    pub error: Option<String>,
    pub assertions: Vec<AssertionResult>,
    pub extracted_vars: Vec<ExtractedVarResult>,
    pub response_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRunReport {
    pub run_id: String,
    pub collection_id: String,
    pub collection_name: String,
    pub cancelled: bool,
    pub total_steps: usize,
    pub executed_steps: usize,
    pub passed_steps: usize,
    pub failed_steps: usize,
    pub total_assertions: usize,
    pub passed_assertions: usize,
    pub total_duration_ms: u64,
    pub steps: Vec<CollectionRunStepResult>,
    pub final_vars: Vec<EnvVariable>,
    pub markdown_report: String,
    pub junit_xml: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedResponseExample {
    pub id: String,
    pub name: String,
    pub status: u16,
    #[serde(default)]
    pub status_text: String,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    Markdown,
    PostmanV21,
    OpenApi30,
    HttpFile,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSpecResult {
    pub format: ExportFormat,
    pub suggested_filename: String,
    pub mime_type: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2TokenRequest {
    pub token_url: String,
    pub grant_type: String,
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub client_secret: String,
    #[serde(default)]
    pub scope: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub env_variables: Vec<EnvVariable>,
    #[serde(default = "default_true_ext")]
    pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2RefreshRequest {
    pub token_url: String,
    #[serde(default)]
    pub client_id: String,
    #[serde(default)]
    pub client_secret: String,
    pub refresh_token: String,
    #[serde(default)]
    pub scope: String,
    #[serde(default)]
    pub env_variables: Vec<EnvVariable>,
    #[serde(default = "default_true_ext")]
    pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OAuth2TokenResponse {
    pub access_token: String,
    pub token_type: String,
    #[serde(default)]
    pub expires_in: Option<u64>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub refresh_token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkConfig {
    pub request: HttpRequestSpec,
    pub concurrency: usize,
    pub total_requests: usize,
    #[serde(default)]
    pub env_variables: Vec<EnvVariable>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkProgress {
    pub run_id: String,
    pub completed: usize,
    pub total: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub elapsed_ms: u64,
    pub current_qps: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkReport {
    pub run_id: String,
    pub cancelled: bool,
    pub total_requests: usize,
    pub completed: usize,
    pub succeeded: usize,
    pub failed: usize,
    pub elapsed_ms: u64,
    pub qps: f64,
    pub min_ms: f64,
    pub avg_ms: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub max_ms: f64,
    pub status_histogram: BTreeMap<String, usize>,
}
