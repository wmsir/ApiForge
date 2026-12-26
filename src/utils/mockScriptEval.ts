import type { KeyValueItem } from "../types/api";
import type { MockJsEvalResult } from "../types/v060";

export interface MockScriptRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
}

const MAX_LOGS = 100;

function formatLogArgs(args: unknown[]): string {
  return args.map((a) => {
    if (typeof a === "string") return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  }).join(" ");
}

export function evaluateMockScript(code: string, req: MockScriptRequest): MockJsEvalResult {
  const logs: string[] = [];
  const headerMap = new Map<string, string>();
  let status = 200;
  let body = "";
  let delayMs = 0;

  if (!code.trim()) {
    return { ok: true, status, headers: [], body, delayMs, logs, error: null };
  }

  const pushLog = (...args: unknown[]) => {
    if (logs.length < MAX_LOGS) logs.push(formatLogArgs(args));
  };
  const sandboxConsole = { log: pushLog, info: pushLog, warn: pushLog, error: pushLog };

  const reqApi = Object.freeze({
    method: String(req.method || "GET").toUpperCase(),
    path: String(req.path || "/"),
    query: { ...(req.query || {}) },
    headers: { ...(req.headers || {}) },
    body: String(req.body ?? ""),
    json: (): unknown => JSON.parse(req.body || "{}"),
  });

  const headersProxy: Record<string, string> = {};
  const syncHeadersObj = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of headerMap.entries()) out[k] = v;
    return out;
  };

  const resApi = {
    get status(): number { return status; },
    set status(val: number) {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 100 && n <= 599) status = Math.trunc(n);
    },
    get delayMs(): number { return delayMs; },
    set delayMs(val: number) {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) delayMs = Math.min(Math.trunc(n), 30_000);
    },
    get body(): string { return body; },
    set body(val: unknown) {
      body = typeof val === "string" ? val : JSON.stringify(val ?? "");
    },
    get headers(): Record<string, string> { return headersProxy; },
    set headers(obj: Record<string, string>) {
      headerMap.clear();
      for (const k of Object.keys(headersProxy)) delete headersProxy[k];
      if (obj && typeof obj === "object") {
        for (const [k, v] of Object.entries(obj)) {
          headerMap.set(k, String(v ?? ""));
          headersProxy[k] = String(v ?? "");
        }
      }
    },
    setHeader(key: string, value: string): void {
      const k = String(key).trim();
      if (!k) return;
      headerMap.set(k, String(value ?? ""));
      headersProxy[k] = String(value ?? "");
    },
    json(data: unknown, statusCode?: number): void {
      if (typeof statusCode === "number" && statusCode >= 100 && statusCode <= 599) status = Math.trunc(statusCode);
      headerMap.set("Content-Type", "application/json; charset=utf-8");
      headersProxy["Content-Type"] = "application/json; charset=utf-8";
      body = JSON.stringify(data, null, 2);
    },
  };

  try {
    const fn = new Function(
      "req", "res", "console", "window", "document", "globalThis", "self",
      "fetch", "XMLHttpRequest", "WebSocket", "localStorage", "sessionStorage",
      "indexedDB", "navigator", "location", "Function",
      `"use strict";\n${code}`
    );
    fn(
      reqApi, resApi, sandboxConsole,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined
    );
    for (const [k, v] of Object.entries(headersProxy)) {
      if (k.trim()) headerMap.set(k.trim(), String(v ?? ""));
    }
    const headers: KeyValueItem[] = Object.entries(syncHeadersObj()).map(([key, value]) => ({
      key, value, enabled: true,
    }));
    return { ok: true, status, headers, body, delayMs, logs, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pushLog("[mock-script error]", message);
    return { ok: false, status: 500, headers: [], body: "", delayMs: 0, logs, error: message };
  }
}
