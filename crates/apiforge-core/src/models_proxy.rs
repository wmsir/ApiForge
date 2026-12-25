use serde::{Deserialize, Serialize};

use crate::models::KeyValueItem;
pub use crate::net::proxy_ca_install::UpstreamProxyConfig;
pub use crate::net::proxy_script::{ProxyScriptEvalEvent, ProxyScriptEvalResult, ProxyScriptRule};
pub use crate::net::proxy_ws_capture::CapturedWsFrame;

fn default_true() -> bool {
    true
}

fn default_proxy_port() -> u16 {
    8899
}

fn default_block_status() -> u16 {
    403
}

fn default_throttle_profile() -> String {
    "off".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStartOptions {
    #[serde(default = "default_proxy_port")]
    pub port: u16,
    #[serde(default = "default_true")]
    pub mitm_enabled: bool,
    #[serde(default)]
    pub lan_enabled: bool,
    #[serde(default)]
    pub system_proxy: bool,
}

impl Default for ProxyStartOptions {
    fn default() -> Self {
        Self {
            port: default_proxy_port(),
            mitm_enabled: true,
            lan_enabled: false,
            system_proxy: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RewriteMode {
    Redirect,
    ReplaceRequest,
    ReplaceResponse,
    ModifyRequest,
    ModifyResponse,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RewriteRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub url_pattern: String,
    #[serde(default)]
    pub method: String,
    pub mode: RewriteMode,
    #[serde(default)]
    pub target_url: String,
    #[serde(default)]
    pub status_override: Option<u16>,
    #[serde(default)]
    pub set_headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub remove_headers: Vec<String>,
    #[serde(default)]
    pub set_query: Vec<KeyValueItem>,
    #[serde(default)]
    pub remove_query: Vec<String>,
    #[serde(default)]
    pub body_replacement: String,
    #[serde(default)]
    pub body_find: String,
    #[serde(default)]
    pub body_replace: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub source_host: String,
    pub target_host: String,
    #[serde(default)]
    pub target_scheme: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GatewayAction {
    Block,
    Allow,
    Suspend,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub url_pattern: String,
    #[serde(default)]
    pub method: String,
    pub action: GatewayAction,
    #[serde(default = "default_block_status")]
    pub block_status: u16,
    #[serde(default)]
    pub block_body: String,
    #[serde(default)]
    pub suspend_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BreakpointPhase {
    Request,
    Response,
    Both,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakpointRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub url_pattern: String,
    #[serde(default)]
    pub method: String,
    pub phase: BreakpointPhase,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakpointPauseEvent {
    pub id: String,
    pub phase: String,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub status: Option<u16>,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub body: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakpointDecision {
    pub id: String,
    pub action: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub status: Option<u16>,
    #[serde(default)]
    pub headers: Option<Vec<KeyValueItem>>,
    #[serde(default)]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThrottleConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_throttle_profile")]
    pub profile: String,
    #[serde(default)]
    pub latency_ms: u64,
    #[serde(default)]
    pub download_kbps: u64,
    #[serde(default)]
    pub upload_kbps: u64,
    #[serde(default)]
    pub drop_rate_pct: u8,
}

impl Default for ThrottleConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            profile: default_throttle_profile(),
            latency_ms: 0,
            download_kbps: 0,
            upload_kbps: 0,
            drop_rate_pct: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReverseProxyRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub listen_port: u16,
    pub target_url: String,
    #[serde(default = "default_true")]
    pub rewrite_host: bool,
    #[serde(default)]
    pub enable_cors: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReverseProxyRuntimeStatus {
    pub id: String,
    pub listen_port: u16,
    pub target_url: String,
    pub running: bool,
    pub request_count: u64,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRulesBundle {
    #[serde(default)]
    pub rewrite_rules: Vec<RewriteRule>,
    #[serde(default)]
    pub mirror_rules: Vec<MirrorRule>,
    #[serde(default)]
    pub gateway_rules: Vec<GatewayRule>,
    #[serde(default)]
    pub breakpoint_rules: Vec<BreakpointRule>,
    #[serde(default)]
    pub throttle: ThrottleConfig,
    #[serde(default)]
    pub reverse_proxies: Vec<ReverseProxyRule>,
    #[serde(default)]
    pub script_rules: Vec<ProxyScriptRule>,
    #[serde(default)]
    pub upstream_proxy: UpstreamProxyConfig,
}

impl ProxyRulesBundle {
    pub fn active_count(&self) -> usize {
        self.rewrite_rules.iter().filter(|r| r.enabled).count()
            + self.mirror_rules.iter().filter(|r| r.enabled).count()
            + self.gateway_rules.iter().filter(|r| r.enabled).count()
            + self.breakpoint_rules.iter().filter(|r| r.enabled).count()
            + self.script_rules.iter().filter(|r| r.enabled).count()
            + usize::from(self.throttle.enabled)
            + usize::from(self.upstream_proxy.enabled)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaCertInfo {
    pub common_name: String,
    pub sha256_fingerprint: String,
    pub pem: String,
    pub cert_path: String,
    pub not_after: String,
    pub lan_ip: String,
    pub download_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTrafficEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub method: String,
    pub url: String,
    pub status: u16,
    pub duration_ms: u64,
    pub request_headers: Vec<KeyValueItem>,
    pub response_headers: Vec<KeyValueItem>,
    pub request_body_preview: String,
    pub response_body_preview: String,
    pub size_bytes: usize,
    #[serde(default)]
    pub protocol: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub process_name: String,
    #[serde(default)]
    pub ws_frames: Vec<CapturedWsFrame>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    pub running: bool,
    pub port: u16,
    pub captured_count: usize,
    #[serde(default)]
    pub mitm_enabled: bool,
    #[serde(default)]
    pub lan_enabled: bool,
    #[serde(default)]
    pub lan_ip: String,
    #[serde(default)]
    pub system_proxy_enabled: bool,
    #[serde(default)]
    pub active_rules_count: usize,
    #[serde(default)]
    pub reverse_proxy_count: usize,
    #[serde(default)]
    pub pending_breakpoints: usize,
    #[serde(default)]
    pub throttle_profile: String,
}
