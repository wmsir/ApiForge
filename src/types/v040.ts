export interface Http3ProbeRequest {
  url: string;
  timeoutMs?: number;
  verifyTls?: boolean;
}

export interface Http3ProbeResponse {
  ok: boolean;
  host: string;
  port: number;
  altSvc?: string | null;
  supportsH3: boolean;
  quicReachable: boolean;
  quicVersion: string;
  quicRttMs?: number | null;
  summary: string;
  error?: string | null;
}

export interface TransparentProxyConfig {
  listenPort: number;
  includeProcesses: string[];
  excludeHosts: string[];
  mitmEnabled: boolean;
}

export interface TransparentProxyStatus {
  running: boolean;
  listenPort: number;
  activeConnections: number;
  interceptedCount: number;
  platform: string;
  elevated: boolean;
  routeSetupScript: string;
  routeTeardownScript: string;
  includeProcesses: string[];
}

export interface SslPinningGuide {
  host: string;
  summary: string;
  androidXml: string;
  iosHint: string;
  fridaSnippet: string;
  excludePattern: string;
}

export interface MonitorDaemonRequest {
  monitorId: string;
  monitorName: string;
  collectionFile: string;
  intervalSec: number;
  cliPath?: string;
  webhookUrl?: string;
}

export interface MonitorDaemonPreview {
  platform: string;
  taskName: string;
  windowsCmd: string;
  macosPlist: string;
  linuxSystemdService: string;
  linuxSystemdTimer: string;
  crontabLine: string;
  githubActionsYaml: string;
  installed: boolean;
}

export type TeamRole = "admin" | "editor" | "viewer";

export interface TeamRoleToken {
  id: string;
  label: string;
  role: TeamRole;
  token: string;
  createdAtMs: number;
}

export interface TeamHubStatus {
  running: boolean;
  port: number;
  url: string;
  localUrl: string;
  title: string;
  syncHits: number;
  tokens: TeamRoleToken[];
  mockRulesCount: number;
}

export interface EndpointComment {
  id: string;
  collectionId: string;
  requestId: string;
  author: string;
  role: string;
  body: string;
  resolved: boolean;
  createdAtMs: number;
}

export interface TeamHubSyncRequest {
  hubUrl: string;
  token: string;
  collectionJson?: string;
}

export interface TeamHubSyncResult {
  ok: boolean;
  role: string;
  summary: string;
  collections: unknown[];
  comments: EndpointComment[];
  error?: string | null;
}

export interface PluginWidgetBadge {
  label: string;
  tone?: "emerald" | "amber" | "rose" | "indigo" | "slate";
}

export interface PluginWidgetMetric {
  label: string;
  value: string;
}

export interface PluginUiWidget {
  pluginId: string;
  pluginName: string;
  title: string;
  badges?: PluginWidgetBadge[];
  metrics?: PluginWidgetMetric[];
  rows?: Record<string, string>[];
  markdown?: string;
}

export type PluginRegistryCategory =
  | "auth"
  | "security"
  | "performance"
  | "data"
  | "inspector";

export interface PluginRegistryItem {
  slug: string;
  name: string;
  version: string;
  category: PluginRegistryCategory;
  author: string;
  description: string;
  phase: "before_request" | "after_response" | "both";
  code: string;
}

export interface FlowCanvasPoint {
  x: number;
  y: number;
}
