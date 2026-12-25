use serde::{Deserialize, Serialize};

pub use crate::models_ext::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeyValueItem {
    pub key: String,
    pub value: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AuthConfig {
    #[default]
    None,
    Inherit,
    Bearer {
        token: String,
    },
    Basic {
        username: String,
        password: String,
    },
    ApiKey {
        key: String,
        value: String,
        #[serde(default = "default_header_loc")]
        in_location: String,
    },
    AwsSigV4 {
        access_key: String,
        secret_key: String,
        region: String,
        service: String,
        #[serde(default)]
        session_token: String,
    },
    JwtBearer {
        secret: String,
        #[serde(default = "default_jwt_alg")]
        algorithm: String,
        #[serde(default)]
        payload: String,
        #[serde(default = "default_jwt_prefix")]
        header_prefix: String,
        #[serde(default = "default_header_loc")]
        in_location: String,
        #[serde(default = "default_jwt_query_param")]
        query_param: String,
    },
    Digest {
        username: String,
        password: String,
        #[serde(default)]
        realm: String,
        #[serde(default = "default_digest_alg")]
        algorithm: String,
    },
    Hawk {
        id: String,
        key: String,
        #[serde(default = "default_hawk_alg")]
        algorithm: String,
        #[serde(default)]
        ext: String,
    },
    Ntlm {
        username: String,
        password: String,
        #[serde(default)]
        domain: String,
        #[serde(default)]
        workstation: String,
    },
    #[serde(rename = "oauth1", rename_all = "camelCase")]
    OAuth1 {
        consumer_key: String,
        consumer_secret: String,
        #[serde(default)] token: String,
        #[serde(default)] token_secret: String,
        #[serde(default = "default_oauth1_sig")] signature_method: String,
        #[serde(default)] realm: String,
    },
    #[serde(rename = "akamai_edgegrid", rename_all = "camelCase")]
    AkamaiEdgeGrid {
        client_token: String,
        client_secret: String,
        access_token: String,
        #[serde(default)] headers_to_sign: String,
    },
}

fn default_header_loc() -> String { "header".to_string() }
fn default_jwt_alg() -> String { "HS256".to_string() }
fn default_jwt_prefix() -> String { "Bearer".to_string() }
fn default_jwt_query_param() -> String { "token".to_string() }
fn default_digest_alg() -> String { "MD5".to_string() }
fn default_hawk_alg() -> String { "sha256".to_string() }
fn default_oauth1_sig() -> String { "HMAC-SHA1".to_string() }

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum BodyConfig {
    #[default]
    None,
    Json {
        content: String,
    },
    Raw {
        content: String,
        content_type: String,
    },
    Form {
        fields: Vec<KeyValueItem>,
    },
    Multipart {
        fields: Vec<MultipartField>,
    },
    Graphql {
        query: String,
        variables: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AssertionKind {
    StatusEquals,
    StatusIn,
    DurationLt,
    BodyContains,
    BodyMatchesRegex,
    HeaderExists,
    HeaderEquals,
    JsonFieldEquals,
    JsonFieldNotEquals,
    JsonFieldExists,
    JsonArrayLength,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssertionRule {
    pub id: String,
    pub kind: AssertionKind,
    #[serde(default)]
    pub target: String,
    pub expected: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssertionResult {
    pub rule_id: String,
    pub kind: AssertionKind,
    pub target: String,
    pub expected: String,
    pub actual: String,
    pub passed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestSpec {
    pub id: String,
    pub name: String,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub path_params: Vec<KeyValueItem>,
    #[serde(default)]
    pub params: Vec<KeyValueItem>,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub auth: AuthConfig,
    #[serde(default)]
    pub body: BodyConfig,
    #[serde(default)]
    pub assertions: Vec<AssertionRule>,
    #[serde(default)]
    pub extractors: Vec<ResponseExtractor>,
    #[serde(default)]
    pub examples: Vec<SavedResponseExample>,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_true")]
    pub follow_redirects: bool,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
    #[serde(default = "default_true")]
    pub use_cookie_jar: bool,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub pre_request_script: String,
    #[serde(default)]
    pub post_response_script: String,
    #[serde(default)]
    pub status_tag: String,
}

fn default_timeout_ms() -> u64 {
    15_000
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponseData {
    pub status: u16,
    pub status_text: String,
    pub duration_ms: u64,
    pub size_bytes: usize,
    pub headers: Vec<KeyValueItem>,
    pub body: String,
    pub content_type: String,
    pub final_url: String,
    pub assertions: Vec<AssertionResult>,
    #[serde(default)]
    pub extracted_vars: Vec<ExtractedVarResult>,
    #[serde(default)]
    pub cookies: Vec<ResponseCookie>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub sent_headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub sent_method: String,
    #[serde(default)]
    pub redirected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionFile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub auth: AuthConfig,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub requests: Vec<HttpRequestSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvVariable {
    pub key: String,
    pub value: String,
    #[serde(default)]
    pub secret: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentProfile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub variables: Vec<EnvVariable>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentsFile {
    pub active_id: String,
    pub profiles: Vec<EnvironmentProfile>,
    #[serde(default)]
    pub globals: Vec<EnvVariable>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub method: String,
    pub url: String,
    pub status: u16,
    pub duration_ms: u64,
    pub size_bytes: usize,
    pub request: HttpRequestSpec,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamFrame {
    pub id: String,
    pub session_id: String,
    pub protocol: String,
    pub direction: String,
    pub event_type: String,
    pub payload: String,
    pub timestamp_ms: u64,
}

pub use crate::models_proxy::{
    BreakpointDecision, BreakpointPauseEvent, BreakpointPhase, BreakpointRule, CaCertInfo,
    GatewayAction, GatewayRule, MirrorRule, ProxyRulesBundle, ProxyStartOptions, ProxyStatus,
    ProxyTrafficEntry, ReverseProxyRule, ReverseProxyRuntimeStatus, RewriteMode, RewriteRule,
    ThrottleConfig,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockRule {
    pub id: String,
    pub name: String,
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub match_prefix: bool,
    pub status: u16,
    #[serde(default)]
    pub delay_ms: u64,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    pub body: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub hit_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MockServerStatus {
    pub running: bool,
    pub port: u16,
    pub rules: Vec<MockRule>,
}
