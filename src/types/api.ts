import type { Locale } from "../i18n";
import type { ExtractedVarResult, ResponseExtractor } from "./runner";

export * from "./runner";
export type { Locale };

export type ThemeMode = "light" | "eyecare" | "dark";
export type WorkbenchMode =
  | "http"
  | "runner"
  | "stream"
  | "proxy"
  | "mock"
  | "benchmark"
  | "mcp";

export interface KeyValueItem {
  key: string;
  value: string;
  enabled: boolean;
}

export interface MultipartField {
  key: string;
  value: string;
  fieldType: "text" | "file";
  contentType: string;
  enabled: boolean;
}

export type AuthConfig =
  | { type: "none" }
  | { type: "inherit" }
  | { type: "bearer"; token: string }
  | { type: "basic"; username: string; password: string }
  | { type: "api_key"; key: string; value: string; in_location: "header" | "query" }
  | {
      type: "aws_sigv4";
      access_key: string;
      secret_key: string;
      region: string;
      service: string;
      session_token: string;
    };

export interface OAuth2TokenRequest {
  tokenUrl: string;
  grantType: "client_credentials" | "password";
  clientId: string;
  clientSecret: string;
  scope: string;
  username: string;
  password: string;
  envVariables: EnvVariable[];
  verifyTls: boolean;
}

export interface OAuth2TokenResponse {
  accessToken: string;
  tokenType: string;
  expiresIn?: number | null;
  scope?: string | null;
}

export type BodyConfig =
  | { mode: "none" }
  | { mode: "json"; content: string }
  | { mode: "raw"; content: string; content_type: string }
  | { mode: "form"; fields: KeyValueItem[] }
  | { mode: "multipart"; fields: MultipartField[] }
  | { mode: "graphql"; query: string; variables: string };

export type AssertionKind =
  | "status_equals"
  | "status_in"
  | "duration_lt"
  | "body_contains"
  | "body_matches_regex"
  | "header_exists"
  | "header_equals"
  | "json_field_equals"
  | "json_field_not_equals"
  | "json_field_exists"
  | "json_array_length";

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

export interface ResponseCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
}

export interface StoredCookie {
  id: string;
  name: string;
  value: string;
  domain: string;
  path: string;
  expiresAtMs: number | null;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
}

export interface SavedResponseExample {
  id: string;
  name: string;
  status: number;
  statusText: string;
  contentType: string;
  headers: KeyValueItem[];
  body: string;
  createdAtMs: number;
}

export interface HttpRequestSpec {
  id: string;
  name: string;
  method: string;
  url: string;
  pathParams?: KeyValueItem[];
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: AuthConfig;
  body: BodyConfig;
  assertions: AssertionRule[];
  extractors?: ResponseExtractor[];
  examples?: SavedResponseExample[];
  timeoutMs: number;
  followRedirects: boolean;
  verifyTls?: boolean;
  useCookieJar?: boolean;
  description?: string;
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
  cookies?: ResponseCookie[];
  sentHeaders?: KeyValueItem[];
  sentMethod?: string;
  redirected?: boolean;
}

export interface CollectionFile {
  id: string;
  name: string;
  fileName: string;
  description: string;
  auth?: AuthConfig;
  headers?: KeyValueItem[];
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
