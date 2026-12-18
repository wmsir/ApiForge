import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DEFAULT_SETTINGS } from "../data/defaults";
import type {
  AppInfo,
  AppSettings,
  BenchmarkConfig,
  BenchmarkProgress,
  BenchmarkReport,
  CollectionFile,
  EnvVariable,
  EnvironmentsFile,
  HistoryEntry,
  HttpRequestSpec,
  HttpResponseData,
  KeyValueItem,
  LicenseStatus,
  MockRule,
  MockServerStatus,
  ProxyStatus,
  ProxyTrafficEntry,
  RuntimeInfo,
  StreamFrame,
  WorkspaceSnapshot,
} from "../types/api";
import { buildCurlClient, parseCurlClient } from "../utils/curl";
import * as fb from "./fallbackMock";
import { releaseOnlineLicense, resolveOnlineLicenseKey } from "./onlineLicense";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function extractErrorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === "string") return rec.message;
  }
  return String(err);
}

export async function getAppInfo(): Promise<AppInfo> {
  if (!isTauriRuntime()) {
    return {
      name: "ApiForge",
      version: typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.1",
      identifier: "cn.fwpt.apiforge",
      workspacePath: "./apiforge-preview-workspace",
    };
  }
  return invoke<AppInfo>("get_app_info");
}

export async function getRuntimeInfo(): Promise<RuntimeInfo> {
  const version = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.1";
  if (!isTauriRuntime()) {
    return {
      os: "web",
      arch: "",
      version,
      channel: "web",
      telemetryOptOut: false,
    };
  }
  return invoke<RuntimeInfo>("get_runtime_info");
}

export async function getInitialLocale(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<string | null>("get_initial_locale");
  } catch {
    return null;
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await openUrl(url);
}

export async function getSettings(): Promise<AppSettings> {
  if (!isTauriRuntime()) return DEFAULT_SETTINGS;
  return invoke<AppSettings>("get_settings");
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  if (!isTauriRuntime()) return settings;
  return invoke<AppSettings>("save_settings", { settings });
}

export async function pickWorkspaceFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({ directory: true, multiple: false });
  return typeof selected === "string" ? selected : null;
}

export async function initWorkspace(customPath?: string): Promise<WorkspaceSnapshot> {
  if (!isTauriRuntime()) return fb.previewSnapshot();
  return invoke<WorkspaceSnapshot>("init_workspace", { customPath: customPath ?? null });
}

export async function saveCollection(collection: CollectionFile): Promise<CollectionFile> {
  if (!isTauriRuntime()) return fb.previewSaveCollection(collection);
  return invoke<CollectionFile>("save_collection", { collection });
}

export async function trashCollection(fileName: string): Promise<void> {
  if (!isTauriRuntime()) {
    fb.previewTrashCollection(fileName);
    return;
  }
  return invoke<void>("trash_collection", { fileName });
}

export async function loadEnvironments(): Promise<EnvironmentsFile> {
  if (!isTauriRuntime()) return fb.previewSnapshot().environments;
  return invoke<EnvironmentsFile>("load_environments");
}

export async function saveEnvironments(environments: EnvironmentsFile): Promise<EnvironmentsFile> {
  if (!isTauriRuntime()) return fb.previewSaveEnvironments(environments);
  return invoke<EnvironmentsFile>("save_environments", { environments });
}

export async function sendHttpRequest(
  request: HttpRequestSpec,
  envVariables: EnvVariable[]
): Promise<HttpResponseData> {
  if (!isTauriRuntime()) return fb.previewSendHttp(request, envVariables);
  return invoke<HttpResponseData>("send_http_request", { request, envVariables });
}

export async function parseCurlCommand(command: string): Promise<HttpRequestSpec> {
  if (!isTauriRuntime()) return parseCurlClient(command);
  return invoke<HttpRequestSpec>("parse_curl_command", { command });
}

export async function exportCurlCommand(
  request: HttpRequestSpec,
  envVariables: EnvVariable[],
  maskSecrets: boolean
): Promise<string> {
  if (!isTauriRuntime()) return buildCurlClient(request, envVariables, maskSecrets);
  return invoke<string>("export_curl_command", { request, envVariables, maskSecrets });
}

export async function importSpecCollection(rawSpec: string): Promise<CollectionFile> {
  if (!isTauriRuntime()) {
    const col: CollectionFile = {
      id: `col-${Date.now()}`,
      name: "Imported Spec",
      fileName: `imported-${Date.now()}.yaml`,
      description: "Imported in preview mode",
      requests: [],
    };
    return fb.previewSaveCollection(col);
  }
  return invoke<CollectionFile>("import_spec_collection", { rawSpec });
}

export async function listHistory(): Promise<HistoryEntry[]> {
  if (!isTauriRuntime()) return fb.previewListHistory();
  return invoke<HistoryEntry[]>("list_history");
}

export async function clearHistory(): Promise<void> {
  if (!isTauriRuntime()) {
    fb.previewClearHistory();
    return;
  }
  return invoke<void>("clear_history");
}

export async function getLicenseStatus(): Promise<LicenseStatus> {
  if (!isTauriRuntime()) return fb.previewLicenseStatus();
  return invoke<LicenseStatus>("get_license_status");
}

export async function activateLicense(
  keyText: string,
  appVersion?: string
): Promise<LicenseStatus> {
  if (!isTauriRuntime()) return fb.previewActivateLicense(keyText);
  const resolvedKey = await resolveOnlineLicenseKey(keyText, appVersion);
  return invoke<LicenseStatus>("activate_license", { keyText: resolvedKey });
}

export async function deactivateLicense(): Promise<LicenseStatus> {
  if (!isTauriRuntime()) return fb.previewDeactivateLicense();
  await releaseOnlineLicense();
  return invoke<LicenseStatus>("deactivate_license");
}

export async function wsConnect(
  url: string,
  headers: KeyValueItem[],
  onFrame: (frame: StreamFrame) => void
): Promise<string> {
  if (!isTauriRuntime()) return fb.previewConnectStream("ws", url, onFrame);
  const channel = new Channel<StreamFrame>();
  channel.onmessage = onFrame;
  return invoke<string>("ws_connect", { url, headers, onFrame: channel });
}

export async function wsSend(sessionId: string, payload: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("ws_send", { sessionId, payload });
}

export async function wsDisconnect(sessionId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("ws_disconnect", { sessionId });
}

export async function sseConnect(
  url: string,
  method: string,
  headers: KeyValueItem[],
  body: string | null,
  onFrame: (frame: StreamFrame) => void
): Promise<string> {
  if (!isTauriRuntime()) return fb.previewConnectStream("sse", url, onFrame);
  const channel = new Channel<StreamFrame>();
  channel.onmessage = onFrame;
  return invoke<string>("sse_connect", { url, method, headers, body, onFrame: channel });
}

export async function sseDisconnect(sessionId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("sse_disconnect", { sessionId });
}

export async function proxyStatus(): Promise<ProxyStatus> {
  if (!isTauriRuntime()) return fb.previewProxyStatus();
  return invoke<ProxyStatus>("proxy_status");
}

export async function proxyStart(port: number): Promise<ProxyStatus> {
  if (!isTauriRuntime()) return fb.previewStartProxy(port);
  return invoke<ProxyStatus>("proxy_start", { port });
}

export async function proxyStop(): Promise<ProxyStatus> {
  if (!isTauriRuntime()) return fb.previewStopProxy();
  return invoke<ProxyStatus>("proxy_stop");
}

export async function proxyListEntries(): Promise<ProxyTrafficEntry[]> {
  if (!isTauriRuntime()) return fb.previewProxyEntries();
  return invoke<ProxyTrafficEntry[]>("proxy_list_entries");
}

export async function proxyClearEntries(): Promise<ProxyStatus> {
  if (!isTauriRuntime()) return fb.previewClearProxy();
  return invoke<ProxyStatus>("proxy_clear_entries");
}

export async function subscribeProxyEntries(
  handler: (entry: ProxyTrafficEntry) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<ProxyTrafficEntry>("apiforge://proxy-entry", (ev) => handler(ev.payload));
}

export async function mockStatus(): Promise<MockServerStatus> {
  if (!isTauriRuntime()) return fb.previewMockStatus();
  return invoke<MockServerStatus>("mock_status");
}

export async function mockStart(port: number): Promise<MockServerStatus> {
  if (!isTauriRuntime()) return fb.previewStartMock(port);
  return invoke<MockServerStatus>("mock_start", { port });
}

export async function mockStop(): Promise<MockServerStatus> {
  if (!isTauriRuntime()) return fb.previewStopMock();
  return invoke<MockServerStatus>("mock_stop");
}

export async function mockUpdateRules(rules: MockRule[]): Promise<MockServerStatus> {
  if (!isTauriRuntime()) return fb.previewUpdateMockRules(rules);
  return invoke<MockServerStatus>("mock_update_rules", { rules });
}

export async function subscribeMockHits(
  handler: (payload: { ruleId: string; hitCount: number }) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<{ ruleId: string; hitCount: number }>("apiforge://mock-hit", (ev) =>
    handler(ev.payload)
  );
}

export async function runBenchmark(
  config: BenchmarkConfig,
  onProgress: (progress: BenchmarkProgress) => void
): Promise<BenchmarkReport> {
  if (!isTauriRuntime()) return fb.previewRunBenchmark(config, onProgress);
  const channel = new Channel<BenchmarkProgress>();
  channel.onmessage = onProgress;
  return invoke<BenchmarkReport>("run_benchmark", { config, onProgress: channel });
}

export async function cancelBenchmark(runId: string): Promise<boolean> {
  if (!isTauriRuntime()) return true;
  return invoke<boolean>("cancel_benchmark", { runId });
}

export * from "./v2Bridge";
