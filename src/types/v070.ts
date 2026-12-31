import type { CollectionFile, KeyValueItem } from "./api";

export interface QuicHandshakeReport {
  quicReachable: boolean;
  supportedVersions: string[];
  rttMs: number;
  retryReceived: boolean;
  altSvcH3?: string | null;
  wireBytesSent: number;
  wireBytesReceived: number;
  error?: string | null;
}

export interface TunDriverCapabilities {
  platform: string;
  supported: boolean;
  elevated: boolean;
  driverName: string;
  driverPresent: boolean;
  helperTools: string[];
  summary: string;
  guidance?: string | null;
}

export interface LanInterfaceInfo { name: string; ip: string; isPrimary: boolean; }

export interface SimulatorCertRequest {
  target: "ios_simulator" | "android_emulator" | string;
  caCertPath: string;
  proxyHost?: string;
  proxyPort?: number;
  serial?: string;
  dryRun?: boolean;
}

export interface SimulatorCertResult {
  ok: boolean; target: string; executedCommand: string; dryRun: boolean;
  output: string; summary: string; error?: string | null;
}

export interface WaterfallTiming {
  dnsMs: number; connectMs: number; tlsMs: number; ttfbMs: number; downloadMs: number; totalMs: number;
}

export interface ProxyComposeRequest {
  method: string; url: string; headers: KeyValueItem[];
  body?: string; timeoutMs?: number; verifyTls?: boolean;
}

export interface ProxyReplayResult {
  ok: boolean; status: number; durationMs: number; sizeBytes: number;
  headers: KeyValueItem[]; body: string; waterfall?: WaterfallTiming; error?: string | null;
}

export interface ProxyRepeatAdvancedRequest {
  request: ProxyComposeRequest; count: number; concurrency: number; delayMs?: number;
}

export interface ProxyRepeatSummary {
  ok: boolean; total: number; succeeded: number; errorCount: number;
  p50Ms: number; p95Ms: number; p99Ms: number; minMs: number; maxMs: number;
  statusCounts: Record<string, number>; samples: number[]; error?: string | null;
}

export type SpecSyncStrategy = "overwrite" | "keep_custom" | "add_only";

export interface SpecSyncRequest {
  url: string;
  strategy: SpecSyncStrategy;
  existingCollectionJson?: string;
  headers?: KeyValueItem[];
}

export interface SpecSyncResult {
  ok: boolean;
  added: number;
  updated: number;
  preserved: number;
  removed: number;
  mergedCollection?: CollectionFile | null;
  diffLines: string[];
  summary: string;
  error?: string | null;
}

export interface SqliteMutationRequest { dbPath: string; sql: string; }

export type DbExportFormat = "csv" | "json" | "sql_insert";

export interface DbExportRequest {
  format: DbExportFormat;
  tableName: string;
  columns: string[];
  rows: unknown[];
}

export interface DbExportResponse {
  ok: boolean;
  format: string;
  content: string;
  rowCount: number;
  filename: string;
  error?: string | null;
}

export interface KafkaTailRequest {
  host: string;
  port?: number;
  topic: string;
  partition?: number;
  maxMessages?: number;
  filterRegex?: string;
  useTls?: boolean;
  saslMechanism?: string;
  username?: string;
  password?: string;
  timeoutMs?: number;
}

export interface KafkaTailRecord {
  partition: number;
  offset: number;
  timestampMs?: number;
  key?: string | null;
  value: string;
}

export interface KafkaTailResponse {
  ok: boolean;
  topic: string;
  partition: number;
  latestOffset: number;
  lag: number;
  records: KafkaTailRecord[];
  matchedCount: number;
  summary: string;
  error?: string | null;
}

export interface MongoAggregateRequest {
  host: string;
  port?: number;
  database: string;
  collection: string;
  pipelineJson: string;
  username?: string;
  password?: string;
  useTls?: boolean;
  timeoutMs?: number;
}

export interface InteractiveDocsConfig {
  port: number;
  title: string;
  collectionJson: string;
  allowTryIt: boolean;
  bindLan: boolean;
}

export interface InteractiveDocsStatus {
  running: boolean;
  port: number;
  url: string;
  lanUrl?: string | null;
  title: string;
  endpointCount: number;
  allowTryIt: boolean;
}

export interface GitTextSyncReport {
  ok: boolean;
  workspaceDir: string;
  writtenFiles: string[];
  requestCount: number;
  envCount: number;
  summary: string;
  error?: string | null;
}

export interface GitTextImportResult {
  ok: boolean;
  workspaceDir: string;
  collection?: CollectionFile | null;
  environmentsJson: string;
  conflictFiles: string[];
  summary: string;
  error?: string | null;
}

export type AiContextActionKind =
  | "diagnose_error" | "generate_edge_cases" | "generate_proxy_rule" | "diagnose_traffic_anomaly";

export interface AiContextActionRequest {
  action: AiContextActionKind | string;
  prompt?: string;
  requestJson?: string;
  responseJson?: string;
  trafficJson?: string;
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  language?: string;
}

export interface AiContextActionResponse {
  ok: boolean;
  action: string;
  title: string;
  summary: string;
  diagnosis?: string | null;
  patchJson?: string | null;
  generatedJson?: string | null;
  items?: unknown[];
  provider: string;
  error?: string | null;
}

export interface FaultInjectionProfile {
  latencyMinMs: number;
  latencyMaxMs: number;
  errorRatePct: number;
  errorStatus: number;
  dropConnection: boolean;
}

export interface MockFromSchemaRequest {
  schemaJson: string;
  basePath: string;
  faultProfile?: FaultInjectionProfile | null;
}

export interface MockFromSchemaResponse {
  ok: boolean;
  rulesJson: string;
  samplePayload: unknown;
  ruleCount: number;
  summary: string;
  error?: string | null;
}

export interface ApiEndpointCase {
  id: string;
  requestId: string;
  name: string;
  category: "normal" | "edge" | "security" | "custom";
  method?: string;
  url?: string;
  headers?: KeyValueItem[];
  body?: string;
  assertions?: Array<{ target: string; path: string; operator: string; expected: string }>;
  createdAtMs: number;
}

export type SchemaFieldType = "string" | "number" | "integer" | "boolean" | "object" | "array" | "null" | "ref";

export interface SchemaFieldNode {
  id: string;
  name: string;
  type: SchemaFieldType;
  required: boolean;
  example?: string;
  mockRule?: string;
  description?: string;
  ref?: string;
  enumValues?: string[];
  format?: string;
  children?: SchemaFieldNode[];
}

export type IntelliSenseKind =
  | "variable" | "dynamic" | "header" | "method" | "keyword" | "table" | "column" | "graphql" | "snippet";

export interface IntelliSenseSuggestion {
  label: string;
  insertText: string;
  kind: IntelliSenseKind;
  detail?: string;
  documentation?: string;
}

export interface DecodedJwtToken {
  raw: string;
  source: string;
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signature: string;
  algorithm: string;
  expired: boolean;
  expiresInSec: number | null;
  issuedAt?: number | null;
  expiresAt?: number | null;
  subject?: string | null;
  issuer?: string | null;
}

export interface ProtobufWireField {
  fieldNumber: number;
  wireType: number;
  wireTypeName: "varint" | "fixed64" | "length_delimited" | "fixed32" | "unknown";
  value: string | number | boolean;
  rawHex?: string;
  utf8Text?: string;
  nested?: ProtobufWireField[];
}

export interface SplitCompareTarget {
  id: string;
  label: string;
  envName?: string;
  status: number;
  durationMs: number;
  sizeBytes: number;
  headers: KeyValueItem[];
  body: string;
  timestampMs?: number;
}
