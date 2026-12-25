import { dbExecuteQuery } from "../services/protocolBridge";
import { sendHttpRequest } from "../services/tauriBridge";
import type {
  BodyConfig, DbQueryRequest, DbQueryResponse, EnvVariable, HttpRequestSpec,
  HttpResponseData, KeyValueItem, ScriptLogEntry, ScriptTestResult,
} from "../types/api";
import { interpolateTemplate, redactSecrets } from "./interpolation";
import { createExpect } from "./scriptExpect";
import type { ScriptExecutionOutcome } from "./scriptRunner";

export interface SendRequestInput {
  url: string;
  method?: string;
  header?: Record<string, string> | Array<{ key: string; value: string }>;
  headers?: Record<string, string> | Array<{ key: string; value: string }>;
  body?: string | { mode?: string; raw?: string; urlencoded?: Array<{ key: string; value: string }> };
  timeoutMs?: number;
}

export interface SendRequestResponse {
  code: number; status: string; responseTime: number; responseSize: number;
  headers: { get: (name: string) => string | undefined; has: (name: string) => boolean; all: () => KeyValueItem[] };
  text: () => string; json: () => unknown; raw: HttpResponseData;
}

export interface AsyncScriptOptions {
  depth?: number; maxDepth?: number; timeoutMs?: number;
  sendRequest?: (request: HttpRequestSpec, envVariables: EnvVariable[]) => Promise<HttpResponseData>;
  dbQuery?: (req: DbQueryRequest) => Promise<DbQueryResponse>;
}

type AsyncFnCtor = new (...args: string[]) => (...args: unknown[]) => Promise<unknown>;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as AsyncFnCtor;
const MAX_LOGS = 100;
const MAX_SUB_REQUESTS = 20;
const DEFAULT_MAX_DEPTH = 3;
const DEFAULT_TIMEOUT_MS = 30_000;

function makeVarStore(initial: EnvVariable[], onChange: (key: string, value: string | null) => void) {
  const map = new Map<string, string>();
  for (const v of initial) if (v.enabled && v.key.trim()) map.set(v.key.trim(), v.value);
  return {
    map,
    api: {
      get: (k: string): string | undefined => map.get(String(k)),
      has: (k: string): boolean => map.has(String(k)),
      set: (k: string, val: unknown): void => {
        const key = String(k).trim();
        if (!key) return;
        const v = val == null ? "" : typeof val === "string" ? val : JSON.stringify(val);
        map.set(key, v);
        onChange(key, v);
      },
      unset: (k: string): void => {
        const key = String(k).trim();
        if (!key) return;
        map.delete(key);
        onChange(key, null);
      },
      toObject: (): Record<string, string> => Object.fromEntries(map.entries()),
    },
  };
}

function formatArgs(args: unknown[]): string {
  return args.map((a) => {
    if (typeof a === "string") return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  }).join(" ");
}

function parseSendInput(input: string | SendRequestInput): HttpRequestSpec {
  const obj: SendRequestInput = typeof input === "string" ? { url: input } : input;
  const rawHeaders = obj.headers ?? obj.header;
  const headers: KeyValueItem[] = [];
  if (Array.isArray(rawHeaders)) {
    for (const h of rawHeaders) if (h?.key) headers.push({ key: String(h.key), value: String(h.value ?? ""), enabled: true });
  } else if (rawHeaders && typeof rawHeaders === "object") {
    for (const [k, v] of Object.entries(rawHeaders)) headers.push({ key: k, value: String(v ?? ""), enabled: true });
  }
  let body: BodyConfig = { mode: "none" };
  if (typeof obj.body === "string") {
    body = { mode: "raw", content: obj.body, content_type: "text/plain" };
  } else if (obj.body && typeof obj.body === "object") {
    if (obj.body.mode === "urlencoded" && Array.isArray(obj.body.urlencoded)) {
      body = { mode: "form", fields: obj.body.urlencoded.map((f) => ({ key: String(f.key ?? ""), value: String(f.value ?? ""), enabled: true })) };
    } else if (typeof obj.body.raw === "string") {
      const ct = headers.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "";
      body = ct.includes("json") ? { mode: "json", content: obj.body.raw } : { mode: "raw", content: obj.body.raw, content_type: ct || "text/plain" };
    }
  }
  return {
    id: `subreq-${Date.now().toString(36)}`, name: "Script Sub-Request",
    method: (obj.method ?? "GET").toUpperCase(), url: String(obj.url ?? ""),
    params: [], headers, auth: { type: "none" }, body, assertions: [],
    timeoutMs: obj.timeoutMs ?? 15000, followRedirects: true, verifyTls: true,
  };
}

function wrapSendResponse(resp: HttpResponseData): SendRequestResponse {
  return {
    code: resp.status, status: resp.statusText, responseTime: resp.durationMs, responseSize: resp.sizeBytes,
    headers: {
      get: (n: string) => resp.headers.find((h) => h.key.toLowerCase() === String(n).toLowerCase())?.value,
      has: (n: string) => resp.headers.some((h) => h.key.toLowerCase() === String(n).toLowerCase()),
      all: () => resp.headers,
    },
    text: () => resp.body, json: (): unknown => JSON.parse(resp.body), raw: resp,
  };
}

function buildResponseApi(resp: HttpResponseData) {
  const w = wrapSendResponse(resp);
  return {
    code: w.code, status: w.status, responseTime: w.responseTime, responseSize: w.responseSize,
    text: w.text, json: w.json, headers: { get: w.headers.get, has: w.headers.has },
    to: {
      have: {
        status: (expected: number | string) => {
          const ok = typeof expected === "number" ? resp.status === expected : resp.statusText === expected;
          if (!ok) throw new Error(`Expected status ${String(expected)} but got ${resp.status} ${resp.statusText}`);
        },
        header: (name: string) => {
          if (!w.headers.has(name)) throw new Error(`Expected response header "${name}" to exist`);
        },
        jsonBody: (path?: string) => {
          const parsed: unknown = JSON.parse(resp.body);
          if (path && (!parsed || typeof parsed !== "object" || !(path in (parsed as Record<string, unknown>)))) {
            throw new Error(`Expected JSON body to have property "${path}"`);
          }
        },
      },
    },
  };
}

function upsertKv(list: KeyValueItem[], key: string, value: string, ci: boolean): void {
  const k = key.trim();
  if (!k) return;
  const ex = list.find((i) => (ci ? i.key.toLowerCase() === k.toLowerCase() : i.key === k));
  if (ex) { ex.value = value; ex.enabled = true; } else list.push({ key: k, value, enabled: true });
}

const EMPTY_ERR_RESP: HttpResponseData = {
  status: 0, statusText: "Error", durationMs: 0, sizeBytes: 0, headers: [], body: "", contentType: "", finalUrl: "", assertions: [],
};

async function runScriptCore(
  phase: "pre" | "post",
  code: string,
  request: HttpRequestSpec,
  response: HttpResponseData | null,
  envVars: EnvVariable[],
  globalVars: EnvVariable[],
  opts: AsyncScriptOptions = {}
): Promise<ScriptExecutionOutcome> {
  const clonedReq = structuredClone(request);
  const envUpdates: { key: string; value: string | null }[] = [];
  const globalUpdates: { key: string; value: string | null }[] = [];
  const logs: ScriptLogEntry[] = [];
  const tests: ScriptTestResult[] = [];
  const allSecrets = [...globalVars, ...envVars];
  if (!code.trim()) return { request: clonedReq, envUpdates, globalUpdates, logs, tests, error: null };

  const globalsStore = makeVarStore(globalVars, (key, value) => globalUpdates.push({ key, value }));
  const envStore = makeVarStore(envVars, (key, value) => envUpdates.push({ key, value }));
  const pendingOps: Promise<void>[] = [];
  const depth = opts.depth ?? 0;
  const maxDepth = opts.maxDepth ?? DEFAULT_MAX_DEPTH;
  let subRequestCount = 0;

  const currentMergedVars = (): EnvVariable[] => {
    const merged = new Map<string, EnvVariable>();
    for (const [k, v] of globalsStore.map) merged.set(k, { key: k, value: v, secret: false, enabled: true });
    for (const [k, v] of envStore.map) merged.set(k, { key: k, value: v, secret: false, enabled: true });
    return Array.from(merged.values());
  };

  const pushLog = (level: ScriptLogEntry["level"], args: unknown[]) => {
    if (logs.length < MAX_LOGS) logs.push({ level, phase, message: redactSecrets(formatArgs(args), allSecrets) });
  };
  const sandboxConsole = {
    log: (...a: unknown[]) => pushLog("log", a),
    info: (...a: unknown[]) => pushLog("info", a),
    warn: (...a: unknown[]) => pushLog("warn", a),
    error: (...a: unknown[]) => pushLog("error", a),
  };

  const sendReq = (
    urlOrReq: string | SendRequestInput,
    cb?: (err: Error | null, res?: SendRequestResponse) => void
  ): Promise<SendRequestResponse> => {
    const promise = (async () => {
      if (depth >= maxDepth) throw new Error(`pm.sendRequest max recursion depth (${maxDepth}) exceeded`);
      if (++subRequestCount > MAX_SUB_REQUESTS) throw new Error(`pm.sendRequest call limit (${MAX_SUB_REQUESTS}) exceeded`);
      const transport = opts.sendRequest ?? ((r, v) => sendHttpRequest(r, v));
      return wrapSendResponse(await transport(parseSendInput(urlOrReq), currentMergedVars()));
    })();
    if (typeof cb === "function") {
      pendingOps.push(promise.then(
        (res) => { try { cb(null, res); } catch (e) { pushLog("error", ["[sendRequest callback error]", String(e)]); } },
        (err: unknown) => { try { cb(err instanceof Error ? err : new Error(String(err)), undefined); } catch (e) { pushLog("error", ["[sendRequest callback error]", String(e)]); } }
      ));
      return promise.catch(() => wrapSendResponse(EMPTY_ERR_RESP));
    }
    return promise;
  };

  const pm: Record<string, unknown> = {
    environment: envStore.api,
    globals: globalsStore.api,
    variables: {
      get: (k: string) => envStore.api.get(k) ?? globalsStore.api.get(k),
      has: (k: string) => envStore.api.has(k) || globalsStore.api.has(k),
      set: (k: string, v: unknown) => envStore.api.set(k, v),
      replaceIn: (tpl: string) => interpolateTemplate(String(tpl), currentMergedVars()),
    },
    request: {
      get url() { return clonedReq.url; },
      set url(v: string) { clonedReq.url = String(v); },
      get method() { return clonedReq.method; },
      set method(v: string) { clonedReq.method = String(v).toUpperCase(); },
      headers: {
        get: (n: string) => clonedReq.headers.find((h) => h.enabled && h.key.toLowerCase() === String(n).toLowerCase())?.value,
        add: (item: { key: string; value: string } | string, val?: string) => {
          const k = typeof item === "string" ? item : item.key;
          if (k.trim()) clonedReq.headers.push({ key: k.trim(), value: typeof item === "string" ? String(val ?? "") : String(item.value ?? ""), enabled: true });
        },
        upsert: (item: { key: string; value: string } | string, val?: string) =>
          upsertKv(clonedReq.headers, typeof item === "string" ? item : item.key, typeof item === "string" ? String(val ?? "") : String(item.value ?? ""), true),
        remove: (n: string) => { clonedReq.headers = clonedReq.headers.filter((h) => h.key.toLowerCase() !== String(n).toLowerCase()); },
      },
      query: {
        add: (k: string, v: string) => { if (String(k).trim()) clonedReq.params.push({ key: String(k).trim(), value: String(v ?? ""), enabled: true }); },
        upsert: (k: string, v: string) => upsertKv(clonedReq.params, String(k), String(v ?? ""), false),
        remove: (k: string) => { clonedReq.params = clonedReq.params.filter((p) => p.key !== String(k)); },
      },
    },
    response: response ? buildResponseApi(response) : undefined,
    expect: createExpect,
    sendRequest: sendReq,
    db: {
      query: (req: DbQueryRequest): Promise<DbQueryResponse> => {
        const vars = currentMergedVars();
        return (opts.dbQuery ?? dbExecuteQuery)({
          ...req,
          host: interpolateTemplate(req.host, vars),
          username: req.username ? interpolateTemplate(req.username, vars) : req.username,
          password: req.password ? interpolateTemplate(req.password, vars) : req.password,
          database: req.database ? interpolateTemplate(req.database, vars) : req.database,
          command: interpolateTemplate(req.command, vars),
        });
      },
    },
    test: (name: string, fn: () => void | Promise<void>): Promise<void> => {
      const idx = tests.length;
      tests.push({ name: String(name), passed: false });
      const task = Promise.resolve().then(() => fn()).then(
        () => { tests[idx] = { name: String(name), passed: true }; },
        (err: unknown) => { tests[idx] = { name: String(name), passed: false, error: redactSecrets(err instanceof Error ? err.message : String(err), allSecrets) }; }
      );
      pendingOps.push(task);
      return task;
    },
  };

  let error: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const runner = new AsyncFunction(
      "pm", "fox", "console", "window", "document", "globalThis", "self",
      "fetch", "XMLHttpRequest", "WebSocket", "localStorage", "sessionStorage",
      "indexedDB", "navigator", "location", `"use strict";\n${code}`
    );
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const runPromise = (async () => {
      await runner(pm, pm, sandboxConsole, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined);
      while (pendingOps.length > 0) await Promise.allSettled(pendingOps.splice(0, pendingOps.length));
    })();
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Script timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    await Promise.race([runPromise, timeoutPromise]);
  } catch (err) {
    error = redactSecrets(err instanceof Error ? err.message : String(err), allSecrets);
    pushLog("error", [`[${phase}-script error]`, error]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  return { request: clonedReq, envUpdates, globalUpdates, logs, tests, error };
}

export function runPreRequestScriptAsync(
  code: string, request: HttpRequestSpec, envVars: EnvVariable[], globalVars: EnvVariable[], opts?: AsyncScriptOptions
): Promise<ScriptExecutionOutcome> {
  return runScriptCore("pre", code, request, null, envVars, globalVars, opts);
}

export function runPostResponseScriptAsync(
  code: string, request: HttpRequestSpec, response: HttpResponseData, envVars: EnvVariable[], globalVars: EnvVariable[], opts?: AsyncScriptOptions
): Promise<ScriptExecutionOutcome> {
  return runScriptCore("post", code, request, response, envVars, globalVars, opts);
}
