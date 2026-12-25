import type { KeyValueItem } from "./api";
import { EMPTY_UPSTREAM_PROXY, type ProxyScriptRule, type UpstreamProxyConfig } from "./protocols";

export interface ProxyStartOptions {
  port: number;
  mitmEnabled: boolean;
  lanEnabled: boolean;
  systemProxy: boolean;
}

export type RewriteMode =
  | "redirect"
  | "replace_request"
  | "replace_response"
  | "modify_request"
  | "modify_response";

export interface RewriteRule {
  id: string;
  name: string;
  enabled: boolean;
  urlPattern: string;
  method: string;
  mode: RewriteMode;
  targetUrl: string;
  statusOverride?: number | null;
  setHeaders: KeyValueItem[];
  removeHeaders: string[];
  setQuery: KeyValueItem[];
  removeQuery: string[];
  bodyReplacement: string;
  bodyFind: string;
  bodyReplace: string;
}

export interface MirrorRule {
  id: string;
  name: string;
  enabled: boolean;
  sourceHost: string;
  targetHost: string;
  targetScheme: string;
}

export type GatewayAction = "block" | "allow" | "suspend";

export interface GatewayRule {
  id: string;
  name: string;
  enabled: boolean;
  urlPattern: string;
  method: string;
  action: GatewayAction;
  blockStatus: number;
  blockBody: string;
  suspendMs: number;
}

export type BreakpointPhase = "request" | "response" | "both";

export interface BreakpointRule {
  id: string;
  name: string;
  enabled: boolean;
  urlPattern: string;
  method: string;
  phase: BreakpointPhase;
}

export interface BreakpointPauseEvent {
  id: string;
  phase: "request" | "response" | string;
  method: string;
  url: string;
  status?: number | null;
  headers: KeyValueItem[];
  body: string;
  createdAtMs: number;
}

export interface BreakpointDecision {
  id: string;
  action: "resume" | "skip" | "abort";
  method?: string | null;
  url?: string | null;
  status?: number | null;
  headers?: KeyValueItem[] | null;
  body?: string | null;
}

export interface ThrottleConfig {
  enabled: boolean;
  profile: string;
  latencyMs: number;
  downloadKbps: number;
  uploadKbps: number;
  dropRatePct: number;
}

export interface ReverseProxyRule {
  id: string;
  name: string;
  enabled: boolean;
  listenPort: number;
  targetUrl: string;
  rewriteHost: boolean;
  enableCors: boolean;
}

export interface ReverseProxyRuntimeStatus {
  id: string;
  listenPort: number;
  targetUrl: string;
  running: boolean;
  requestCount: number;
  error?: string | null;
}

export interface ProxyRulesBundle {
  rewriteRules: RewriteRule[];
  mirrorRules: MirrorRule[];
  gatewayRules: GatewayRule[];
  breakpointRules: BreakpointRule[];
  throttle: ThrottleConfig;
  reverseProxies: ReverseProxyRule[];
  scriptRules?: ProxyScriptRule[];
  upstreamProxy?: UpstreamProxyConfig;
}

export interface CaCertInfo {
  commonName: string;
  sha256Fingerprint: string;
  pem: string;
  certPath: string;
  notAfter: string;
  lanIp: string;
  downloadUrl: string;
}

export const EMPTY_PROXY_RULES: ProxyRulesBundle = {
  rewriteRules: [],
  mirrorRules: [],
  gatewayRules: [],
  breakpointRules: [],
  throttle: {
    enabled: false,
    profile: "off",
    latencyMs: 0,
    downloadKbps: 0,
    uploadKbps: 0,
    dropRatePct: 0,
  },
  reverseProxies: [],
  scriptRules: [],
  upstreamProxy: { ...EMPTY_UPSTREAM_PROXY, bypassHosts: [...EMPTY_UPSTREAM_PROXY.bypassHosts] },
};

export interface ThrottlePreset {
  id: string;
  label: string;
  latencyMs: number;
  downloadKbps: number;
  uploadKbps: number;
  dropRatePct: number;
}

export const THROTTLE_PRESETS: ThrottlePreset[] = [
  { id: "off", label: "Off (Unlimited)", latencyMs: 0, downloadKbps: 0, uploadKbps: 0, dropRatePct: 0 },
  { id: "4g", label: "4G LTE (1.5 MB/s · 50ms)", latencyMs: 50, downloadKbps: 1500, uploadKbps: 750, dropRatePct: 0 },
  { id: "fast3g", label: "Fast 3G (200 KB/s · 150ms)", latencyMs: 150, downloadKbps: 200, uploadKbps: 100, dropRatePct: 0 },
  { id: "slow3g", label: "Slow 3G (50 KB/s · 400ms)", latencyMs: 400, downloadKbps: 50, uploadKbps: 25, dropRatePct: 0 },
  { id: "2g", label: "2G / GPRS (15 KB/s · 800ms)", latencyMs: 800, downloadKbps: 15, uploadKbps: 10, dropRatePct: 2 },
  { id: "lossy", label: "Lossy Wi-Fi (120ms · 15% drop)", latencyMs: 120, downloadKbps: 300, uploadKbps: 150, dropRatePct: 15 },
];
