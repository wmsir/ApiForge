import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { EMPTY_PROXY_RULES } from "../types/proxy";
import type {
  BreakpointDecision,
  BreakpointPauseEvent,
  CaCertInfo,
  ProxyRulesBundle,
  ProxyStartOptions,
  ProxyStatus,
  ReverseProxyRule,
  ReverseProxyRuntimeStatus,
} from "../types/api";
import * as ohos from "./ohosBridge";

let previewRules: ProxyRulesBundle = structuredClone(EMPTY_PROXY_RULES);
let previewSysProxy = false;
let previewReverseStatuses: ReverseProxyRuntimeStatus[] = [];

async function invokeOrPreview<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return fallback();
}

export function proxyStartEx(options: ProxyStartOptions): Promise<ProxyStatus> {
  return invokeOrPreview("proxy_start_ex", { options }, () => ({
    running: true,
    port: options.port,
    capturedCount: 0,
    mitmEnabled: options.mitmEnabled,
    lanEnabled: options.lanEnabled,
    lanIp: "192.168.1.100",
    systemProxyEnabled: options.systemProxy,
    activeRulesCount: countActive(previewRules),
    reverseProxyCount: previewReverseStatuses.filter((s) => s.running).length,
    pendingBreakpoints: 0,
    throttleProfile: previewRules.throttle.enabled ? previewRules.throttle.profile : "off",
  }));
}

export function proxyGetRules(): Promise<ProxyRulesBundle> {
  return invokeOrPreview("proxy_get_rules", undefined, () => structuredClone(previewRules));
}

export function proxySaveRules(bundle: ProxyRulesBundle): Promise<ProxyRulesBundle> {
  return invokeOrPreview("proxy_save_rules", { bundle }, () => {
    previewRules = structuredClone(bundle);
    return structuredClone(previewRules);
  });
}

export function proxyGetCaInfo(): Promise<CaCertInfo> {
  return invokeOrPreview("proxy_get_ca_info", undefined, () => ({
    commonName: "ApiForge Local MITM Root CA",
    sha256Fingerprint: "4A:8F:2C:9E:10:D4:7B:61:A2:F8:33:E1:5C:99:0B:4E",
    pem: "-----BEGIN CERTIFICATE-----\nPREVIEW-MODE-ROOT-CA\n-----END CERTIFICATE-----\n",
    certPath: "~/.config/cn.fwpt.apiforge/certs/apiforge-root-ca.pem",
    notAfter: "10 years from issue",
    lanIp: "192.168.1.100",
    downloadUrl: "http://192.168.1.100:8899/apiforge-ca.crt",
  }));
}

export function proxyRegenerateCa(): Promise<CaCertInfo> {
  return invokeOrPreview("proxy_regenerate_ca", undefined, () => ({
    commonName: "ApiForge Local MITM Root CA",
    sha256Fingerprint: "9D:31:77:AA:04:E2:88:1F:C0:4B:66:D9:12:5A:FE:03",
    pem: "-----BEGIN CERTIFICATE-----\nREGENERATED-PREVIEW-CA\n-----END CERTIFICATE-----\n",
    certPath: "~/.config/cn.fwpt.apiforge/certs/apiforge-root-ca.pem",
    notAfter: "10 years from issue",
    lanIp: "192.168.1.100",
    downloadUrl: "http://192.168.1.100:8899/apiforge-ca.crt",
  }));
}

export function proxyToggleSystemProxy(enabled: boolean, port: number): Promise<ProxyStatus> {
  return invokeOrPreview("proxy_toggle_system_proxy", { enabled, port }, () => {
    previewSysProxy = enabled;
    return {
      running: true,
      port,
      capturedCount: 0,
      mitmEnabled: true,
      lanEnabled: false,
      lanIp: "192.168.1.100",
      systemProxyEnabled: previewSysProxy,
      activeRulesCount: countActive(previewRules),
      reverseProxyCount: previewReverseStatuses.filter((s) => s.running).length,
      pendingBreakpoints: 0,
      throttleProfile: previewRules.throttle.enabled ? previewRules.throttle.profile : "off",
    };
  });
}

export function proxyListBreakpoints(): Promise<BreakpointPauseEvent[]> {
  return invokeOrPreview("proxy_list_breakpoints", undefined, () => []);
}

export function proxyResolveBreakpoint(decision: BreakpointDecision): Promise<boolean> {
  return invokeOrPreview("proxy_resolve_breakpoint", { decision }, () => true);
}

export function proxyReverseStatuses(): Promise<ReverseProxyRuntimeStatus[]> {
  return invokeOrPreview("proxy_reverse_statuses", undefined, () => [...previewReverseStatuses]);
}

export function proxySyncReverseProxies(
  rules: ReverseProxyRule[]
): Promise<ReverseProxyRuntimeStatus[]> {
  return invokeOrPreview("proxy_sync_reverse_proxies", { rules }, () => {
    previewRules.reverseProxies = structuredClone(rules);
    previewReverseStatuses = rules
      .filter((r) => r.enabled && r.listenPort > 0 && r.targetUrl.trim().length > 0)
      .map((r) => ({
        id: r.id,
        listenPort: r.listenPort,
        targetUrl: r.targetUrl,
        running: true,
        requestCount: 0,
        error: null,
      }));
    return [...previewReverseStatuses];
  });
}

export async function subscribeProxyBreakpoints(
  handler: (evt: BreakpointPauseEvent) => void
): Promise<() => void> {
  if (ohos.isTauriRuntime()) {
    return listen<BreakpointPauseEvent>("apiforge://proxy-breakpoint", (e) => handler(e.payload));
  }
  if (ohos.isOhosRuntime()) {
    return ohos.ohosListen<BreakpointPauseEvent>("apiforge://proxy-breakpoint", handler);
  }
  return () => {};
}

function countActive(bundle: ProxyRulesBundle): number {
  return (
    bundle.rewriteRules.filter((r) => r.enabled).length +
    bundle.mirrorRules.filter((r) => r.enabled).length +
    bundle.gatewayRules.filter((r) => r.enabled).length +
    bundle.breakpointRules.filter((r) => r.enabled).length +
    (bundle.throttle.enabled ? 1 : 0)
  );
}
