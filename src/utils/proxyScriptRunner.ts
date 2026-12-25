import type { KeyValueItem } from "../types/api";
import type {
  ProxyScriptEvalEvent, ProxyScriptEvalResult, ProxyScriptPhase,
} from "../types/protocols";

export interface ProxyScriptSnippet {
  id: string;
  titleEn: string;
  titleZh: string;
  phase: ProxyScriptPhase;
  code: string;
}

export interface ProxyScriptRunOutput {
  result: ProxyScriptEvalResult;
  logs: string[];
}

export const PROXY_SCRIPT_SNIPPETS: ProxyScriptSnippet[] = [
  {
    id: "add-auth-header",
    titleEn: "Add Auth Header",
    titleZh: "注入鉴权请求头",
    phase: "request",
    code: [
      "function onRequest(context, request) {",
      '  request.headers["Authorization"] = "Bearer dev-token-123";',
      '  request.headers["X-Proxy-Script"] = "apiforge";',
      "  return request;",
      "}",
    ].join("\n"),
  },
  {
    id: "modify-json-field",
    titleEn: "Modify JSON Field",
    titleZh: "修改 JSON 响应字段",
    phase: "response",
    code: [
      "function onResponse(context, request, response) {",
      "  const data = response.json();",
      "  if (data && typeof data === 'object') {",
      "    data.debugPatched = true;",
      "    response.setJson(data);",
      "  }",
      "  return response;",
      "}",
    ].join("\n"),
  },
  {
    id: "mock-response",
    titleEn: "Mock Response",
    titleZh: "本地伪造响应 (Mock)",
    phase: "response",
    code: [
      "function onResponse(context, request, response) {",
      "  response.status = 200;",
      '  response.headers["Content-Type"] = "application/json; charset=utf-8";',
      '  response.setJson({ code: 0, message: "mocked", path: request.url });',
      "  return response;",
      "}",
    ].join("\n"),
  },
  {
    id: "block-path",
    titleEn: "Block Path",
    titleZh: "拦截指定路径请求",
    phase: "request",
    code: [
      "function onRequest(context, request) {",
      '  if (request.url.includes("/telemetry") || request.url.includes("/analytics")) {',
      "    context.abort();",
      "  }",
      "  return request;",
      "}",
    ].join("\n"),
  },
];

const SHADOW_GLOBALS = [
  "window", "document", "globalThis", "self", "fetch", "XMLHttpRequest",
  "WebSocket", "localStorage", "sessionStorage", "indexedDB", "navigator", "location",
] as const;

interface ScriptMessageObject {
  method?: string;
  url?: string;
  status?: number;
  headers: Record<string, string>;
  body: string;
  json: () => unknown;
  setJson: (obj: unknown) => void;
  getHeader: (name: string) => string | undefined;
  setHeader: (name: string, value: string) => void;
  removeHeader: (name: string) => void;
}

function kvToMap(items: KeyValueItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of items) {
    if (item.enabled && item.key.trim()) out[item.key] = item.value;
  }
  return out;
}

function mapToKv(obj: Record<string, string>): KeyValueItem[] {
  return Object.entries(obj)
    .filter(([k]) => k.trim().length > 0)
    .map(([key, value]) => ({ key, value: String(value ?? ""), enabled: true }));
}

function headersEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length &&
    ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
}

function formatArgs(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === "string") return a;
      try { return JSON.stringify(a); } catch { return String(a); }
    })
    .join(" ");
}

function makeMessageObj(initial: {
  method?: string;
  url?: string;
  status?: number;
  headers: Record<string, string>;
  body: string;
}): ScriptMessageObject {
  const msg: ScriptMessageObject = {
    ...(initial.method !== undefined ? { method: initial.method } : {}),
    ...(initial.url !== undefined ? { url: initial.url } : {}),
    ...(initial.status !== undefined ? { status: initial.status } : {}),
    headers: initial.headers,
    body: initial.body,
    json: () => (msg.body.trim() ? JSON.parse(msg.body) : null),
    setJson: (obj: unknown) => { msg.body = JSON.stringify(obj); },
    getHeader: (name: string) => {
      const lower = String(name).toLowerCase();
      const found = Object.keys(msg.headers).find((k) => k.toLowerCase() === lower);
      return found ? msg.headers[found] : undefined;
    },
    setHeader: (name: string, value: string) => {
      const target = String(name).trim();
      if (!target) return;
      const lower = target.toLowerCase();
      const existing = Object.keys(msg.headers).find((k) => k.toLowerCase() === lower);
      if (existing && existing !== target) delete msg.headers[existing];
      msg.headers[target] = String(value ?? "");
    },
    removeHeader: (name: string) => {
      const lower = String(name).toLowerCase();
      for (const k of Object.keys(msg.headers)) {
        if (k.toLowerCase() === lower) delete msg.headers[k];
      }
    },
  };
  return msg;
}

function runSandboxed(
  code: string,
  phase: string,
  context: Record<string, unknown>,
  request: ScriptMessageObject,
  response: ScriptMessageObject | undefined,
  sandboxConsole: Record<string, unknown>
): unknown {
  const body = [
    '"use strict";',
    code,
    'if (__phase === "request" && typeof onRequest === "function") return onRequest(context, request);',
    'if (__phase === "response" && typeof onResponse === "function") return onResponse(context, request, response);',
    "return undefined;",
  ].join("\n");
  const fn = new Function(
    "context", "request", "response", "console", "__phase", ...SHADOW_GLOBALS, body
  );
  return fn(context, request, response, sandboxConsole, phase);
}

export function executeProxyScriptWithLogs(event: ProxyScriptEvalEvent): ProxyScriptRunOutput {
  const logs: string[] = [];
  if (!event.code.trim()) {
    return { logs, result: { id: event.id, modified: false, abort: false } };
  }

  let aborted = false;
  const origHeaders = kvToMap(event.headers);
  const workingHeaders: Record<string, string> = { ...origHeaders };
  const isResponse = event.phase === "response";

  const requestObj = makeMessageObj({
    method: event.method,
    url: event.url,
    headers: isResponse ? {} : workingHeaders,
    body: isResponse ? "" : event.body,
  });
  const responseObj = isResponse
    ? makeMessageObj({ status: event.status ?? 200, headers: workingHeaders, body: event.body })
    : undefined;

  const pushLog = (prefix: string, args: unknown[]) => {
    if (logs.length < 60) logs.push(`${prefix}${formatArgs(args)}`);
  };
  const sandboxConsole = {
    log: (...args: unknown[]) => pushLog("", args),
    info: (...args: unknown[]) => pushLog("[info] ", args),
    warn: (...args: unknown[]) => pushLog("[warn] ", args),
    error: (...args: unknown[]) => pushLog("[error] ", args),
  };
  const context: Record<string, unknown> = {
    phase: event.phase, ruleId: event.ruleId, url: event.url, method: event.method,
    abort: () => { aborted = true; },
    log: (...args: unknown[]) => pushLog("", args),
  };

  try {
    const ret = runSandboxed(event.code, event.phase, context, requestObj, responseObj, sandboxConsole);
    if (aborted) return { logs, result: { id: event.id, modified: true, abort: true } };

    const activeObj =
      ret && typeof ret === "object" && "headers" in (ret as Record<string, unknown>)
        ? (ret as ScriptMessageObject)
        : isResponse && responseObj ? responseObj : requestObj;
    const nextHeaders =
      activeObj.headers && typeof activeObj.headers === "object" ? activeObj.headers : workingHeaders;
    const nextBody = typeof activeObj.body === "string" ? activeObj.body : event.body;

    if (isResponse) {
      const nextStatus = typeof activeObj.status === "number" && Number.isFinite(activeObj.status)
        ? Math.round(activeObj.status) : (event.status ?? 200);
      const changed = nextStatus !== (event.status ?? 200) || nextBody !== event.body || !headersEqual(origHeaders, nextHeaders);
      return {
        logs,
        result: {
          id: event.id, modified: changed, abort: false,
          status: changed ? nextStatus : null,
          headers: changed ? mapToKv(nextHeaders) : null,
          body: changed ? nextBody : null,
        },
      };
    }

    const nextMethod = typeof activeObj.method === "string" && activeObj.method.trim()
      ? activeObj.method.trim().toUpperCase() : event.method;
    const nextUrl = typeof activeObj.url === "string" && activeObj.url.trim()
      ? activeObj.url.trim() : event.url;
    const changed = nextMethod !== event.method || nextUrl !== event.url ||
      nextBody !== event.body || !headersEqual(origHeaders, nextHeaders);
    return {
      logs,
      result: {
        id: event.id, modified: changed, abort: false,
        method: changed ? nextMethod : null,
        url: changed ? nextUrl : null,
        headers: changed ? mapToKv(nextHeaders) : null,
        body: changed ? nextBody : null,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pushLog("[error] ", [message]);
    return { logs, result: { id: event.id, modified: false, abort: false, error: message } };
  }
}

export function executeProxyScript(event: ProxyScriptEvalEvent): ProxyScriptEvalResult {
  return executeProxyScriptWithLogs(event).result;
}
