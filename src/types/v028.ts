import type { KeyValueItem, ProxyTrafficEntry } from "./api";
import type { DbQueryRequest, SocketEncoding, SocketProtocol } from "./protocols";
import type { DagBranchEdge } from "./v050";

export interface ClientCertConfig {
  id: string;
  label: string;
  hostPattern: string;
  certPemPath: string;
  keyPemPath: string;
  caPemPath: string;
  p12Path?: string;
  p12Passphrase?: string;
  enabled: boolean;
}

export type WorkspaceAssetKind =
  | "schemas"
  | "grpc"
  | "sockets"
  | "flows"
  | "proxy_sessions"
  | "monitors"
  | "plugins"
  | "comments"
  | "schema_models"
  | "mock_expectations"
  | "endpoint_revisions";

export interface SavedGrpcSpec {
  id: string;
  name: string;
  endpoint: string;
  protoSource: string;
  protoImports?: Record<string, string>;
  serviceName: string;
  methodName: string;
  requestJson: string;
  metadata: KeyValueItem[];
  updatedAt: number;
}

export interface SavedSocketSpec {
  id: string;
  name: string;
  protocol: SocketProtocol;
  host: string;
  port: number;
  tlsServerName?: string;
  encoding: SocketEncoding;
  payload: string;
  updatedAt: number;
}

export interface SavedProxySession {
  id: string;
  name: string;
  createdAt: number;
  entryCount: number;
  entries: ProxyTrafficEntry[];
}

export interface GrpcReflectRequest {
  endpoint: string;
  metadata?: KeyValueItem[];
  timeoutMs?: number;
  verifyTls?: boolean;
}

export interface GrpcStreamRequest {
  endpoint: string;
  protoSource?: string;
  protoImports?: Record<string, string>;
  serviceName: string;
  methodName: string;
  messagesJson: string[];
  metadata?: KeyValueItem[];
  timeoutMs?: number;
  verifyTls?: boolean;
}

export interface GrpcStreamFrame {
  index: number;
  payloadJson: string;
  sizeBytes: number;
  timestampMs: number;
}

export type FlowNodeType =
  | "request"
  | "condition"
  | "loop"
  | "delay"
  | "db_query"
  | "script"
  | "parallel";

export interface FlowNode {
  id: string;
  type: FlowNodeType;
  name: string;
  enabled: boolean;
  requestId?: string;
  expression?: string;
  loopCount?: number;
  loopVar?: string;
  delayMs?: number;
  scriptCode?: string;
  dbConfig?: DbQueryRequest;
  saveVar?: string;
  children?: FlowNode[];
  elseChildren?: FlowNode[];
  canvasPos?: { x: number; y: number };
  nextNodeIds?: string[];
  branchEdges?: DagBranchEdge[];
}

export interface SavedTestFlow {
  id: string;
  name: string;
  description: string;
  collectionId: string;
  nodes: FlowNode[];
  updatedAt: number;
}

export interface FlowStepOutcome {
  nodeId: string;
  nodeName: string;
  nodeType: FlowNodeType;
  passed: boolean;
  skipped?: boolean;
  durationMs: number;
  status?: number;
  detail: string;
  depth: number;
}

export interface FlowRunReport {
  flowId: string;
  flowName: string;
  totalSteps: number;
  passedSteps: number;
  failedSteps: number;
  totalDurationMs: number;
  steps: FlowStepOutcome[];
  startedAt: number;
}

export interface MonitorRunRecord {
  id: string;
  timestampMs: number;
  passed: boolean;
  passedCount: number;
  totalCount: number;
  avgDurationMs: number;
  errorSummary?: string;
}

export interface MonitorSchedule {
  id: string;
  name: string;
  collectionId: string;
  intervalSec: number;
  enabled: boolean;
  alertThreshold: number;
  webhookUrl?: string;
  lastRunAt?: number;
  history: MonitorRunRecord[];
}

export type SpecDiffSeverity =
  | "added"
  | "removed"
  | "breaking"
  | "modified"
  | "unchanged";

export interface SpecDiffItem {
  key: string;
  method: string;
  path: string;
  name: string;
  severity: SpecDiffSeverity;
  details: string[];
}

export interface SpecDiffReport {
  sourceFormat: string;
  summary: Record<SpecDiffSeverity, number>;
  items: SpecDiffItem[];
}
