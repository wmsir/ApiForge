import { DEFAULT_COLLECTIONS, DEFAULT_ENVIRONMENTS, DEFAULT_MOCK_RULES } from "../data/defaults";
import type {
  AuthConfig,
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
  StoredCookie,
  StreamFrame,
} from "../types/api";
import { computeLatencySummary } from "../utils/format";
import { interpolateRequestSpec } from "../utils/interpolation";

let memCollections: CollectionFile[] = structuredClone(DEFAULT_COLLECTIONS);
let memEnvs: EnvironmentsFile = structuredClone(DEFAULT_ENVIRONMENTS);
let memHistory: HistoryEntry[] = [];
let memLicense: LicenseStatus = {
  state: "free",
  edition: null,
  licenseId: null,
  issuedAt: null,
  expiresAt: null,
  seats: null,
  devKeyBuild: true,
};
let memProxyRunning = false;
let memProxyPort = 8899;
let memProxyEntries: ProxyTrafficEntry[] = [];
let memMockRunning = false;
let memMockPort = 9099;
let memMockRules: MockRule[] = structuredClone(DEFAULT_MOCK_RULES);
let memCookies: StoredCookie[] = [];

export function previewSnapshot() {
  return {
    workspacePath: "./apiforge-preview-workspace",
    collections: structuredClone(memCollections),
    environments: structuredClone(memEnvs),
  };
}

export function previewSaveCollection(col: CollectionFile): CollectionFile {
  const next = {
    ...col,
    fileName: col.fileName || `${col.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.yaml`,
  };
  const idx = memCollections.findIndex((c) => c.id === next.id);
  if (idx >= 0) memCollections[idx] = next;
  else memCollections.push(next);
  return structuredClone(next);
}

export function previewTrashCollection(fileName: string): void {
  memCollections = memCollections.filter((c) => c.fileName !== fileName);
}

export function previewSaveEnvironments(envs: EnvironmentsFile): EnvironmentsFile {
  memEnvs = structuredClone(envs);
  return structuredClone(memEnvs);
}

export async function previewSendHttp(
  request: HttpRequestSpec,
  envVariables: EnvVariable[],
  collectionAuth?: AuthConfig | null,
  collectionHeaders?: KeyValueItem[] | null
): Promise<HttpResponseData> {
  const effectiveReq: HttpRequestSpec = {
    ...request,
    auth:
      request.auth.type === "inherit" && collectionAuth && collectionAuth.type !== "inherit"
        ? collectionAuth
        : request.auth,
    headers: [...(collectionHeaders ?? []), ...request.headers],
  };
  const resolved = interpolateRequestSpec(effectiveReq, envVariables);
  const started = performance.now();
  await new Promise((r) => setTimeout(r, 90));
  const durationMs = Math.max(12, Math.round(performance.now() - started));
  const body = JSON.stringify(
    {
      status: "ok",
      previewMode: true,
      echo: { method: resolved.method, url: resolved.url, params: resolved.params },
      service: "apiforge-preview",
    },
    null,
    2
  );
  const resp: HttpResponseData = {
    status: 200,
    statusText: "OK",
    durationMs,
    sizeBytes: new TextEncoder().encode(body).length,
    headers: [
      { key: "content-type", value: "application/json", enabled: true },
      { key: "x-apiforge-mode", value: "browser-preview", enabled: true },
    ],
    body,
    contentType: "application/json",
    finalUrl: resolved.url,
    sentMethod: resolved.method.toUpperCase(),
    sentHeaders: resolved.headers.filter((h) => h.enabled && h.key.trim()),
    redirected: false,
    cookies: [],
    assertions: request.assertions
      .filter((a) => a.enabled)
      .map((a) => ({
        ruleId: a.id,
        kind: a.kind,
        target: a.target,
        expected: a.expected,
        actual: a.kind === "status_equals" ? "200" : a.kind === "duration_lt" ? `${durationMs}ms` : "ok",
        passed: a.kind === "status_equals" ? a.expected === "200" : true,
      })),
  };
  memHistory.unshift({
    id: `hist-${Date.now()}`,
    timestampMs: Date.now(),
    method: request.method,
    url: resolved.url,
    status: 200,
    durationMs,
    sizeBytes: resp.sizeBytes,
    request,
  });
  return resp;
}

export function previewListHistory(): HistoryEntry[] {
  return structuredClone(memHistory);
}

export function previewClearHistory(): void {
  memHistory = [];
}

export function previewLicenseStatus(): LicenseStatus {
  return structuredClone(memLicense);
}

export function previewActivateLicense(key: string): LicenseStatus {
  if (!/^(AF1|AF|FWP|FWPT)-/i.test(key.trim())) {
    throw new Error("License key must start with AF-, FWP-, or AF1-");
  }
  memLicense = {
    state: "active",
    edition: "pro",
    licenseId: "PREVIEW-PRO-KEY",
    issuedAt: "2026-12-17",
    expiresAt: null,
    seats: 1,
    devKeyBuild: true,
  };
  return structuredClone(memLicense);
}

export function previewDeactivateLicense(): LicenseStatus {
  memLicense = {
    state: "free",
    edition: null,
    licenseId: null,
    issuedAt: null,
    expiresAt: null,
    seats: null,
    devKeyBuild: true,
  };
  return structuredClone(memLicense);
}

export function previewProxyStatus(): ProxyStatus {
  return { running: memProxyRunning, port: memProxyPort, capturedCount: memProxyEntries.length };
}

export function previewStartProxy(port: number): ProxyStatus {
  if (memLicense.state !== "active") throw new Error("Pro license required for proxy_start");
  memProxyRunning = true;
  memProxyPort = port;
  if (memProxyEntries.length === 0) {
    memProxyEntries.push({
      id: `px-${Date.now()}`,
      timestampMs: Date.now(),
      method: "GET",
      url: "http://127.0.0.1:9099/api/health",
      status: 200,
      durationMs: 14,
      requestHeaders: [
        { key: "Authorization", value: "[REDACTED]", enabled: true },
        { key: "Accept", value: "application/json", enabled: true },
      ],
      responseHeaders: [{ key: "Content-Type", value: "application/json", enabled: true }],
      requestBodyPreview: "",
      responseBodyPreview: '{"status":"ok","service":"apiforge-mock"}',
      sizeBytes: 42,
    });
  }
  return previewProxyStatus();
}

export function previewStopProxy(): ProxyStatus {
  memProxyRunning = false;
  return previewProxyStatus();
}

export function previewProxyEntries(): ProxyTrafficEntry[] {
  return structuredClone(memProxyEntries);
}

export function previewClearProxy(): ProxyStatus {
  memProxyEntries = [];
  return previewProxyStatus();
}

export function previewMockStatus(): MockServerStatus {
  return { running: memMockRunning, port: memMockPort, rules: structuredClone(memMockRules) };
}

export function previewStartMock(port: number): MockServerStatus {
  if (memLicense.state !== "active") throw new Error("Pro license required for mock_start");
  memMockRunning = true;
  memMockPort = port;
  return previewMockStatus();
}

export function previewStopMock(): MockServerStatus {
  memMockRunning = false;
  return previewMockStatus();
}

export function previewUpdateMockRules(rules: MockRule[]): MockServerStatus {
  memMockRules = structuredClone(rules);
  return previewMockStatus();
}

export function previewMockGenerateFromCollection(collectionId: string): MockServerStatus {
  const col = memCollections.find((c) => c.id === collectionId);
  if (!col) return previewMockStatus();
  const seen = new Set(memMockRules.map((r) => `${r.method.toUpperCase()} ${r.path}`));
  for (const req of col.requests) {
    let p = (req.url.split(/[?#]/)[0] ?? "/api/mock")
      .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, "")
      .replace(/^\{\{[^}]+\}\}/, "");
    if (!p.startsWith("/")) p = `/${p}`;
    const m = req.method.toUpperCase();
    if (seen.has(`${m} ${p}`)) continue;
    seen.add(`${m} ${p}`);
    memMockRules.push({
      id: `mock-gen-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: req.name, method: m, path: p, matchPrefix: false,
      status: m === "POST" ? 201 : 200, delayMs: 0,
      headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
      body: JSON.stringify({ ok: true, endpoint: req.name, method: m, path: p }, null, 2),
      enabled: true, hitCount: 0,
    });
  }
  return previewMockStatus();
}

export function previewListCookies(): StoredCookie[] { return structuredClone(memCookies); }

export function previewUpsertCookie(cookie: StoredCookie): StoredCookie[] {
  const next: StoredCookie = { ...cookie, id: cookie.id || `ck-${Date.now()}-${Math.random().toString(36).slice(2, 5)}` };
  const idx = memCookies.findIndex(
    (c) => c.id === next.id || (c.domain === next.domain && c.path === next.path && c.name === next.name)
  );
  if (idx >= 0) memCookies[idx] = next; else memCookies.push(next);
  return previewListCookies();
}

export function previewDeleteCookie(id: string): StoredCookie[] {
  memCookies = memCookies.filter((c) => c.id !== id);
  return previewListCookies();
}

export function previewClearCookies(): StoredCookie[] { memCookies = []; return []; }

export function previewConnectStream(
  protocol: "ws" | "sse",
  url: string,
  onFrame: (f: StreamFrame) => void
): string {
  const sid = `preview-${protocol}-${Date.now()}`;
  onFrame({
    id: `f-${Date.now()}`,
    sessionId: sid,
    protocol,
    direction: "sys",
    eventType: "connected",
    payload: `[Browser Preview] Simulated ${protocol.toUpperCase()} connected to ${url}`,
    timestampMs: Date.now(),
  });
  return sid;
}

export async function previewRunBenchmark(
  config: BenchmarkConfig,
  onProgress: (p: BenchmarkProgress) => void
): Promise<BenchmarkReport> {
  if (memLicense.state !== "active") throw new Error("Pro license required for run_benchmark");
  const total = Math.max(1, Math.min(2000, config.totalRequests));
  const runId = `bench-${Date.now()}`;
  const samples: number[] = [];
  for (let i = 1; i <= total; i++) {
    samples.push(8 + (i % 19) * 1.4);
    if (i % Math.max(1, Math.floor(total / 5)) === 0 || i === total) {
      await new Promise((r) => setTimeout(r, 35));
      onProgress({
        runId,
        completed: i,
        total,
        succeeded: i,
        failed: 0,
        elapsedMs: i * 3,
        currentQps: Math.round((i / Math.max(0.05, i * 0.003)) * 100) / 100,
      });
    }
  }
  const summary = computeLatencySummary(samples);
  return {
    runId,
    cancelled: false,
    totalRequests: total,
    completed: total,
    succeeded: total,
    failed: 0,
    elapsedMs: Math.max(50, total * 3),
    qps: Math.round((total / Math.max(0.05, total * 0.003)) * 100) / 100,
    minMs: summary.min,
    avgMs: summary.avg,
    p50Ms: summary.p50,
    p95Ms: summary.p95,
    p99Ms: summary.p99,
    maxMs: summary.max,
    statusHistogram: { "200": total },
  };
}
