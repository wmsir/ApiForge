import type { CollectionFile, KeyValueItem } from "./api";

export interface WsdlOperationInfo {
  name: string;
  soapAction: string;
  endpoint: string;
  targetNamespace: string;
  inputFields: string[];
  soapEnvelope: string;
}

export interface WsdlParseResult {
  ok: boolean;
  serviceName: string;
  targetNamespace: string;
  endpoint: string;
  operations: WsdlOperationInfo[];
  collection: CollectionFile;
  warnings: string[];
}

export interface ThriftCallRequest {
  host: string;
  port?: number;
  methodName: string;
  framed?: boolean;
  useTls?: boolean;
  verifyTls?: boolean;
  argsJson: string;
  timeoutMs?: number;
}

export interface ThriftCallResponse {
  ok: boolean;
  durationMs: number;
  methodName: string;
  replyType: string;
  payload: unknown;
  rawHex: string;
  summary: string;
  error?: string | null;
}

export interface OpenWireActionRequest {
  host: string;
  port?: number;
  username?: string;
  password?: string;
  action: "probe" | "send" | string;
  destination?: string;
  payload?: string;
  useTls?: boolean;
  verifyTls?: boolean;
  timeoutMs?: number;
}

export interface OpenWireActionResponse {
  ok: boolean;
  action: string;
  durationMs: number;
  brokerVersion: string;
  wireFormatVersion: number;
  summary: string;
  error?: string | null;
}

export interface DeviceQaDevice {
  serial: string;
  state: string;
  model: string;
  product: string;
}

export interface DeviceQaRequest {
  action: "devices" | "set_proxy" | "clear_proxy" | "push_ca" | "frida_ps" | string;
  serial?: string;
  proxyHost?: string;
  proxyPort?: number;
  caCertPath?: string;
}

export interface DeviceQaResponse {
  ok: boolean;
  action: string;
  devices: DeviceQaDevice[];
  processes: string[];
  summary: string;
  output: string;
  error?: string | null;
}

export interface ProcessIconInfo {
  processName: string;
  displayName: string;
  category: string;
  accentColor: string;
  executablePath?: string | null;
  badgeSvgDataUri: string;
}

export interface DbColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
  isPrimaryKey: boolean;
}

export interface DbTableSchema {
  schema: string;
  name: string;
  tableType: string;
  columns: DbColumnInfo[];
}

export interface DbIntrospectResult {
  ok: boolean;
  engine: string;
  database: string;
  tables: DbTableSchema[];
  durationMs: number;
  summary: string;
  error?: string | null;
}

export interface TeamAuditEntry {
  id: string;
  timestampMs: number;
  actor: string;
  role: string;
  action: string;
  target: string;
  detail: string;
}

export interface TeamProposal {
  id: string;
  title: string;
  collectionId: string;
  collectionName: string;
  author: string;
  status: "open" | "approved" | "rejected" | string;
  createdAtMs: number;
  collectionJson: string;
  summary: string;
}

export interface TeamHubAccessConfig {
  password: string;
  allowedIps: string[];
}

export interface TeamUserInfo {
  id: string;
  username: string;
  role: "admin" | "editor" | "viewer" | string;
  createdAtMs: number;
}

export interface TeamLoginResult {
  ok: boolean;
  username: string;
  role: string;
  token: string;
  summary: string;
  error?: string | null;
}

export interface EncryptedEnvSyncResult {
  ok: boolean;
  mode: "push" | "pull" | string;
  envJson?: string | null;
  ciphertextB64?: string | null;
  summary: string;
  error?: string | null;
}

export interface ExternalProgramRequest {
  runtime: "python" | "node" | "java_jar" | "shell" | string;
  scriptPath: string;
  args?: string[];
  stdinJson?: string;
  timeoutMs?: number;
}

export interface ExternalProgramResponse {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  parsedJson?: unknown;
  durationMs: number;
  error?: string | null;
}

export interface RemotePluginItem {
  slug: string;
  name: string;
  version: string;
  category: string;
  author: string;
  phase: string;
  slot: string;
  description: string;
  code: string;
  sha256: string;
  signatureHex?: string;
  publicKeyHex?: string;
  verified: boolean;
}

export interface RemotePluginCatalogResult {
  ok: boolean;
  catalogUrl: string;
  plugins: RemotePluginItem[];
  verifiedCount: number;
  summary: string;
  error?: string | null;
}

export interface MockJsEvalResult {
  ok: boolean;
  status: number;
  headers: KeyValueItem[];
  body: string;
  delayMs: number;
  logs: string[];
  error?: string | null;
}

export interface WebRtcChannelMessage {
  id: string;
  direction: "local" | "remote" | "system";
  text: string;
  timestampMs: number;
}
