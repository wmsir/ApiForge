import type { Locale } from "../i18n";
import type { ExtractedVarResult, ResponseExtractor } from "./runner";

export * from "./runner";
export type { Locale };

export type ThemeMode = "light" | "eyecare" | "dark";
export type WorkbenchMode = "http" | "runner" | "stream" | "proxy" | "mock" | "benchmark";

export interface KeyValueItem {
  key: string;
  value: string;
  enabled: boolean;
}

export type AuthConfig =
  | { type: "none" }
  | { type: "bearer"; token: string }
  | { type: "basic"; username: string; password: string }
  | { type: "api_key"; key: string; value: string; in_location: "header" | "query" };

export type BodyConfig =
  | { mode: "none" }
  | { mode: "json"; content: string }
  | { mode: "raw"; content: string; content_type: string }
  | { mode: "form"; fields: KeyValueItem[] }
  | { mode: "graphql"; query: string; variables: string };

export type AssertionKind =
  | "status_equals"
  | "duration_lt"
  | "body_contains"
  | "header_exists"
  | "json_field_equals";

export interface AssertionRule {
  id: string;
  kind: AssertionKind;
  target: string;
  expected: string;
  enabled: boolean;
}

export interface AssertionResult {
  ruleId: string;
  kind: AssertionKind;
  target: string;
  expected: string;
  actual: string;
  passed: boolean;
}

export interface HttpRequestSpec {
  id: string;
  name: string;
  method: string;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: AuthConfig;
  body: BodyConfig;
  assertions: AssertionRule[];
  extractors?: ResponseExtractor[];
  timeoutMs: number;
  followRedirects: boolean;
}

export interface HttpResponseData {
  status: number;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  headers: KeyValueItem[];
  body: string;
  contentType: string;
  finalUrl: string;
  assertions: AssertionResult[];
  extractedVars?: ExtractedVarResult[];
  truncated?: boolean;
}

export interface CollectionFile {
  id: string;
  name: string;
  fileName: string;
  description: string;
  requests: HttpRequestSpec[];
}

export interface EnvVariable {
  key: string;
  value: string;
  secret: boolean;
  enabled: boolean;
}

export interface EnvironmentProfile {
  id: string;
  name: string;
  variables: EnvVariable[];
}

export interface EnvironmentsFile {
  activeId: string;
  profiles: EnvironmentProfile[];
}

export interface WorkspaceSnapshot {
  workspacePath: string;
  collections: CollectionFile[];
  environments: EnvironmentsFile;
}

export interface HistoryEntry {
  id: string;
  timestampMs: number;
  method: string;
  url: string;
  status: number;
  durationMs: number;
  sizeBytes: number;
  request: HttpRequestSpec;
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
}

export interface ProxyStatus {
  running: boolean;
  port: number;
  capturedCount: number;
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

export interface BenchmarkConfig {
  request: HttpRequestSpec;
  concurrency: number;
  totalRequests: number;
  envVariables: EnvVariable[];
}

export interface BenchmarkProgress {
  runId: string;
  completed: number;
  total: number;
  succeeded: number;
  failed: number;
  elapsedMs: number;
  currentQps: number;
}

export interface BenchmarkReport {
  runId: string;
  cancelled: boolean;
  totalRequests: number;
  completed: number;
  succeeded: number;
  failed: number;
  elapsedMs: number;
  qps: number;
  minMs: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  statusHistogram: Record<string, number>;
}

export interface LicenseStatus {
  state: "free" | "active" | "expired";
  edition: "pro" | "business" | null;
  licenseId: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  seats: number | null;
  devKeyBuild: boolean;
}

export interface AppSettings {
  theme: ThemeMode;
  locale: Locale;
  workspacePath: string;
  defaultTimeoutMs: number;
  followRedirects: boolean;
  proxyPort: number;
  mockPort: number;
  proxyExcludeHosts: string[];
  autoCheckUpdates: boolean;
  telemetryEnabled: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  identifier: string;
  workspacePath: string;
}

export interface RuntimeInfo {
  os: string;
  arch: string;
  version: string;
  channel: string;
  telemetryOptOut: boolean;
}
