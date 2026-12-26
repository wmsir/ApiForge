import type { AssertionResult, AuthConfig, EnvVariable, HttpRequestSpec, KeyValueItem } from "./api";
import type { CapturedWsFrame } from "./protocols";

export type ExtractorSource = "json_path" | "header" | "regex";

export interface ResponseExtractor {
  id: string;
  enabled: boolean;
  name: string;
  source: ExtractorSource;
  expression: string;
  targetVar: string;
  secret: boolean;
}

export interface ExtractedVarResult {
  extractorId: string;
  name: string;
  targetVar: string;
  source: ExtractorSource;
  expression: string;
  value: string | null;
  secret: boolean;
  matched: boolean;
  error: string | null;
}

export interface CollectionRunRequest {
  collectionId: string;
  collectionName?: string;
  requests?: HttpRequestSpec[];
  selectedRequestIds?: string[];
  envVariables?: EnvVariable[];
  delayMs: number;
  stopOnFailure: boolean;
  persistExtractedVars: boolean;
  collectionAuth?: AuthConfig | null;
  collectionHeaders?: KeyValueItem[] | null;
}

export interface CollectionRunProgress {
  runId: string;
  stepIndex: number;
  totalSteps: number;
  requestName: string;
  passed: boolean;
  status: number | null;
  durationMs: number;
}

export interface CollectionRunStepResult {
  stepIndex: number;
  requestId: string;
  requestName: string;
  method: string;
  resolvedUrl: string;
  status: number | null;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  passed: boolean;
  error: string | null;
  assertions: AssertionResult[];
  extractedVars: ExtractedVarResult[];
  responsePreview: string;
}

export interface CollectionRunReport {
  runId: string;
  collectionId: string;
  collectionName: string;
  cancelled: boolean;
  totalSteps: number;
  executedSteps: number;
  passedSteps: number;
  failedSteps: number;
  totalAssertions: number;
  passedAssertions: number;
  totalDurationMs: number;
  steps: CollectionRunStepResult[];
  finalVars: EnvVariable[];
  finalCollectionVars?: EnvVariable[];
  markdownReport: string;
  junitXml: string;
}

export type ExportFormat = "markdown" | "postman_v21" | "open_api30" | "http_file";

export interface ExportSpecResult {
  format: ExportFormat;
  suggestedFilename: string;
  mimeType: string;
  content: string;
}

export type EndpointStatusTag = "" | "developing" | "testing" | "completed" | "deprecated";

export interface ScriptTestResult {
  name: string;
  passed: boolean;
  error?: string;
}

export interface ScriptLogEntry {
  level: "log" | "info" | "warn" | "error";
  message: string;
  phase: "pre" | "post";
}

export interface ConsoleLogEntry {
  id: string;
  timestampMs: number;
  method: string;
  url: string;
  finalUrl: string;
  status: number | null;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  redirected?: boolean;
  sentHeaders: KeyValueItem[];
  responseHeaders: KeyValueItem[];
  responsePreview: string;
  scriptLogs: ScriptLogEntry[];
  scriptTests: ScriptTestResult[];
  error: string | null;
}

export interface StreamFrame {
  id: string;
  sessionId: string;
  protocol: "ws" | "sse" | string;
  direction: "in" | "out" | "sys" | string;
  eventType: string;
  payload: string;
  timestampMs: number;
}

export interface ProxyTrafficEntry {
  id: string;
  timestampMs: number;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  requestHeaders: KeyValueItem[];
  responseHeaders: KeyValueItem[];
  requestBodyPreview: string;
  responseBodyPreview: string;
  sizeBytes: number;
  protocol?: string;
  host?: string;
  contentType?: string;
  tags?: string[];
  processName?: string;
  wsFrames?: CapturedWsFrame[];
}

export interface ProxyStatus {
  running: boolean;
  port: number;
  capturedCount: number;
  mitmEnabled?: boolean;
  lanEnabled?: boolean;
  lanIp?: string;
  systemProxyEnabled?: boolean;
  activeRulesCount?: number;
  reverseProxyCount?: number;
  pendingBreakpoints?: number;
  throttleProfile?: string;
}

export interface MockRule {
  id: string;
  name: string;
  method: string;
  path: string;
  matchPrefix: boolean;
  status: number;
  delayMs: number;
  headers: KeyValueItem[];
  body: string;
  enabled: boolean;
  hitCount: number;
}

export interface MockServerStatus {
  running: boolean;
  port: number;
  rules: MockRule[];
}
