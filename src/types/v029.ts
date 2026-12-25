import type { KeyValueItem, OAuth2TokenResponse } from "./api";
import type { MonitorSchedule } from "./v028";

export type OAuth1SignatureMethod = "HMAC-SHA1" | "HMAC-SHA256" | "PLAINTEXT";

export interface OAuth1AuthConfig {
  type: "oauth1";
  consumerKey: string;
  consumerSecret: string;
  token: string;
  tokenSecret: string;
  signatureMethod: OAuth1SignatureMethod;
  realm: string;
}

export interface OAuth2RefreshTokenRequest {
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  scope?: string;
  verifyTls?: boolean;
}

export type OAuth2RefreshTokenResponse = OAuth2TokenResponse & {
  refreshToken?: string;
};

export interface MqttActionRequest {
  host: string;
  port?: number;
  clientId?: string;
  username?: string;
  password?: string;
  action: "publish" | "subscribe";
  topic: string;
  payload?: string;
  listenMs?: number;
  useTls?: boolean;
}

export interface MqttMessageItem {
  topic: string;
  payload: string;
  sizeBytes: number;
  timestampMs: number;
}

export interface MqttActionResponse {
  ok: boolean;
  action: string;
  durationMs: number;
  summary: string;
  messages: MqttMessageItem[];
  error?: string | null;
}

export interface GrpcBidiOpenRequest {
  endpoint: string;
  protoSource?: string;
  protoImports?: Record<string, string>;
  serviceName: string;
  methodName: string;
  metadata?: KeyValueItem[];
  verifyTls?: boolean;
}

export interface GrpcBidiSendRequest {
  sessionId: string;
  messageJson: string;
}

export interface GitFileChange {
  path: string;
  status: string;
  staged: boolean;
}

export interface GitStatusSummary {
  isRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  changes: GitFileChange[];
  remotes: string[];
  recentCommits: string[];
}

export type GitSyncAction = "init" | "pull" | "push";

export type SdkLanguage = "typescript" | "python" | "go";

export interface GeneratedSdkFile {
  filename: string;
  content: string;
}

export interface MonitorWebhookConfig {
  webhookUrl?: string;
}

export interface MonitorScheduleV2 extends MonitorSchedule, MonitorWebhookConfig {
  webhookUrl?: string;
}
