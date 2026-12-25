import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DEFAULT_SETTINGS } from "../data/defaults";
import { getDict } from "../i18n";
import type {
  AppInfo, AppSettings, AuthConfig, BenchmarkConfig, BenchmarkProgress, BenchmarkReport,
  CollectionFile, EnvVariable, EnvironmentsFile, HistoryEntry, HttpRequestSpec, HttpResponseData,
  KeyValueItem, LicenseStatus, MockRule, MockServerStatus, ProxyStatus, ProxyTrafficEntry,
  RuntimeInfo, StreamFrame, WorkspaceSnapshot,
} from "../types/api";
import { buildCurlClient, parseCurlClient } from "../utils/curl";
import * as fb from "./fallbackMock";
import * as ohos from "./ohosBridge";
import { releaseOnlineLicense, resolveOnlineLicenseKey } from "./onlineLicense";

export const { copyTextToClipboard, isOhosRuntime, isTauriRuntime } = ohos;
export const isNativeRuntime = ohos.isDesktopOrHarmonyRuntime;

function invokeNative<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return isTauriRuntime() ? invoke<T>(cmd, args) : ohos.ohosInvoke<T>(cmd, args);
}

function route<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T | Promise<T>
): Promise<T> {
  return isNativeRuntime() ? invokeNative<T>(cmd, args) : Promise.resolve(fallback());
}

async function listenNative<T>(eventName: string, handler: (payload: T) => void): Promise<() => void> {
  if (isTauriRuntime()) return listen<T>(eventName, (ev) => handler(ev.payload));
  if (isOhosRuntime()) return ohos.ohosListen<T>(eventName, handler);
  return () => {};
}

export function extractErrorMessage(err: unknown): string {
  let code = "";
  let message = "";
  if (typeof err === "string") {
    message = err;
  } else if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    if (typeof rec.code === "string") code = rec.code;
    message = typeof rec.message === "string" ? rec.message : String(err);
  } else {
    message = String(err);
  }
  if (code === "PRO_REQUIRED" || /pro license required/i.test(message)) {
    return getDict().proLockedTitle;
  }
  return message;
}

export function getAppInfo(): Promise<AppInfo> {
  return route("get_app_info", undefined, () => ({
    name: "ApiForge",
    version: typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.9",
    identifier: "cn.fwpt.apiforge",
    workspacePath: "./apiforge-preview-workspace",
  }));
}

export function getRuntimeInfo(): Promise<RuntimeInfo> {
  const version = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.9";
  return route("get_runtime_info", undefined, () => ({
    os: "web",
    arch: "",
    version,
    channel: "web",
    telemetryOptOut: false,
  }));
}

export async function getInitialLocale(): Promise<string | null> {
  if (!isNativeRuntime()) return null;
  if (isOhosRuntime()) {
    const hostLocale = ohos.getOhosPlatformInfo()?.locale?.trim();
    if (hostLocale) return hostLocale;
  }
  try {
    return await invokeNative<string | null>("get_initial_locale");
  } catch {
    return null;
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await openUrl(url);
    return;
  }
  if (isOhosRuntime()) {
    ohos.ohosOpenExternalUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function getSettings(): Promise<AppSettings> {
  return route("get_settings", undefined, () => DEFAULT_SETTINGS);
}

export function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return route("save_settings", { settings }, () => settings);
}

export async function pickWorkspaceFolder(): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({ directory: true, multiple: false });
    return typeof selected === "string" ? selected : null;
  }
  if (isOhosRuntime()) {
    const paths = await ohos.ohosPickFiles({ directory: true, multiple: false });
    return paths[0] ?? null;
  }
  return null;
}

export function initWorkspace(customPath?: string): Promise<WorkspaceSnapshot> {
  return route("init_workspace", { customPath: customPath ?? null }, fb.previewSnapshot);
}

export function saveCollection(collection: CollectionFile): Promise<CollectionFile> {
  return route("save_collection", { collection }, () => fb.previewSaveCollection(collection));
}

export function trashCollection(fileName: string): Promise<void> {
  return route("trash_collection", { fileName }, () => { fb.previewTrashCollection(fileName); });
}

export function loadEnvironments(): Promise<EnvironmentsFile> {
  return route("load_environments", undefined, () => fb.previewSnapshot().environments);
}

export function saveEnvironments(environments: EnvironmentsFile): Promise<EnvironmentsFile> {
  return route("save_environments", { environments }, () => fb.previewSaveEnvironments(environments));
}

export function sendHttpRequest(
  request: HttpRequestSpec,
  envVariables: EnvVariable[],
  collectionAuth?: AuthConfig | null,
  collectionHeaders?: KeyValueItem[] | null,
  requestId?: string
): Promise<HttpResponseData> {
  return route(
    "send_http_request",
    {
      request,
      envVariables,
      collectionAuth: collectionAuth ?? null,
      collectionHeaders: collectionHeaders ?? null,
      requestId: requestId ?? null,
    },
    () => fb.previewSendHttp(request, envVariables, collectionAuth, collectionHeaders)
  );
}

export function parseCurlCommand(command: string): Promise<HttpRequestSpec> {
  return route("parse_curl_command", { command }, () => parseCurlClient(command));
}

export function exportCurlCommand(
  request: HttpRequestSpec,
  envVariables: EnvVariable[],
  maskSecrets: boolean
): Promise<string> {
  return route("export_curl_command", { request, envVariables, maskSecrets }, () =>
    buildCurlClient(request, envVariables, maskSecrets)
  );
}

export function importSpecCollection(rawSpec: string): Promise<CollectionFile> {
  return route("import_spec_collection", { rawSpec }, () =>
    fb.previewSaveCollection({
      id: `col-${Date.now()}`,
      name: "Imported Spec",
      fileName: `imported-${Date.now()}.yaml`,
      description: "Imported in preview mode",
      requests: [],
    })
  );
}

export function listHistory(): Promise<HistoryEntry[]> {
  return route("list_history", undefined, fb.previewListHistory);
}

export function clearHistory(): Promise<void> {
  return route("clear_history", undefined, () => { fb.previewClearHistory(); });
}

export function getLicenseStatus(): Promise<LicenseStatus> {
  return route("get_license_status", undefined, fb.previewLicenseStatus);
}

export async function activateLicense(keyText: string, appVersion?: string): Promise<LicenseStatus> {
  if (!isNativeRuntime()) return fb.previewActivateLicense(keyText);
  const resolvedKey = await resolveOnlineLicenseKey(keyText, appVersion);
  return invokeNative<LicenseStatus>("activate_license", { keyText: resolvedKey });
}

export async function deactivateLicense(): Promise<LicenseStatus> {
  if (!isNativeRuntime()) return fb.previewDeactivateLicense();
  await releaseOnlineLicense();
  return invokeNative<LicenseStatus>("deactivate_license");
}

export async function wsConnect(
  url: string,
  headers: KeyValueItem[],
  onFrame: (frame: StreamFrame) => void
): Promise<string> {
  if (isTauriRuntime()) {
    const channel = new Channel<StreamFrame>();
    channel.onmessage = onFrame;
    return invoke<string>("ws_connect", { url, headers, onFrame: channel });
  }
  if (isOhosRuntime()) {
    return ohos.ohosOpenStreamChannel<StreamFrame>(
      "ws_connect",
      { url, headers },
      ohos.OHOS_STREAM_FRAME_EVENT,
      "frame",
      onFrame
    );
  }
  return fb.previewConnectStream("ws", url, onFrame);
}

export async function wsSend(sessionId: string, payload: string): Promise<void> {
  if (!isNativeRuntime()) return;
  return invokeNative<void>("ws_send", { sessionId, payload });
}

export async function wsDisconnect(sessionId: string): Promise<void> {
  if (!isNativeRuntime()) return;
  if (isTauriRuntime()) return invoke<void>("ws_disconnect", { sessionId });
  try {
    await ohos.ohosInvoke<void>("ws_disconnect", { sessionId });
  } finally {
    ohos.ohosCloseStreamChannel(sessionId);
  }
}

export async function sseConnect(
  url: string,
  method: string,
  headers: KeyValueItem[],
  body: string | null,
  onFrame: (frame: StreamFrame) => void
): Promise<string> {
  if (isTauriRuntime()) {
    const channel = new Channel<StreamFrame>();
    channel.onmessage = onFrame;
    return invoke<string>("sse_connect", { url, method, headers, body, onFrame: channel });
  }
  if (isOhosRuntime()) {
    return ohos.ohosOpenStreamChannel<StreamFrame>(
      "sse_connect",
      { url, method, headers, body },
      ohos.OHOS_STREAM_FRAME_EVENT,
      "frame",
      onFrame
    );
  }
  return fb.previewConnectStream("sse", url, onFrame);
}

export async function sseDisconnect(sessionId: string): Promise<void> {
  if (!isNativeRuntime()) return;
  if (isTauriRuntime()) return invoke<void>("sse_disconnect", { sessionId });
  try {
    await ohos.ohosInvoke<void>("sse_disconnect", { sessionId });
  } finally {
    ohos.ohosCloseStreamChannel(sessionId);
  }
}

export const proxyStatus = (): Promise<ProxyStatus> =>
  route("proxy_status", undefined, fb.previewProxyStatus);
export const proxyStart = (port: number): Promise<ProxyStatus> =>
  route("proxy_start", { port }, () => fb.previewStartProxy(port));
export const proxyStop = (): Promise<ProxyStatus> =>
  route("proxy_stop", undefined, fb.previewStopProxy);
export const proxyListEntries = (): Promise<ProxyTrafficEntry[]> =>
  route("proxy_list_entries", undefined, fb.previewProxyEntries);
export const proxyClearEntries = (): Promise<ProxyStatus> =>
  route("proxy_clear_entries", undefined, fb.previewClearProxy);
export const subscribeProxyEntries = (
  handler: (entry: ProxyTrafficEntry) => void
): Promise<() => void> => listenNative<ProxyTrafficEntry>("apiforge://proxy-entry", handler);

export const mockStatus = (): Promise<MockServerStatus> =>
  route("mock_status", undefined, fb.previewMockStatus);
export const mockStart = (port: number): Promise<MockServerStatus> =>
  route("mock_start", { port }, () => fb.previewStartMock(port));
export const mockStop = (): Promise<MockServerStatus> =>
  route("mock_stop", undefined, fb.previewStopMock);
export const mockUpdateRules = (rules: MockRule[]): Promise<MockServerStatus> =>
  route("mock_update_rules", { rules }, () => fb.previewUpdateMockRules(rules));
export const subscribeMockHits = (
  handler: (payload: { ruleId: string; hitCount: number }) => void
): Promise<() => void> =>
  listenNative<{ ruleId: string; hitCount: number }>("apiforge://mock-hit", handler);

export async function runBenchmark(
  config: BenchmarkConfig,
  onProgress: (progress: BenchmarkProgress) => void
): Promise<BenchmarkReport> {
  if (isTauriRuntime()) {
    const channel = new Channel<BenchmarkProgress>();
    channel.onmessage = onProgress;
    return invoke<BenchmarkReport>("run_benchmark", { config, onProgress: channel });
  }
  if (isOhosRuntime()) {
    return ohos.ohosInvokeChannel<BenchmarkReport, BenchmarkProgress>(
      "run_benchmark",
      { config },
      ohos.OHOS_BENCHMARK_PROGRESS_EVENT,
      "progress",
      onProgress
    );
  }
  return fb.previewRunBenchmark(config, onProgress);
}

export const cancelBenchmark = (runId: string): Promise<boolean> =>
  route("cancel_benchmark", { runId }, () => true);

export * from "./v2Bridge";
export * from "./proxyBridge";
export * from "./protocolBridge";