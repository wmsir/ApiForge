import type { AuthConfig, KeyValueItem } from "./api";

export interface MapLocalRule {
  id: string;
  name: string;
  enabled: boolean;
  urlPattern: string;
  method: string;
  localPath: string;
  statusCode?: number | null;
  contentType?: string | null;
  headers: KeyValueItem[];
}

export interface MapRemoteRule {
  id: string;
  name: string;
  enabled: boolean;
  sourcePattern: string;
  method: string;
  targetScheme: string;
  targetHost: string;
  targetPort?: number | null;
  targetPathPrefix: string;
  preserveQuery: boolean;
}

export interface ProxyMapBundle {
  mapLocal: MapLocalRule[];
  mapRemote: MapRemoteRule[];
}

export interface MapRulePreviewResult {
  matched: boolean;
  kind: string | null;
  ruleId: string | null;
  ruleName: string | null;
  target: string | null;
  statusCode: number | null;
  contentType: string | null;
  detail: string;
}

export interface TlsInspectRequest {
  host: string;
  port?: number | null;
  timeoutMs?: number | null;
  sni?: string | null;
}

export interface TlsCertDetail {
  subject: string;
  issuer: string;
  sans: string[];
  notBefore: string;
  notAfter: string;
  daysRemaining: number | null;
  expired: boolean;
  serialHex: string;
  sha256Fingerprint: string;
  signatureAlgorithm: string;
  isCa: boolean;
}

export interface TlsInspectResult {
  ok: boolean;
  host: string;
  port: number;
  tlsVersion: string;
  cipherSuite: string;
  alpn: string | null;
  handshakeMs: number;
  chain: TlsCertDetail[];
  error: string | null;
}

export type GlobalSearchScope =
  | "url"
  | "headers"
  | "params"
  | "body"
  | "scripts"
  | "assertions";

export interface GlobalSearchOptions {
  query: string;
  caseSensitive?: boolean;
  useRegex?: boolean;
  scopes?: GlobalSearchScope[];
}

export type GlobalSearchSubField =
  | "key"
  | "value"
  | "target"
  | "expected"
  | "pre"
  | "post"
  | "content"
  | "query"
  | "variables";

export interface GlobalSearchMatch {
  id: string;
  collectionId: string;
  collectionName: string;
  requestId: string;
  requestName: string;
  method: string;
  scope: GlobalSearchScope;
  fieldLabel: string;
  itemIndex?: number;
  subField?: GlobalSearchSubField;
  originalText: string;
  matchCount: number;
  previewSnippet: string;
}

export type ProxyHighlightColor =
  | "rose"
  | "amber"
  | "emerald"
  | "sky"
  | "violet"
  | "indigo";

export interface ProxyHighlightRule {
  id: string;
  name: string;
  enabled: boolean;
  color: ProxyHighlightColor;
  urlContains?: string;
  method?: string;
  statusMin?: number | null;
  statusMax?: number | null;
  minDurationMs?: number | null;
}

export interface ProxyFilterPreset {
  id: string;
  name: string;
  builtIn?: boolean;
  methodFilter: string;
  statusFilter: string;
  typeFilter: string;
  bodyQuery?: string;
  onlyErrors?: boolean;
  onlySlow?: boolean;
  onlyLarge?: boolean;
}

export interface FolderConfig {
  folderPath: string;
  auth?: AuthConfig;
  headers?: KeyValueItem[];
  preRequestScript?: string;
  postResponseScript?: string;
  description?: string;
}

export interface VisualizerSpec {
  template: string;
  data: Record<string, unknown>;
}

export interface ResponseSizeBreakdown {
  headersBytes: number;
  bodyBytes: number;
  totalBytes: number;
  contentEncoding: string;
  estimatedWireBytes: number;
  savedPercent: number;
}
