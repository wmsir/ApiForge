import type { KeyValueItem } from "./api";

export interface UpstreamProxyConfig {
  enabled: boolean;
  protocol: string;
  host: string;
  port: number;
  username: string;
  password: string;
  bypassHosts: string[];
}

export const EMPTY_UPSTREAM_PROXY: UpstreamProxyConfig = {
  enabled: false,
  protocol: "http",
  host: "127.0.0.1",
  port: 7890,
  username: "",
  password: "",
  bypassHosts: ["localhost", "127.0.0.1"],
};

export type ProxyScriptPhase = "request" | "response" | "both";

export interface ProxyScriptRule {
  id: string;
  name: string;
  enabled: boolean;
  urlPattern: string;
  method: string;
  phase: ProxyScriptPhase;
  language?: "javascript" | "python";
  code: string;
}

export interface ProxyScriptEvalEvent {
  id: string;
  ruleId: string;
  phase: "request" | "response" | string;
  code: string;
  method: string;
  url: string;
  status?: number | null;
  headers: KeyValueItem[];
  body: string;
}

export interface ProxyScriptEvalResult {
  id: string;
  modified: boolean;
  abort: boolean;
  method?: string | null;
  url?: string | null;
  status?: number | null;
  headers?: KeyValueItem[] | null;
  body?: string | null;
  error?: string | null;
}

export interface CapturedWsFrame {
  direction: "client" | "server" | string;
  opcode: string;
  payload: string;
  sizeBytes: number;
  timestampMs: number;
}

export interface ProtoField {
  number: number;
  name: string;
  fieldType: string;
  repeated: boolean;
}

export interface ProtoMessage {
  name: string;
  fields: ProtoField[];
}

export interface ProtoMethod {
  name: string;
  inputType: string;
  outputType: string;
  clientStreaming: boolean;
  serverStreaming: boolean;
}

export interface ProtoService {
  name: string;
  methods: ProtoMethod[];
}

export interface ProtoSchema {
  package: string;
  services: ProtoService[];
  messages: ProtoMessage[];
}

export interface GrpcInvokeRequest {
  endpoint: string;
  protoSource: string;
  serviceName: string;
  methodName: string;
  requestJson: string;
  metadata: KeyValueItem[];
  timeoutMs: number;
  verifyTls: boolean;
}

export interface GrpcInvokeResponse {
  grpcStatus: number;
  grpcMessage: string;
  httpStatus: number;
  durationMs: number;
  sizeBytes: number;
  responseJson: string;
  responseHeaders: KeyValueItem[];
  rawHex: string;
}

export type SocketProtocol = "tcp" | "tls" | "udp";
export type SocketEncoding = "utf8" | "hex";

export interface SocketFrame {
  id: string;
  sessionId: string;
  protocol: SocketProtocol | string;
  direction: "in" | "out" | "system" | string;
  encoding: SocketEncoding | string;
  payload: string;
  hex: string;
  sizeBytes: number;
  timestampMs: number;
}

export interface SocketConnectRequest {
  protocol: SocketProtocol | string;
  host: string;
  port: number;
  tlsServerName?: string | null;
}

export interface SocketSendRequest {
  sessionId: string;
  payload: string;
  encoding: SocketEncoding | string;
}

export interface OAuth2PkceStartRequest {
  authorizeUrl: string;
  clientId: string;
  scope: string;
  redirectPath?: string | null;
  extraParams?: KeyValueItem[];
}

export interface OAuth2PkceStartResult {
  sessionId: string;
  authorizeUrl: string;
  redirectUri: string;
  state: string;
  codeVerifier: string;
  codeChallenge: string;
}

export interface OAuth2PkceCompleteRequest {
  sessionId: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  verifyTls?: boolean;
  timeoutSecs?: number | null;
}

export type DbEngine = "redis" | "mysql" | "postgres" | "sqlite" | "clickhouse" | "mssql" | "oracle" | "mongodb" | "kafka";

export interface DbQueryRequest {
  engine: DbEngine | string;
  host: string;
  port: number;
  username?: string;
  password?: string;
  database?: string;
  command: string;
  timeoutMs?: number;
  useTls?: boolean;
  verifyTls?: boolean;
  sshTunnelId?: string;
}

export interface DbQueryResponse {
  ok: boolean;
  engine: string;
  durationMs: number;
  banner: string;
  result: unknown;
  rawText: string;
  error?: string | null;
}

export interface JsonSchemaModel {
  id: string;
  name: string;
  description: string;
  schema: string;
  updatedAt: number;
}

export interface SchemaValidationIssue {
  path: string;
  message: string;
}
