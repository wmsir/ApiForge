use serde::{Deserialize, Serialize};

use crate::models::{EnvVariable, KeyValueItem};

pub const DEFAULT_MCP_PORT: u16 = 9199;
pub const DEFAULT_MCP_RATE_LIMIT: u32 = 120;
pub const DEFAULT_MCP_CLIENT_TIMEOUT_MS: u64 = 30_000;

fn default_mcp_port() -> u16 {
    DEFAULT_MCP_PORT
}

fn default_true() -> bool {
    true
}

fn default_max_rpm() -> u32 {
    DEFAULT_MCP_RATE_LIMIT
}

fn default_client_timeout_ms() -> u64 {
    DEFAULT_MCP_CLIENT_TIMEOUT_MS
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    #[serde(default = "default_mcp_port")]
    pub port: u16,
    #[serde(default)]
    pub allow_write: bool,
    #[serde(default)]
    pub allow_execute: bool,
    #[serde(default)]
    pub allowed_hosts: Vec<String>,
    #[serde(default = "default_true")]
    pub block_private_metadata: bool,
    #[serde(default = "default_max_rpm")]
    pub max_requests_per_min: u32,
}

impl Default for McpServerConfig {
    fn default() -> Self {
        Self {
            port: DEFAULT_MCP_PORT,
            allow_write: false,
            allow_execute: false,
            allowed_hosts: Vec::new(),
            block_private_metadata: true,
            max_requests_per_min: DEFAULT_MCP_RATE_LIMIT,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub running: bool,
    pub port: u16,
    pub endpoint_url: String,
    pub auth_token: String,
    pub config: McpServerConfig,
    pub active_sessions: usize,
    pub total_requests: u64,
    pub rejected_requests: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuditEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub method: String,
    pub tool_name: Option<String>,
    pub status: String,
    pub duration_ms: u64,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientConnectRequest {
    pub url: String,
    #[serde(default)]
    pub headers: Vec<KeyValueItem>,
    #[serde(default)]
    pub env_variables: Vec<EnvVariable>,
    #[serde(default = "default_client_timeout_ms")]
    pub timeout_ms: u64,
    #[serde(default = "default_true")]
    pub verify_tls: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub input_schema: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpResourceInfo {
    pub uri: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub mime_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpPromptInfo {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub arguments: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientSessionInfo {
    pub session_id: String,
    pub url: String,
    pub server_name: String,
    pub server_version: String,
    pub protocol_version: String,
    pub capabilities: serde_json::Value,
    pub tools: Vec<McpToolInfo>,
    pub resources: Vec<McpResourceInfo>,
    pub prompts: Vec<McpPromptInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientCallResult {
    pub ok: bool,
    pub duration_ms: u64,
    pub content: serde_json::Value,
    pub raw_json: String,
    pub error: Option<String>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientLogEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub direction: String,
    pub method: String,
    pub duration_ms: Option<u64>,
    pub payload: String,
}
