import type { AuthConfig, EndpointStatusTag, KeyValueItem, StoredCookie } from "./api";

export interface RealHttp3Request {
  url: string;
  method: string;
  headers?: KeyValueItem[];
  body?: string | null;
  timeoutMs?: number;
  verifyTls?: boolean;
}

export interface RealHttp3Response {
  ok: boolean;
  status: number;
  statusText: string;
  durationMs: number;
  quicHandshakeMs?: number | null;
  sizeBytes: number;
  headers: KeyValueItem[];
  body: string;
  negotiatedProtocol: string;
  fallbackUsed: boolean;
  alpn?: string | null;
  error?: string | null;
}

export interface SqliteNativeRequest {
  dbPath: string;
  sql: string;
  limit?: number | null;
  offset?: number | null;
  readOnly?: boolean;
}

export interface SqliteNativeResponse {
  ok: boolean;
  engine: string;
  durationMs: number;
  columns: string[];
  rows: unknown[];
  rowsAffected: number;
  totalCount?: number | null;
  pageLimit: number;
  pageOffset: number;
  mode: string;
  error?: string | null;
}

export interface OracleNativeSqlRequest {
  host: string;
  port?: number;
  serviceName: string;
  username: string;
  password: string;
  sql: string;
  timeoutMs?: number;
  useOrdsFallback?: boolean;
}

export type BrowserCookieSource = "netscape" | "json" | "header" | "firefox_sqlite";

export interface BrowserCookieImportRequest {
  source: BrowserCookieSource | string;
  content: string;
  domainFilter?: string | null;
  profilePath?: string | null;
}

export interface BrowserCookieImportResult {
  ok: boolean;
  source: string;
  importedCount: number;
  skippedCount: number;
  cookies: StoredCookie[];
  warnings: string[];
  summary: string;
  error?: string | null;
}

export interface LanCompanionConfig {
  port: number;
  deviceName: string;
  pin?: string | null;
}

export interface LanCompanionPeer {
  deviceId: string;
  name: string;
  platform: string;
  lastSeenMs: number;
  pushedTrafficCount: number;
}

export interface LanCompanionStatus {
  running: boolean;
  port: number;
  url: string;
  lanIp: string;
  pin: string;
  qrPayload: string;
  peers: LanCompanionPeer[];
  syncedTrafficCount: number;
  workspaceVersion: number;
}

export interface BrowserExtExportRequest {
  outputDir: string;
  companionPort: number;
  companionPin: string;
}

export interface BrowserExtExportResult {
  ok: boolean;
  outputDir: string;
  files: string[];
  summary: string;
  error?: string | null;
}

export interface OAuth2CallbackStartRequest {
  port: number;
  expectedState: string;
  timeoutSecs?: number;
}

export interface OAuth2CallbackResult {
  ok: boolean;
  redirectUri: string;
  code?: string | null;
  state?: string | null;
  error?: string | null;
  errorDescription?: string | null;
}

export interface OAuth2TokenSlot {
  id: string;
  name: string;
  accessToken: string;
  tokenType?: string;
  refreshToken?: string | null;
  scope?: string;
  expiresAtMs?: number | null;
  updatedAtMs: number;
}

export type AiSseProvider =
  | "openai" | "openai_responses" | "deepseek" | "anthropic" | "gemini" | "mcp" | "unknown";

export interface AiSseToolCall {
  id: string;
  name: string;
  argumentsText: string;
  parsedArguments?: unknown;
  index?: number;
}

export interface AiSseUsage {
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  reasoningTokens?: number | null;
}

export interface AiSseAggregatedState {
  provider: AiSseProvider;
  model: string | null;
  contentMarkdown: string;
  reasoningText: string;
  toolCalls: AiSseToolCall[];
  chunkCount: number;
  estimatedTokens: number;
  tokensPerSec: number | null;
  ttftMs: number | null;
  finishReason: string | null;
  usage: AiSseUsage | null;
  done: boolean;
  rawEventCount: number;
  mcpNotifications?: Array<{ method: string; params?: unknown }>;
}

export type CiPipelineTarget = "cloud_ci_yaml" | "gitlab_ci" | "jenkinsfile" | "shell";

export interface CiPipelineOptions {
  collectionPath: string;
  collectionName?: string;
  envPath?: string;
  envName?: string;
  junitReportPath?: string;
  htmlReportPath?: string;
  includeJunit?: boolean;
  includeHtml?: boolean;
  failOnError?: boolean;
  timeoutMs?: number;
  branch?: string;
  scheduleCron?: string;
  cliBinary?: string;
}

export interface CiPipelineOutput {
  target: CiPipelineTarget;
  label: string;
  filename: string;
  language: "yaml" | "groovy" | "bash";
  content: string;
  summary: string;
}

export type TrashedItemKind = "collection" | "request" | "folder";

export interface TrashedItem {
  id: string;
  kind: TrashedItemKind;
  name: string;
  collectionId?: string;
  collectionName?: string;
  folderPath?: string;
  deletedAtMs: number;
  expiresAtMs: number;
  payload: unknown;
}

export interface BatchMutationSpec {
  replaceBaseUrl?: { from: string; to: string };
  addHeader?: { key: string; value: string; overwrite?: boolean };
  removeHeader?: string;
  setStatusTag?: EndpointStatusTag;
  setAuthType?: AuthConfig["type"];
  setTimeoutMs?: number;
}

export interface RunHistoryPoint {
  id: string;
  runId: string;
  collectionId: string;
  collectionName: string;
  envName?: string;
  timestampMs: number;
  totalSteps: number;
  passedSteps: number;
  failedSteps: number;
  passRatePct: number;
  totalDurationMs: number;
  p95LatencyMs: number;
  failedRequestIds: string[];
}

export interface RunTrendStats {
  runCount: number;
  avgPassRatePct: number;
  latestPassRatePct: number;
  passRateDeltaPct: number;
  avgP95LatencyMs: number;
  latestP95LatencyMs: number;
  totalFailedRuns: number;
  maxP95LatencyMs: number;
  minP95LatencyMs: number;
}

export interface DdtGridDataset {
  name: string;
  columns: string[];
  rows: Record<string, string>[];
  sourceFormat?: "csv" | "json" | "manual";
}

export interface GrpcMetadataPreset {
  id: string;
  name: string;
  description?: string;
  entries: KeyValueItem[];
  rawText?: string;
  updatedAtMs: number;
}

export type WebRtcSignalingMode = "whip" | "whep" | "websocket" | "manual";

export interface WebRtcSignalingPreset {
  id: string;
  name: string;
  mode: WebRtcSignalingMode;
  endpointUrl: string;
  authHeader?: string;
  iceServers: string[];
  enableDataChannel: boolean;
  enableAudio: boolean;
  enableVideo: boolean;
}

export interface ScriptVarDiff {
  key: string;
  before: string | null;
  after: string | null;
  scope: "environment" | "globals" | "collection" | "variables" | string;
}

export interface ScriptTraceEntry {
  id: string;
  phase: "pre" | "http" | "post" | string;
  label: string;
  durationMs: number;
  status: "ok" | "error" | "skipped" | string;
  detail?: string;
  timestampMs?: number;
}

export interface TrayStatus {
  available: boolean;
  visible: boolean;
  systemProxyEnabled: boolean;
  proxyPort?: number | null;
  tooltip?: string;
}

export interface CliEsScriptEvalRequest {
  script: string;
  responseStatus?: number;
  responseBody?: string;
  responseHeadersJson?: string;
  envVars?: Record<string, string>;
}

export interface CliEsScriptEvalResult {
  ok: boolean;
  tests: Array<{ name: string; passed: boolean; error?: string | null }>;
  logs: string[];
  envUpdates: Record<string, string>;
  nextRequest?: string | null;
  varDiffs: ScriptVarDiff[];
  error?: string | null;
}
