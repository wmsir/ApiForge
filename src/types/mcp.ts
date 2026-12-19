import type { EnvVariable, KeyValueItem } from "./api";

export interface McpServerConfig {
  port: number;
  allowWrite: boolean;
  allowExecute: boolean;
  allowedHosts: string[];
  blockPrivateMetadata: boolean;
  maxRequestsPerMin: number;
}

export interface McpServerStatus {
  running: boolean;
  port: number;
  endpointUrl: string;
  authToken: string;
  config: McpServerConfig;
  activeSessions: number;
  totalRequests: number;
  rejectedRequests: number;
}

export interface McpAuditEntry {
  id: string;
  timestampMs: number;
  method: string;
  toolName: string | null;
  status: string;
  durationMs: number;
  summary: string;
}

export interface McpClientConnectRequest {
  url: string;
  headers: KeyValueItem[];
  envVariables: EnvVariable[];
  timeoutMs: number;
  verifyTls: boolean;
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpResourceInfo {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptInfo {
  name: string;
  description: string;
  arguments: Record<string, unknown>[];
}

export interface McpClientSessionInfo {
  sessionId: string;
  url: string;
  serverName: string;
  serverVersion: string;
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  tools: McpToolInfo[];
  resources: McpResourceInfo[];
  prompts: McpPromptInfo[];
}

export interface McpClientCallResult {
  ok: boolean;
  durationMs: number;
  content: unknown;
  rawJson: string;
  error: string | null;
  truncated: boolean;
}

export interface McpClientLogEntry {
  id: string;
  timestampMs: number;
  direction: string;
  method: string;
  durationMs: number | null;
  payload: string;
}

export const DEFAULT_MCP_SERVER_CONFIG: McpServerConfig = {
  port: 9199,
  allowWrite: false,
  allowExecute: false,
  allowedHosts: [],
  blockPrivateMetadata: true,
  maxRequestsPerMin: 120,
};
