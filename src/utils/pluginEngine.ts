import type { EnvVariable, HttpRequestSpec, HttpResponseData } from "../types/api";
import type { PluginExecOutcome, WorkspacePlugin } from "../types/v030";
import { redactSecrets } from "./interpolation";

const MAX_PLUGIN_LOGS = 200;

export interface PluginExecutionContext {
  request: HttpRequestSpec;
  response: HttpResponseData | null;
  env: Record<string, string>;
  setHeader: (key: string, value: string) => void;
  removeHeader: (key: string) => void;
  setQueryParam: (key: string, value: string) => void;
  log: (...args: unknown[]) => void;
}

interface PluginConsole {
  log: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

type IsolatedPluginRunner = (
  ctx: PluginExecutionContext,
  sandboxConsole: PluginConsole,
  w: undefined,
  d: undefined,
  g: undefined,
  s: undefined,
  f: undefined,
  x: undefined,
  ws: undefined,
  ls: undefined,
  ss: undefined,
  idb: undefined,
  nav: undefined,
  loc: undefined,
  ev: undefined,
  fn: undefined
) => void;

export const BUILTIN_PLUGIN_TEMPLATES: readonly Omit<WorkspacePlugin, "id" | "updatedAt">[] = [
  {
    name: "Correlation-ID Header Injector",
    version: "1.0.0",
    description: "Adds an X-Request-Id header before sending if none is already set.",
    author: "ApiForge",
    enabled: true,
    phase: "before_request",
    code: [
      'const hasHeader = ctx.request.headers.some((h) => h.enabled && h.key.toLowerCase() === "x-request-id");',
      "if (!hasHeader) {",
      '  const id = "req-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);',
      '  ctx.setHeader("X-Request-Id", id);',
      '  ctx.log("Injected X-Request-Id:", id);',
      "}",
    ].join("\n"),
  },
  {
    name: "Response SLA Timing Auditor",
    version: "1.0.0",
    description: "Logs a warning whenever a response takes longer than 800 ms.",
    author: "ApiForge",
    enabled: true,
    phase: "after_response",
    code: [
      "if (ctx.response && ctx.response.durationMs > 800) {",
      '  ctx.log("[SLA WARN]", ctx.request.method, ctx.request.url, "took", ctx.response.durationMs + "ms (> 800ms)");',
      "}",
    ].join("\n"),
  },
  {
    name: "No-Cache Dev Headers",
    version: "1.0.0",
    description: "Sets Cache-Control: no-cache on outgoing requests during development.",
    author: "ApiForge",
    enabled: true,
    phase: "before_request",
    code: 'ctx.setHeader("Cache-Control", "no-cache");',
  },
  {
    name: "HMAC Timestamp Header",
    version: "1.0.0",
    description: "Adds an X-ApiForge-Timestamp epoch millisecond header before each request.",
    author: "ApiForge",
    enabled: true,
    phase: "before_request",
    code: 'ctx.setHeader("X-ApiForge-Timestamp", String(Date.now()));',
  },
];

function formatArgs(args: unknown[]): string {
  return args
    .map((item) => {
      if (typeof item === "string") return item;
      try {
        return JSON.stringify(item);
      } catch {
        return String(item);
      }
    })
    .join(" ");
}

function buildEnvRecord(envVars: EnvVariable[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of envVars) {
    const key = item.key.trim();
    if (item.enabled && key) out[key] = item.value;
  }
  return out;
}

function createPluginContext(
  req: HttpRequestSpec,
  resp: HttpResponseData | null,
  envVars: EnvVariable[],
  pluginName: string,
  logs: string[]
): { ctx: PluginExecutionContext; sandboxConsole: PluginConsole } {
  const pushLog = (...args: unknown[]): void => {
    if (logs.length >= MAX_PLUGIN_LOGS) return;
    const message = redactSecrets(formatArgs(args), envVars);
    logs.push(`[${pluginName}] ${message}`);
  };

  const ctx: PluginExecutionContext = {
    request: req,
    response: resp,
    env: buildEnvRecord(envVars),
    setHeader: (key: string, value: string): void => {
      const k = String(key).trim();
      if (!k) return;
      const v = String(value ?? "");
      const existing = req.headers.find((h) => h.key.toLowerCase() === k.toLowerCase());
      if (existing) {
        existing.value = v;
        existing.enabled = true;
      } else {
        req.headers.push({ key: k, value: v, enabled: true });
      }
    },
    removeHeader: (key: string): void => {
      const target = String(key).trim().toLowerCase();
      if (!target) return;
      req.headers = req.headers.filter((h) => h.key.toLowerCase() !== target);
    },
    setQueryParam: (key: string, value: string): void => {
      const k = String(key).trim();
      if (!k) return;
      const v = String(value ?? "");
      const existing = req.params.find((p) => p.key === k);
      if (existing) {
        existing.value = v;
        existing.enabled = true;
      } else {
        req.params.push({ key: k, value: v, enabled: true });
      }
    },
    log: pushLog,
  };

  const sandboxConsole: PluginConsole = {
    log: pushLog,
    info: pushLog,
    warn: pushLog,
    error: pushLog,
  };

  return { ctx, sandboxConsole };
}

function runIsolatedCode(code: string, ctx: PluginExecutionContext, sandboxConsole: PluginConsole): void {
  const body = `return (function() {\n"use strict";\n${code}\n})();`;
  const runner = new Function(
    "ctx",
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
    "eval",
    "Function",
    body
  ) as unknown as IsolatedPluginRunner;

  runner.call(
    undefined,
    ctx,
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
    undefined,
    undefined,
    undefined
  );
}

export function executePluginsBeforeRequest(
  plugins: WorkspacePlugin[],
  request: HttpRequestSpec,
  envVars: EnvVariable[]
): PluginExecOutcome {
  let workingReq = structuredClone(request);
  const logs: string[] = [];
  const errors: string[] = [];
  const ranPlugins: string[] = [];

  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    if (plugin.phase !== "before_request" && plugin.phase !== "both") continue;
    if (!plugin.code.trim()) continue;

    const attemptReq = structuredClone(workingReq);
    const { ctx, sandboxConsole } = createPluginContext(attemptReq, null, envVars, plugin.name, logs);
    try {
      runIsolatedCode(plugin.code, ctx, sandboxConsole);
      workingReq = attemptReq;
      ranPlugins.push(plugin.name);
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), envVars);
      errors.push(`[${plugin.name}] ${msg}`);
    }
  }

  return { request: workingReq, logs, errors, ranPlugins };
}

export function executePluginsAfterResponse(
  plugins: WorkspacePlugin[],
  request: HttpRequestSpec,
  response: HttpResponseData,
  envVars: EnvVariable[]
): { logs: string[]; errors: string[]; ranPlugins: string[] } {
  const logs: string[] = [];
  const errors: string[] = [];
  const ranPlugins: string[] = [];

  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    if (plugin.phase !== "after_response" && plugin.phase !== "both") continue;
    if (!plugin.code.trim()) continue;

    const clonedReq = structuredClone(request);
    const clonedResp = structuredClone(response);
    const { ctx, sandboxConsole } = createPluginContext(clonedReq, clonedResp, envVars, plugin.name, logs);
    try {
      runIsolatedCode(plugin.code, ctx, sandboxConsole);
      ranPlugins.push(plugin.name);
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), envVars);
      errors.push(`[${plugin.name}] ${msg}`);
    }
  }

  return { logs, errors, ranPlugins };
}
