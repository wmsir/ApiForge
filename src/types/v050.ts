import type { HttpRequestSpec, KeyValueItem, ProxyTrafficEntry } from "./api";

export type EndpointLifecycleStatus = "developing" | "testing" | "published" | "deprecated";

export interface EndpointRevision {
  id: string; requestId: string; timestampMs: number;
  author: string; note: string; snapshot: HttpRequestSpec;
}

export type SchemaFieldType = "string" | "number" | "integer" | "boolean" | "object" | "array" | "ref";

export interface SchemaFieldDef {
  name: string; type: SchemaFieldType; required?: boolean;
  description?: string; example?: string; mockRule?: string;
  refId?: string; children?: SchemaFieldDef[];
}

export interface SchemaModelDef {
  id: string; name: string; description: string;
  allOfIds?: string[]; oneOfIds?: string[];
  fields: SchemaFieldDef[]; updatedAt: number;
}

export type DagBranchKind = "next" | "true" | "false";

export interface DagBranchEdge {
  toId: string; branch: DagBranchKind; varMapping?: Record<string, string>;
}

export interface ScenarioStage {
  id: string; label: string; durationSec: number; targetVus: number;
}

export interface ScenarioBucket {
  sec: number; vus: number; rps: number;
  p50Ms: number; p95Ms: number; p99Ms: number;
  errorRate: number; total: number; errors: number;
}

export interface ScenarioRunConfig {
  name: string; requestIds: string[]; stages: ScenarioStage[]; maxTotalRequests: number;
}

export interface ScenarioRunReport {
  name: string; totalRequests: number; totalErrors: number; avgRps: number;
  p50Ms: number; p95Ms: number; p99Ms: number; durationMs: number;
  buckets: ScenarioBucket[];
}

export interface BrowserLaunchRequest {
  proxyPort: number; browser: string; startUrl: string; ignoreCertErrors: boolean;
}

export interface BrowserLaunchResult {
  ok: boolean; browser: string; pid?: number | null;
  profileDir: string; summary: string; error?: string | null;
}

export interface TeamHubRevision {
  id: string; collectionId: string; collectionName: string; revision: number;
  author: string; role: string; timestampMs: number; requestCount: number;
}

export interface AmqpActionRequest {
  host: string; port: number; vhost?: string; username?: string; password?: string;
  useTls?: boolean; verifyTls?: boolean; queue: string; exchange?: string; routingKey?: string;
  action: "declare" | "publish" | "get" | string; payload?: string; timeoutMs?: number;
}

export interface AmqpActionResponse {
  ok: boolean; action: string; queue: string; durationMs: number; serverBanner: string;
  messageCount?: number | null; payload?: string | null; summary: string; error?: string | null;
}

export interface StompFrameItem {
  command: string; headers: Record<string, string>; body: string;
}

export interface StompActionRequest {
  host: string; port: number; login?: string; passcode?: string; useTls?: boolean; verifyTls?: boolean;
  destination: string; action: "send" | "subscribe" | string;
  payload?: string; contentType?: string; timeoutMs?: number; maxFrames?: number;
}

export interface StompActionResponse {
  ok: boolean; action: string; destination: string; durationMs: number; serverVersion: string;
  frames: StompFrameItem[]; summary: string; error?: string | null;
}

export interface SshTunnelConfig {
  id: string; name: string; sshHost: string; sshPort: number; sshUser: string;
  identityFile?: string; remoteHost: string; remotePort: number; localPort: number;
}

export interface SshTunnelStatus {
  id: string; name: string; running: boolean; localPort: number;
  remoteTarget: string; sshBanner: string; pid?: number | null; error?: string | null;
}

export interface GraphqlSubOpenRequest {
  url: string; query: string; variablesJson?: string; operationName?: string;
  headers?: KeyValueItem[]; initPayloadJson?: string;
  protocol?: "graphql-transport-ws" | "graphql-ws" | string; verifyTls?: boolean;
}

export interface GraphqlSubEvent {
  id: string; eventType: string; payloadJson: string; timestampMs: number;
}

export interface GraphqlSubStatus {
  sessionId: string; connected: boolean; protocol: string;
  url: string; eventCount: number; error?: string | null;
}

export interface MockExpectationRule {
  id: string; name: string; enabled: boolean; priority: number;
  method: string; path: string; matchPrefix: boolean;
  queryMatchers: KeyValueItem[]; headerMatchers: KeyValueItem[];
  bodyJsonPath: string; bodyExpected: string;
  status: number; delayMs: number; headers: KeyValueItem[]; responseTemplate: string;
}

export interface CaptureImportRequest {
  format: "auto" | "har" | "charles" | "fiddler" | "proxyman" | string;
  content: string;
}

export interface CaptureImportResult {
  ok: boolean; detectedFormat: string; importedCount: number;
  entries: ProxyTrafficEntry[]; warnings: string[];
}

export interface Http3RequestSpec {
  url: string; method: string; headers: KeyValueItem[];
  body?: string; timeoutMs?: number; verifyTls?: boolean;
}

export interface Http3ResponseData {
  ok: boolean; status: number; statusText: string; durationMs: number; sizeBytes: number;
  headers: KeyValueItem[]; body: string; negotiatedProtocol: string;
  altSvc?: string | null; quicRttMs?: number | null; h3FrameBytes: number; error?: string | null;
}

export type AiAssistAction = "generate_request" | "generate_tests" | "diagnose_error" | "document_endpoint";

export interface AiAssistRequest {
  action: AiAssistAction; prompt: string; requestJson: string; responseJson: string;
  provider: "offline" | "openai" | "ollama" | "custom" | string;
  baseUrl: string; apiKey: string; model: string; language: string;
}

export interface AiAssistResponse {
  ok: boolean; mode: string; title: string; markdown: string;
  generatedJson?: string | null; generatedScript?: string | null; error?: string | null;
}
