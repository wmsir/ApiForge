import type { StoredCookie } from "./api";

export interface DnsHostRule {
  id: string;
  pattern: string;
  targetIp: string;
  portOverride?: number | null;
  enabled: boolean;
  comment: string;
}

export interface DnsResolvePreview {
  host: string;
  port: number;
  matched: boolean;
  resolvedIp?: string | null;
  resolvedPort: number;
  matchedRuleId?: string | null;
  pattern?: string | null;
}

export interface GrpcCaptureDecodeRequest {
  bodyBase64: string;
  contentEncoding?: string | null;
  protoSource?: string | null;
  messageType?: string | null;
}

export interface GrpcCaptureDecodeResult {
  ok: boolean;
  compressed: boolean;
  frameCount: number;
  totalBytes: number;
  decodedMessages: unknown[];
  prettyJson: string;
  warnings: string[];
  error?: string | null;
}

export interface ProxyCookieSyncResult {
  ok: boolean;
  scannedEntries: number;
  extractedCount: number;
  cookies: StoredCookie[];
  summary: string;
}

export interface TunRouteApplyRequest {
  listenPort: number;
  includeProcesses: string[];
  dryRun: boolean;
}

export interface TunRouteStatus {
  active: boolean;
  platform: string;
  listenPort: number;
  dryRun: boolean;
  appliedCommands: string[];
  rollbackCommands: string[];
  output: string;
  warning?: string | null;
}

export type CodeEditorLanguage =
  | "json"
  | "javascript"
  | "sql"
  | "graphql"
  | "xml"
  | "yaml"
  | "plain";

export type SyntaxTokenKind =
  | "plain"
  | "key"
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "keyword"
  | "comment"
  | "operator"
  | "punctuation"
  | "tag"
  | "attr"
  | "templateVar";

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

export interface EnvMatrixCell {
  envId: string;
  value: string;
  enabled: boolean;
  present: boolean;
}

export interface EnvMatrixRow {
  key: string;
  secret: boolean;
  globalCell: EnvMatrixCell;
  cells: Record<string, EnvMatrixCell>;
  hasMissing: boolean;
  hasDiff: boolean;
}

export interface GraphqlDocsArg {
  name: string;
  typeName: string;
  defaultValue?: string | null;
  description?: string;
}

export interface GraphqlDocsField {
  name: string;
  description: string;
  returnType: string;
  args: GraphqlDocsArg[];
  deprecated?: boolean;
  deprecationReason?: string | null;
}

export interface GraphqlDocsType {
  name: string;
  kind: "OBJECT" | "INPUT_OBJECT" | "INTERFACE" | "UNION" | "ENUM" | "SCALAR" | string;
  description: string;
  fields: GraphqlDocsField[];
  enumValues?: string[];
  possibleTypes?: string[];
}

export interface GraphqlDocsSchema {
  queryTypeName: string | null;
  mutationTypeName: string | null;
  subscriptionTypeName: string | null;
  queries: GraphqlDocsField[];
  mutations: GraphqlDocsField[];
  subscriptions: GraphqlDocsField[];
  types: GraphqlDocsType[];
}

export interface HtmlTestReportOptions {
  title?: string;
  theme?: "dark" | "light";
  environmentName?: string;
  generatedAtIso?: string;
  includeResponsePreviews?: boolean;
}

export type ProxyContextAction =
  | "compose"
  | "repeat_advanced"
  | "copy_url"
  | "copy_curl"
  | "copy_response"
  | "focus_host"
  | "pin_diff"
  | "save_collection"
  | "save_mock"
  | "sync_cookies"
  | "rewrite_rule"
  | "map_local"
  | "map_remote"
  | "block_host";
