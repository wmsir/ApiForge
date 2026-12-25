import type { EnvVariable, HttpRequestSpec, HttpResponseData } from "../types/api";
import type { WorkspacePlugin } from "../types/v030";
import type {
  PluginRegistryItem, PluginUiWidget, PluginWidgetBadge, PluginWidgetMetric,
} from "../types/v040";
import { redactSecrets } from "./interpolation";

const MAX_WIDGETS_PER_PLUGIN = 4;
const MAX_WIDGET_ROWS = 25;
const VALID_TONES = new Set<NonNullable<PluginWidgetBadge["tone"]>>([
  "emerald", "amber", "rose", "indigo", "slate",
]);

interface WidgetInput {
  title?: unknown; badges?: unknown; metrics?: unknown; rows?: unknown; markdown?: unknown;
}

interface WidgetPluginContext {
  request: HttpRequestSpec;
  response: HttpResponseData;
  env: Record<string, string>;
  setHeader: (key: string, value: string) => void;
  removeHeader: (key: string) => void;
  setQueryParam: (key: string, value: string) => void;
  log: (...args: unknown[]) => void;
  renderWidget: (widget: WidgetInput) => void;
}

interface SandboxConsole {
  log: (...args: unknown[]) => void; info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void; error: (...args: unknown[]) => void;
}

type IsolatedWidgetRunner = (
  ctx: WidgetPluginContext, sc: SandboxConsole,
  w: undefined, d: undefined, g: undefined, s: undefined, f: undefined, x: undefined,
  ws: undefined, ls: undefined, ss: undefined, idb: undefined, nav: undefined,
  loc: undefined, ev: undefined, fn: undefined
) => void;

export const PLUGIN_REGISTRY_CATALOG: readonly PluginRegistryItem[] = [
  {
    slug: "correlation-id", name: "Correlation-ID Injector", version: "1.1.0",
    category: "auth", author: "ApiForge", phase: "before_request",
    description: "Injects a unique X-Request-Id trace header before sending if missing.",
    code: [
      'const exists = ctx.request.headers.some((h) => h.enabled && h.key.toLowerCase() === "x-request-id");',
      'if (!exists) ctx.setHeader("X-Request-Id", "req-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10));',
    ].join("\n"),
  },
  {
    slug: "hmac-timestamp", name: "HMAC Timestamp & Nonce", version: "1.1.0",
    category: "auth", author: "ApiForge", phase: "before_request",
    description: "Adds replay-protection X-Timestamp and X-Nonce signing headers.",
    code: [
      'ctx.setHeader("X-Timestamp", String(Date.now()));',
      'ctx.setHeader("X-Nonce", Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10));',
    ].join("\n"),
  },
  {
    slug: "bearer-jwt-inspector", name: "Bearer JWT Inspector", version: "1.1.0",
    category: "security", author: "ApiForge", phase: "after_response",
    description: "Decodes Bearer JWT claims & expiry and renders a live security widget.",
    code: [
      'if (typeof ctx.renderWidget !== "function") return;',
      "const allH = [...(ctx.request.headers || []), ...(ctx.response.sentHeaders || []), ...(ctx.response.headers || [])];",
      'const authH = allH.find((h) => h.enabled && h.key.toLowerCase() === "authorization" && /^bearer\\s+/i.test(h.value));',
      'const raw = authH ? authH.value.replace(/^bearer\\s+/i, "").trim() : (ctx.request.auth && ctx.request.auth.type === "bearer" ? ctx.request.auth.token : "");',
      'const parts = raw ? raw.split(".") : []; if (parts.length !== 3) return;',
      'const b64 = (s) => { const p = s.replace(/-/g, "+").replace(/_/g, "/"); const pad = p.length % 4 ? "=".repeat(4 - (p.length % 4)) : ""; const bin = atob(p + pad); const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0)); return JSON.parse(new TextDecoder().decode(bytes)); };',
      "const hdr = b64(parts[0]); const pay = b64(parts[1]); const rem = typeof pay.exp === 'number' ? pay.exp - Math.floor(Date.now() / 1000) : null;",
      'const st = String(hdr.alg || "").toLowerCase() === "none" ? { label: "Unsafe alg:none", tone: "rose" } : rem !== null && rem <= 0 ? { label: "Expired", tone: "rose" } : rem !== null && rem < 300 ? { label: "Expiring Soon", tone: "amber" } : { label: "Token Valid", tone: "emerald" };',
      'ctx.renderWidget({ title: "JWT Token Inspection", badges: [st, { label: "alg: " + String(hdr.alg || "?"), tone: "indigo" }], metrics: [{ label: "Subject", value: String(pay.sub || "-") }, { label: "Issuer", value: String(pay.iss || "-") }, { label: "TTL", value: rem === null ? "No exp" : rem <= 0 ? "Expired" : rem + "s" }], rows: Object.keys(pay).slice(0, 8).map((k) => ({ Claim: k, Value: typeof pay[k] === "object" ? JSON.stringify(pay[k]) : String(pay[k]) })) });',
    ].join("\n"),
  },
  {
    slug: "security-headers-audit", name: "Security Headers Auditor", version: "1.1.0",
    category: "security", author: "ApiForge", phase: "after_response",
    description: "Audits HSTS, CSP, X-Content-Type-Options, X-Frame-Options, and Referrer-Policy.",
    code: [
      'if (typeof ctx.renderWidget !== "function") return;',
      'const list = ["strict-transport-security", "content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy"];',
      "const map = new Map((ctx.response.headers || []).map((h) => [h.key.toLowerCase(), h.value])); let ok = 0;",
      'const rows = list.map((k) => { const v = map.get(k); if (v) ok++; return { Header: k, Status: v ? "Present" : "Missing", Value: v ? v.slice(0, 64) : "-" }; });',
      'const tone = ok >= 4 ? "emerald" : ok >= 2 ? "amber" : "rose";',
      'ctx.renderWidget({ title: "HTTP Security Headers Scorecard", badges: [{ label: ok + "/" + list.length + " Passed", tone }], metrics: [{ label: "Score", value: Math.round((ok / list.length) * 100) + "%" }, { label: "Present", value: String(ok) }, { label: "Missing", value: String(list.length - ok) }], rows });',
    ].join("\n"),
  },
  {
    slug: "pii-leak-scanner", name: "PII & Secret Leak Scanner", version: "1.1.0",
    category: "security", author: "ApiForge", phase: "after_response",
    description: "Scans response body for leaked emails, tokens, private keys, and phone patterns.",
    code: [
      'if (typeof ctx.renderWidget !== "function") return;',
      'const text = String(ctx.response.body || "").slice(0, 120000);',
      'const rules = [{ n: "Email", r: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/g }, { n: "JWT", r: /eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}/g }, { n: "Private Key", r: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g }, { n: "AWS Key", r: /AKIA[0-9A-Z]{16}/g }, { n: "Phone", r: /(?:\\+?\\d{1,3}[-\\s]?)?(?:1[3-9]\\d{9}|\\(\\d{3}\\)\\s?\\d{3}-\\d{4})/g }];',
      'const rows = []; let total = 0; for (const x of rules) { const m = text.match(x.r); if (m && m.length) { total += m.length; const s = m[0].length > 8 ? m[0].slice(0, 4) + "***" + m[0].slice(-2) : "***"; rows.push({ Category: x.n, Matches: String(m.length), Sample: s }); } }',
      'ctx.renderWidget({ title: "PII & Secret Leak Scan", badges: [{ label: total === 0 ? "No Leaks Detected" : total + " Potential Leak(s)", tone: total === 0 ? "emerald" : "rose" }], metrics: [{ label: "Findings", value: String(total) }, { label: "Categories", value: String(rows.length) }, { label: "Scanned", value: Math.ceil(text.length / 1024) + " KB" }], rows, markdown: total === 0 ? "No email, token, private key, or phone patterns detected." : "Mask sensitive fields before returning responses." });',
    ].join("\n"),
  },
  {
    slug: "sla-latency-auditor", name: "SLA Latency & Size Auditor", version: "1.1.0",
    category: "performance", author: "ApiForge", phase: "after_response",
    description: "Audits response latency against 300ms / 800ms SLA budgets and payload weight.",
    code: [
      'if (typeof ctx.renderWidget !== "function") return;',
      "const ms = Number(ctx.response.durationMs || 0); const bytes = Number(ctx.response.sizeBytes || 0);",
      'const tier = ms <= 300 ? { label: "Within 300ms SLA", tone: "emerald" } : ms <= 800 ? { label: "Warning (300-800ms)", tone: "amber" } : { label: "SLA Breach (>800ms)", tone: "rose" };',
      'ctx.renderWidget({ title: "Response SLA & Payload Budget", badges: [tier, { label: bytes > 1048576 ? "Heavy Payload" : "Optimal Size", tone: bytes > 1048576 ? "amber" : "slate" }], metrics: [{ label: "Latency", value: ms + " ms" }, { label: "Budget", value: "<= 300 ms" }, { label: "Payload", value: (bytes / 1024).toFixed(1) + " KB" }, { label: "Status", value: String(ctx.response.status) }], markdown: ms > 800 ? "Latency exceeded 800ms critical budget." : "Latency evaluated against 300ms/800ms budgets." });',
    ].join("\n"),
  },
  {
    slug: "cache-control-inspector", name: "Cache-Control Inspector", version: "1.1.0",
    category: "performance", author: "ApiForge", phase: "after_response",
    description: "Inspects Cache-Control, ETag, Age, Vary, and Content-Encoding headers.",
    code: [
      'if (typeof ctx.renderWidget !== "function") return;',
      'const get = (k) => (ctx.response.headers || []).find((h) => h.key.toLowerCase() === k)?.value || "";',
      'const cc = get("cache-control"); const etag = get("etag"); const age = get("age"); const vary = get("vary"); const enc = get("content-encoding");',
      'const noStore = /no-store/i.test(cc); const hasMax = /max-age=\\d+/i.test(cc);',
      'ctx.renderWidget({ title: "HTTP Caching & Compression", badges: [{ label: noStore ? "No-Store" : hasMax ? "Cacheable" : "Uncached", tone: noStore ? "slate" : hasMax ? "emerald" : "amber" }, { label: enc ? "Compressed: " + enc : "Uncompressed", tone: enc ? "indigo" : "slate" }], metrics: [{ label: "ETag", value: etag ? "Present" : "None" }, { label: "Age", value: age ? age + "s" : "-" }, { label: "Encoding", value: enc || "identity" }], rows: [{ Header: "Cache-Control", Value: cc || "-" }, { Header: "ETag", Value: etag || "-" }, { Header: "Vary", Value: vary || "-" }, { Header: "Content-Encoding", Value: enc || "-" }] });',
    ].join("\n"),
  },
  {
    slug: "no-cache-dev", name: "No-Cache Dev Headers", version: "1.0.0",
    category: "performance", author: "ApiForge", phase: "before_request",
    description: "Forces Cache-Control: no-cache and Pragma: no-cache on outgoing requests.",
    code: 'ctx.setHeader("Cache-Control", "no-cache");\nctx.setHeader("Pragma", "no-cache");',
  },
  {
    slug: "json-schema-summary", name: "JSON Structure Summary", version: "1.1.0",
    category: "inspector", author: "ApiForge", phase: "after_response",
    description: "Summarizes top-level JSON keys, array lengths, value types, and nesting depth.",
    code: [
      'if (typeof ctx.renderWidget !== "function") return;',
      'let data; try { data = JSON.parse(ctx.response.body || ""); } catch { return; }',
      'const depth = (v, d) => { if (d > 24 || v === null || typeof v !== "object") return d; const vs = Array.isArray(v) ? v.slice(0, 20) : Object.values(v).slice(0, 20); return vs.reduce((m, x) => Math.max(m, depth(x, d + 1)), d); };',
      'const isArr = Array.isArray(data); const maxD = depth(data, 0); const obj = isArr ? (data[0] && typeof data[0] === "object" ? data[0] : null) : (data && typeof data === "object" ? data : null);',
      'const keys = obj ? Object.keys(obj) : []; const rows = keys.slice(0, 12).map((k) => { const v = obj[k]; return { Key: k, Type: v === null ? "null" : Array.isArray(v) ? "array[" + v.length + "]" : typeof v }; });',
      'ctx.renderWidget({ title: "JSON Payload Structure", badges: [{ label: isArr ? "Array (" + data.length + ")" : typeof data, tone: "indigo" }, { label: "Depth " + maxD, tone: maxD > 6 ? "amber" : "emerald" }], metrics: [{ label: "Root", value: isArr ? "array" : typeof data }, { label: "Top Keys", value: String(keys.length) }, { label: "Max Depth", value: String(maxD) }], rows });',
    ].join("\n"),
  },
  {
    slug: "cors-preflight-checker", name: "CORS Policy Checker", version: "1.1.0",
    category: "inspector", author: "ApiForge", phase: "after_response",
    description: "Checks Access-Control-Allow-Origin, Credentials, and Methods headers.",
    code: [
      'if (typeof ctx.renderWidget !== "function") return;',
      'const get = (k) => (ctx.response.headers || []).find((h) => h.key.toLowerCase() === k)?.value || "";',
      'const origin = get("access-control-allow-origin"); const creds = get("access-control-allow-credentials"); const methods = get("access-control-allow-methods"); const hdrs = get("access-control-allow-headers");',
      'const unsafe = origin === "*" && creds.toLowerCase() === "true";',
      'const badge = unsafe ? { label: "Invalid Wildcard + Creds", tone: "rose" } : origin ? { label: "CORS Enabled", tone: "emerald" } : { label: "No CORS Headers", tone: "slate" };',
      'ctx.renderWidget({ title: "CORS Header Policy", badges: [badge, ...(origin === "*" ? [{ label: "Wildcard *", tone: "amber" }] : [])], metrics: [{ label: "Allow-Origin", value: origin || "-" }, { label: "Credentials", value: creds || "false" }], rows: [{ Header: "Allow-Origin", Value: origin || "-" }, { Header: "Allow-Credentials", Value: creds || "-" }, { Header: "Allow-Methods", Value: methods || "-" }, { Header: "Allow-Headers", Value: hdrs || "-" }] });',
    ].join("\n"),
  },
  {
    slug: "idempotency-key", name: "Idempotency-Key Injector", version: "1.0.0",
    category: "data", author: "ApiForge", phase: "before_request",
    description: "Injects an Idempotency-Key header on POST, PUT, and PATCH requests.",
    code: [
      'const m = String(ctx.request.method || "").toUpperCase();',
      'if (m !== "POST" && m !== "PUT" && m !== "PATCH") return;',
      'const exists = ctx.request.headers.some((h) => h.enabled && h.key.toLowerCase() === "idempotency-key");',
      'if (!exists) ctx.setHeader("Idempotency-Key", "idem-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10));',
    ].join("\n"),
  },
  {
    slug: "locale-accept-header", name: "Locale & Timezone Headers", version: "1.0.0",
    category: "data", author: "ApiForge", phase: "before_request",
    description: "Injects Accept-Language and X-Timezone headers from environment or defaults.",
    code: [
      'if (!ctx.request.headers.some((h) => h.enabled && h.key.toLowerCase() === "accept-language")) ctx.setHeader("Accept-Language", ctx.env.LOCALE || "en-US,en;q=0.9");',
      'const tz = ctx.env.TIMEZONE || (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC") || "UTC";',
      'if (!ctx.request.headers.some((h) => h.enabled && h.key.toLowerCase() === "x-timezone")) ctx.setHeader("X-Timezone", tz);',
    ].join("\n"),
  },
];

export function toWorkspacePlugin(item: PluginRegistryItem): WorkspacePlugin {
  return {
    id: `plg-${item.slug}`, name: item.name, version: item.version,
    description: item.description, author: item.author, enabled: true,
    phase: item.phase, code: item.code, updatedAt: Date.now(),
  };
}

function buildEnvRecord(envVars: EnvVariable[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of envVars) {
    const key = item.key.trim();
    if (item.enabled && key) out[key] = item.value;
  }
  return out;
}

function sanitizeWidget(raw: WidgetInput, plugin: WorkspacePlugin, envVars: EnvVariable[]): PluginUiWidget | null {
  if (!raw || typeof raw !== "object") return null;
  const clean = (v: unknown): string => redactSecrets(String(v ?? ""), envVars);
  const title = clean(raw.title).trim() || plugin.name;
  const badges: PluginWidgetBadge[] = [];
  if (Array.isArray(raw.badges)) {
    for (const item of raw.badges.slice(0, 8)) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const label = clean(rec.label).trim();
      if (!label) continue;
      const tc = typeof rec.tone === "string" ? rec.tone : "slate";
      const tone = VALID_TONES.has(tc as NonNullable<PluginWidgetBadge["tone"]>)
        ? (tc as NonNullable<PluginWidgetBadge["tone"]>) : "slate";
      badges.push({ label, tone });
    }
  }
  const metrics: PluginWidgetMetric[] = [];
  if (Array.isArray(raw.metrics)) {
    for (const item of raw.metrics.slice(0, 8)) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const label = clean(rec.label).trim();
      if (label) metrics.push({ label, value: clean(rec.value) });
    }
  }
  const rows: Record<string, string>[] = [];
  if (Array.isArray(raw.rows)) {
    for (const item of raw.rows.slice(0, MAX_WIDGET_ROWS)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row: Record<string, string> = {};
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) row[clean(k)] = clean(v);
      if (Object.keys(row).length > 0) rows.push(row);
    }
  }
  const markdown = typeof raw.markdown === "string" && raw.markdown.trim() ? clean(raw.markdown).trim() : undefined;
  return {
    pluginId: plugin.id, pluginName: plugin.name, title,
    ...(badges.length > 0 ? { badges } : {}),
    ...(metrics.length > 0 ? { metrics } : {}),
    ...(rows.length > 0 ? { rows } : {}),
    ...(markdown ? { markdown } : {}),
  };
}

function runIsolatedWidgetPlugin(code: string, ctx: WidgetPluginContext, sc: SandboxConsole): void {
  const body = `return (function() {\n"use strict";\n${code}\n})();`;
  const runner = new Function(
    "ctx", "console", "window", "document", "globalThis", "self", "fetch",
    "XMLHttpRequest", "WebSocket", "localStorage", "sessionStorage", "indexedDB",
    "navigator", "location", "eval", "Function", body
  ) as unknown as IsolatedWidgetRunner;
  runner.call(
    undefined, ctx, sc, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined
  );
}

export function evaluatePluginWidgets(
  plugins: WorkspacePlugin[],
  request: HttpRequestSpec,
  response: HttpResponseData,
  envVars: EnvVariable[]
): PluginUiWidget[] {
  const widgets: PluginUiWidget[] = [];
  const noop = (): void => {};
  const sc: SandboxConsole = { log: noop, info: noop, warn: noop, error: noop };
  const env = buildEnvRecord(envVars);

  for (const plugin of plugins) {
    if (!plugin.enabled || (plugin.phase !== "after_response" && plugin.phase !== "both") || !plugin.code.trim()) continue;
    let emitted = 0;
    const ctx: WidgetPluginContext = {
      request: structuredClone(request),
      response: structuredClone(response),
      env: { ...env },
      setHeader: noop, removeHeader: noop, setQueryParam: noop, log: noop,
      renderWidget: (input: WidgetInput): void => {
        if (emitted >= MAX_WIDGETS_PER_PLUGIN) return;
        const sanitized = sanitizeWidget(input, plugin, envVars);
        if (sanitized) { widgets.push(sanitized); emitted += 1; }
      },
    };
    try { runIsolatedWidgetPlugin(plugin.code, ctx, sc); } catch { /* isolate plugin errors */ }
  }
  return widgets;
}
