import type {
  EnvVariable,
  HttpRequestSpec,
  HttpResponseData,
  ScriptLogEntry,
  ScriptTestResult,
} from "../types/api";
import type { VisualizerSpec } from "../types/v100";
import { interpolateTemplate, redactSecrets } from "./interpolation";
import { createExpect } from "./scriptExpect";

export interface ScriptExecutionOutcome {
  request: HttpRequestSpec;
  envUpdates: { key: string; value: string | null }[];
  globalUpdates: { key: string; value: string | null }[];
  collectionUpdates?: { key: string; value: string | null }[];
  logs: ScriptLogEntry[];
  tests: ScriptTestResult[];
  error: string | null;
  nextRequest?: string | null;
  visualizer?: VisualizerSpec | null;
}

function makeVarStore(
  initial: EnvVariable[],
  onChange: (key: string, value: string | null) => void
) {
  const map = new Map<string, string>();
  for (const v of initial) {
    if (v.enabled && v.key.trim()) map.set(v.key.trim(), v.value);
  }
  return {
    map,
    api: {
      get: (key: string): string | undefined => map.get(String(key)),
      has: (key: string): boolean => map.has(String(key)),
      set: (key: string, value: unknown): void => {
        const k = String(key).trim();
        if (!k) return;
        const v = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
        map.set(k, v);
        onChange(k, v);
      },
      unset: (key: string): void => {
        const k = String(key).trim();
        if (!k) return;
        map.delete(k);
        onChange(k, null);
      },
      toObject: (): Record<string, string> => Object.fromEntries(map.entries()),
    },
  };
}

function formatLogArgs(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === "string") return a;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(" ");
}

function executeIsolated(code: string, pm: Record<string, unknown>, sandboxConsole: Record<string, unknown>): void {
  const runner = new Function(
    "pm",
    "fox",
    "console",
    "window",
    "document",
    "globalThis",
    "self",
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "localStorage",
    "sessionStorage",
    "indexedDB",
    "navigator",
    "location",
    `"use strict";\n${code}`
  );
  runner(
    pm,
    pm,
    sandboxConsole,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  );
}

/** Runs Postman (`pm.*`) / Apifox (`fox.*`) Pre-request or Post-response script in an isolated sandbox. */
export function runRequestScript(params: {
  phase: "pre" | "post";
  script: string;
  request: HttpRequestSpec;
  response?: HttpResponseData | null;
  envVars: EnvVariable[];
  globalVars: EnvVariable[];
}): ScriptExecutionOutcome {
  const clonedReq = structuredClone(params.request);
  const envUpdates: { key: string; value: string | null }[] = [];
  const globalUpdates: { key: string; value: string | null }[] = [];
  const logs: ScriptLogEntry[] = [];
  const tests: ScriptTestResult[] = [];
  let visualizer: VisualizerSpec | null | undefined;
  const allSecrets = [...params.globalVars, ...params.envVars];

  if (!params.script.trim()) {
    return { request: clonedReq, envUpdates, globalUpdates, logs, tests, error: null };
  }

  const globalsStore = makeVarStore(params.globalVars, (key, value) => globalUpdates.push({ key, value }));
  const envStore = makeVarStore(params.envVars, (key, value) => envUpdates.push({ key, value }));

  const currentMergedVars = (): EnvVariable[] => {
    const merged = new Map<string, EnvVariable>();
    for (const [k, v] of globalsStore.map) merged.set(k, { key: k, value: v, secret: false, enabled: true });
    for (const [k, v] of envStore.map) merged.set(k, { key: k, value: v, secret: false, enabled: true });
    return Array.from(merged.values());
  };

  const pushLog = (level: ScriptLogEntry["level"], args: unknown[]) => {
    if (logs.length >= 100) return;
    logs.push({
      level,
      phase: params.phase,
      message: redactSecrets(formatLogArgs(args), allSecrets),
    });
  };

  const sandboxConsole = {
    log: (...args: unknown[]) => pushLog("log", args),
    info: (...args: unknown[]) => pushLog("info", args),
    warn: (...args: unknown[]) => pushLog("warn", args),
    error: (...args: unknown[]) => pushLog("error", args),
  };

  const headersApi = {
    get: (name: string) =>
      clonedReq.headers.find((h) => h.enabled && h.key.toLowerCase() === String(name).toLowerCase())?.value,
    add: (item: { key: string; value: string } | string, val?: string) => {
      const key = typeof item === "string" ? item : item.key;
      const value = typeof item === "string" ? String(val ?? "") : String(item.value ?? "");
      if (key.trim()) clonedReq.headers.push({ key: key.trim(), value, enabled: true });
    },
    upsert: (item: { key: string; value: string } | string, val?: string) => {
      const key = typeof item === "string" ? item : item.key;
      const value = typeof item === "string" ? String(val ?? "") : String(item.value ?? "");
      const existing = clonedReq.headers.find((h) => h.key.toLowerCase() === key.trim().toLowerCase());
      if (existing) {
        existing.value = value;
        existing.enabled = true;
      } else if (key.trim()) {
        clonedReq.headers.push({ key: key.trim(), value, enabled: true });
      }
    },
    remove: (name: string) => {
      clonedReq.headers = clonedReq.headers.filter((h) => h.key.toLowerCase() !== String(name).toLowerCase());
    },
  };

  const queryApi = {
    add: (key: string, value: string) => {
      if (String(key).trim()) clonedReq.params.push({ key: String(key).trim(), value: String(value ?? ""), enabled: true });
    },
    upsert: (key: string, value: string) => {
      const k = String(key).trim();
      const existing = clonedReq.params.find((p) => p.key === k);
      if (existing) { existing.value = String(value ?? ""); existing.enabled = true; }
      else if (k) clonedReq.params.push({ key: k, value: String(value ?? ""), enabled: true });
    },
    remove: (key: string) => {
      clonedReq.params = clonedReq.params.filter((p) => p.key !== String(key));
    },
  };

  const variablesApi = {
    get: (key: string) => envStore.api.get(key) ?? globalsStore.api.get(key),
    has: (key: string) => envStore.api.has(key) || globalsStore.api.has(key),
    set: (key: string, value: unknown) => envStore.api.set(key, value),
    replaceIn: (template: string) => interpolateTemplate(String(template), currentMergedVars()),
  };

  const resp = params.response;
  const responseApi = resp
    ? {
        code: resp.status,
        status: resp.statusText,
        responseTime: resp.durationMs,
        responseSize: resp.sizeBytes,
        text: () => resp.body,
        json: (): unknown => JSON.parse(resp.body),
        headers: {
          get: (name: string) =>
            resp.headers.find((h) => h.key.toLowerCase() === String(name).toLowerCase())?.value,
          has: (name: string) =>
            resp.headers.some((h) => h.key.toLowerCase() === String(name).toLowerCase()),
        },
        to: {
          have: {
            status: (expected: number | string) => {
              const ok = typeof expected === "number" ? resp.status === expected : resp.statusText === expected;
              if (!ok) throw new Error(`Expected status ${String(expected)} but got ${resp.status} ${resp.statusText}`);
            },
            header: (name: string) => {
              if (!resp.headers.some((h) => h.key.toLowerCase() === name.toLowerCase())) {
                throw new Error(`Expected response header "${name}" to exist`);
              }
            },
            jsonBody: (path?: string) => {
              const parsed: unknown = JSON.parse(resp.body);
              if (path && (!parsed || typeof parsed !== "object" || !(path in (parsed as Record<string, unknown>)))) {
                throw new Error(`Expected JSON body to have property "${path}"`);
              }
            },
          },
        },
      }
    : undefined;

  const pm: Record<string, unknown> = {
    environment: envStore.api,
    globals: globalsStore.api,
    variables: variablesApi,
    request: {
      get url() { return clonedReq.url; },
      set url(v: string) { clonedReq.url = String(v); },
      get method() { return clonedReq.method; },
      set method(v: string) { clonedReq.method = String(v).toUpperCase(); },
      headers: headersApi,
      query: queryApi,
    },
    response: responseApi,
    visualizer: {
      set: (template: string, data?: Record<string, unknown>) => {
        visualizer = { template: String(template ?? ""), data: data && typeof data === "object" ? data : {} };
      },
      clear: () => { visualizer = null; },
    },
    expect: createExpect,
    test: (name: string, fn: () => void) => {
      try {
        fn();
        tests.push({ name: String(name), passed: true });
      } catch (err) {
        tests.push({
          name: String(name),
          passed: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };

  let error: string | null = null;
  try {
    executeIsolated(params.script, pm, sandboxConsole);
  } catch (err) {
    error = redactSecrets(err instanceof Error ? err.message : String(err), allSecrets);
    pushLog("error", [`[${params.phase}-script error]`, error]);
  }

  return { request: clonedReq, envUpdates, globalUpdates, logs, tests, error, ...(visualizer !== undefined ? { visualizer } : {}) };
}
