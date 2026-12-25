import type { HttpRequestSpec, KeyValueItem } from "./api";
import type { MonitorScheduleV2 } from "./v029";

export interface AkamaiEdgeGridAuthConfig {
  type: "akamai_edgegrid";
  clientToken: string;
  clientSecret: string;
  accessToken: string;
  headersToSign: string;
}

export interface OAuth2AutoRefreshConfig {
  enabled: boolean;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  scope: string;
  expiresAtMs: number | null;
  envVarName: string;
  verifyTls: boolean;
}

export type KafkaAction = "metadata" | "produce" | "consume";

export interface KafkaActionRequest {
  host: string;
  port?: number;
  action: KafkaAction;
  topic?: string;
  partition?: number;
  key?: string;
  payload?: string;
  offset?: number;
  maxMessages?: number;
  useTls?: boolean;
  verifyTls?: boolean;
  timeoutMs?: number;
}

export interface KafkaMessageItem {
  offset: number;
  key: string;
  value: string;
  sizeBytes: number;
}

export interface KafkaActionResponse {
  ok: boolean;
  action: string;
  durationMs: number;
  summary: string;
  baseOffset?: number | null;
  brokers?: unknown;
  topics?: unknown;
  messages: KafkaMessageItem[];
  error?: string | null;
}

export interface DubboInvokeRequest {
  host: string;
  port?: number;
  service: string;
  version?: string;
  method: string;
  paramTypes?: string;
  argsJson?: string;
  attachmentsJson?: string;
  timeoutMs?: number;
}

export interface DubboInvokeResponse {
  ok: boolean;
  statusCode: number;
  durationMs: number;
  result: unknown;
  rawText: string;
  error?: string | null;
}

export interface SocketIoConnectRequest {
  url: string;
  namespace?: string;
  authJson?: string;
  headers?: KeyValueItem[];
}

export interface SocketIoEmitRequest {
  sessionId: string;
  event: string;
  payloadJson?: string;
}

export interface SocketIoFrame {
  id: string;
  sessionId: string;
  direction: "in" | "out" | "system" | string;
  namespace: string;
  event: string;
  payload: string;
  packetType: string;
  sizeBytes: number;
  timestampMs: number;
}

export type SmtpTlsMode = "starttls" | "implicit" | "none";

export interface SmtpAlertConfig {
  enabled: boolean;
  host: string;
  port: number;
  tlsMode: SmtpTlsMode;
  verifyTls: boolean;
  username: string;
  password: string;
  from: string;
  to: string;
}

export interface SmtpEmailRequest {
  host: string;
  port?: number;
  tlsMode: SmtpTlsMode;
  verifyTls?: boolean;
  username?: string;
  password?: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  timeoutMs?: number;
}

export interface SmtpEmailResponse {
  ok: boolean;
  durationMs: number;
  summary: string;
  error?: string | null;
}

export interface MonitorScheduleV3 extends MonitorScheduleV2 {
  smtp?: SmtpAlertConfig;
}

export interface GitBranchInfo {
  current: string;
  local: string[];
  remote: string[];
  merging: boolean;
  conflicts: string[];
}

export interface GitMergeResult {
  ok: boolean;
  summary: string;
  conflicts: string[];
}

export type GitResolveAction = "ours" | "theirs" | "stage" | "unstage" | "abort";

export interface ProxiedCommandRequest {
  command: string;
  proxyPort: number;
  caCertPath?: string;
  cwd?: string;
  timeoutMs?: number;
}

export interface ProxiedCommandResponse {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface LanShareStatus {
  running: boolean;
  port: number;
  url: string;
  localUrl: string;
  title: string;
  hits: number;
}

export type PluginHookPhase = "before_request" | "after_response" | "both";

export interface WorkspacePlugin {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  enabled: boolean;
  phase: PluginHookPhase;
  code: string;
  updatedAt: number;
}

export interface PluginExecOutcome {
  request: HttpRequestSpec;
  logs: string[];
  errors: string[];
  ranPlugins: string[];
}
