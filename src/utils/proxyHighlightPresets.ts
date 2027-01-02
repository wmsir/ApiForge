import type { HttpResponseData, ProxyTrafficEntry } from "../types/api";
import type { ProxyFilterPreset, ProxyHighlightRule, ResponseSizeBreakdown } from "../types/v100";

const HIGHLIGHT_RULES_KEY = "apiforge.proxy.highlightRules.v1";
const PROXY_NOTES_KEY = "apiforge.proxy.notes.v1";
const FILTER_PRESETS_KEY = "apiforge.proxy.filterPresets.v1";
const memoryStore = new Map<string, string>();

export const DEFAULT_PROXY_PRESETS: ProxyFilterPreset[] = [
  { id: "preset-errors", name: "Errors 4xx/5xx", builtIn: true, methodFilter: "ALL", statusFilter: "4xx5xx", typeFilter: "ALL", onlyErrors: true },
  { id: "preset-slow", name: "Slow >500ms", builtIn: true, methodFilter: "ALL", statusFilter: "ALL", typeFilter: "ALL", onlySlow: true },
  { id: "preset-json", name: "JSON APIs", builtIn: true, methodFilter: "ALL", statusFilter: "ALL", typeFilter: "json" },
  { id: "preset-large", name: "Large >100KB", builtIn: true, methodFilter: "ALL", statusFilter: "ALL", typeFilter: "ALL", onlyLarge: true },
];
const BUILTIN_IDS = new Set(DEFAULT_PROXY_PRESETS.map((p) => p.id));

function readStore(key: string): string | null {
  try { if (typeof localStorage !== "undefined") return localStorage.getItem(key); } catch { /* ignore */ }
  return memoryStore.get(key) ?? null;
}

function writeStore(key: string, value: string): void {
  try { if (typeof localStorage !== "undefined") { localStorage.setItem(key, value); return; } } catch { /* ignore */ }
  memoryStore.set(key, value);
}

export function loadHighlightRules(): ProxyHighlightRule[] {
  const raw = readStore(HIGHLIGHT_RULES_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ProxyHighlightRule[]) : [];
  } catch { return []; }
}

export function saveHighlightRules(rules: ProxyHighlightRule[]): ProxyHighlightRule[] {
  const clean = rules.map((r) => ({ ...r }));
  writeStore(HIGHLIGHT_RULES_KEY, JSON.stringify(clean));
  return clean;
}

export function matchProxyHighlight(entry: ProxyTrafficEntry, rules: ProxyHighlightRule[]): ProxyHighlightRule | null {
  const url = entry.url.toLowerCase();
  const method = entry.method.trim().toUpperCase();
  for (const r of rules) {
    if (!r.enabled) continue;
    const urlPart = r.urlContains?.trim().toLowerCase() ?? "";
    const mPart = r.method?.trim().toUpperCase() ?? "";
    const hasMethod = Boolean(mPart && mPart !== "ALL" && mPart !== "*");
    const hasMin = typeof r.statusMin === "number" && Number.isFinite(r.statusMin);
    const hasMax = typeof r.statusMax === "number" && Number.isFinite(r.statusMax);
    const hasDur = typeof r.minDurationMs === "number" && Number.isFinite(r.minDurationMs);
    if (!urlPart && !hasMethod && !hasMin && !hasMax && !hasDur) continue;
    if (urlPart && !url.includes(urlPart)) continue;
    if (hasMethod && method !== mPart) continue;
    if (hasMin && entry.status < (r.statusMin as number)) continue;
    if (hasMax && entry.status > (r.statusMax as number)) continue;
    if (hasDur && entry.durationMs < (r.minDurationMs as number)) continue;
    return r;
  }
  return null;
}

export function loadProxyNotes(): Record<string, string> {
  const raw = readStore(PROXY_NOTES_KEY);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) out[k] = v;
    }
    return out;
  } catch { return {}; }
}

export function saveProxyNote(entryId: string, note: string): Record<string, string> {
  const notes = loadProxyNotes();
  const id = entryId.trim(), text = note.trim();
  if (id) { if (text) notes[id] = text; else delete notes[id]; }
  writeStore(PROXY_NOTES_KEY, JSON.stringify(notes));
  return notes;
}

function loadCustomPresets(): ProxyFilterPreset[] {
  const raw = readStore(FILTER_PRESETS_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? (parsed as ProxyFilterPreset[]).filter((p) => p && typeof p.id === "string" && !BUILTIN_IDS.has(p.id)).map((p) => ({ ...p, builtIn: false }))
      : [];
  } catch { return []; }
}

export function loadFilterPresets(): ProxyFilterPreset[] {
  return [...DEFAULT_PROXY_PRESETS.map((p) => ({ ...p })), ...loadCustomPresets()];
}

export function saveFilterPreset(preset: ProxyFilterPreset): ProxyFilterPreset[] {
  const custom = loadCustomPresets();
  const id = preset.id.trim() || `preset-${Date.now().toString(36)}`;
  if (!BUILTIN_IDS.has(id)) {
    const nextItem: ProxyFilterPreset = { ...preset, id, builtIn: false };
    const idx = custom.findIndex((p) => p.id === id);
    if (idx >= 0) custom[idx] = nextItem; else custom.push(nextItem);
    writeStore(FILTER_PRESETS_KEY, JSON.stringify(custom));
  }
  return [...DEFAULT_PROXY_PRESETS.map((p) => ({ ...p })), ...custom];
}

export function deleteFilterPreset(id: string): ProxyFilterPreset[] {
  if (BUILTIN_IDS.has(id)) return loadFilterPresets();
  const next = loadCustomPresets().filter((p) => p.id !== id);
  writeStore(FILTER_PRESETS_KEY, JSON.stringify(next));
  return [...DEFAULT_PROXY_PRESETS.map((p) => ({ ...p })), ...next];
}

const escHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function lookupPath(base: unknown, path: string): { found: boolean; val: unknown } {
  const parts = (path.startsWith("this.") ? path.slice(5) : path).replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let cur: unknown = base;
  for (const seg of parts) {
    if (seg === "__proto__" || seg === "constructor" || seg === "prototype" || cur == null || typeof cur !== "object") {
      return { found: false, val: undefined };
    }
    if (Array.isArray(cur)) {
      const i = Number(seg);
      if (!Number.isInteger(i) || i < 0 || i >= cur.length) return { found: false, val: undefined };
      cur = cur[i];
    } else if (Object.prototype.hasOwnProperty.call(cur, seg)) {
      cur = (cur as Record<string, unknown>)[seg];
    } else return { found: false, val: undefined };
  }
  return { found: true, val: cur };
}

function resolveExpr(scope: unknown, root: Record<string, unknown>, expr: string, idx?: number): unknown {
  const key = expr.trim();
  if (!key) return undefined;
  if (key === "@index") return idx ?? 0;
  if (key === "this" || key === ".") return scope;
  const local = lookupPath(scope, key);
  if (local.found) return local.val;
  return scope !== root && !key.startsWith("this.") ? lookupPath(root, key).val : undefined;
}

function expandEachBlocks(tpl: string, scope: unknown, root: Record<string, unknown>, idx?: number): string {
  const openRe = /\{\{#each\s+([^}]+)\}\}/g;
  let out = "", cursor = 0;
  while (cursor < tpl.length) {
    openRe.lastIndex = cursor;
    const open = openRe.exec(tpl);
    if (!open) { out += tpl.slice(cursor); break; }
    out += tpl.slice(cursor, open.index);
    const bodyStart = open.index + open[0].length;
    const tagRe = /\{\{#each\s+[^}]+\}\}|\{\{\/each\}\}/g;
    tagRe.lastIndex = bodyStart;
    let depth = 1, closeIdx = -1, closeEnd = bodyStart;
    let tag: RegExpExecArray | null;
    while ((tag = tagRe.exec(tpl)) !== null) {
      depth += tag[0].startsWith("{{#each") ? 1 : -1;
      if (depth === 0) { closeIdx = tag.index; closeEnd = tag.index + tag[0].length; break; }
    }
    if (closeIdx < 0) { out += tpl.slice(open.index); break; }
    const inner = tpl.slice(bodyStart, closeIdx);
    const list = resolveExpr(scope, root, open[1] ?? "", idx);
    if (Array.isArray(list)) {
      out += list.map((item, i) => renderFragment(inner, item, root, i)).join("");
    }
    cursor = closeEnd;
  }
  return out;
}

function renderFragment(tpl: string, scope: unknown, root: Record<string, unknown>, idx?: number): string {
  return expandEachBlocks(tpl, scope, root, idx).replace(/\{\{([^#/{}][^}]*)\}\}/g, (_, expr: string) => {
    const val = resolveExpr(scope, root, expr, idx);
    if (val === null || val === undefined) return "";
    return escHtml(typeof val === "object" ? JSON.stringify(val) : String(val));
  });
}

export function renderVisualizerHtml(template: string, data: Record<string, unknown>): string {
  const safeTpl = template.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const body = renderFragment(safeTpl, data, data);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width,initial-scale=1" />
<style>:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;padding:16px;background:#020617;color:#e2e8f0;font:13px/1.55 system-ui,-apple-system,sans-serif}h1,h2,h3{margin:0 0 10px;color:#f8fafc;font-weight:600}table{width:100%;border-collapse:collapse;background:#0f172a;border:1px solid #1e293b;border-radius:8px;overflow:hidden}th,td{padding:8px 10px;text-align:left;border-bottom:1px solid #1e293b;vertical-align:top}th{background:#1e293b;color:#cbd5e1;font-size:11px;text-transform:uppercase;letter-spacing:.04em}tr:last-child td{border-bottom:none}code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:#0f172a;border-radius:4px;padding:1px 4px}.card{background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:12px;margin-bottom:10px}</style>
</head><body>${body}</body></html>`;
}

const utf8Bytes = (s: string): number => new TextEncoder().encode(s).length;

export function computeResponseSizeBreakdown(response: HttpResponseData): ResponseSizeBreakdown {
  let headerText = `HTTP/1.1 ${response.status} ${response.statusText || ""}\r\n`;
  let contentEncoding = "identity";
  let declaredLen: number | null = null;
  for (const h of response.headers ?? []) {
    if (!h.enabled) continue;
    headerText += `${h.key}: ${h.value}\r\n`;
    const k = h.key.trim().toLowerCase();
    if (k === "content-encoding" && h.value.trim()) contentEncoding = h.value.trim().toLowerCase();
    else if (k === "content-length") {
      const n = Number.parseInt(h.value.trim(), 10);
      if (Number.isFinite(n) && n > 0) declaredLen = n;
    }
  }
  const headersBytes = utf8Bytes(`${headerText}\r\n`);
  const bodyBytes = Number.isFinite(response.sizeBytes) && response.sizeBytes > 0
    ? Math.round(response.sizeBytes)
    : utf8Bytes(response.body || "");
  const totalBytes = headersBytes + bodyBytes;
  if (!contentEncoding || contentEncoding === "identity" || contentEncoding === "none") {
    return { headersBytes, bodyBytes, totalBytes, contentEncoding: "identity", estimatedWireBytes: totalBytes, savedPercent: 0 };
  }
  let bodyWire = bodyBytes;
  if (declaredLen !== null && declaredLen < bodyBytes) bodyWire = declaredLen;
  else if (bodyBytes > 0) {
    const ratio = contentEncoding.includes("br") || contentEncoding.includes("zstd") ? 0.28
      : contentEncoding.includes("gzip") ? 0.34 : contentEncoding.includes("deflate") ? 0.38 : 0.45;
    bodyWire = Math.max(1, Math.round(bodyBytes * ratio));
  }
  const estimatedWireBytes = headersBytes + bodyWire;
  const savedPercent = totalBytes > 0
    ? Math.max(0, Math.min(99, Math.round(((totalBytes - estimatedWireBytes) / totalBytes) * 100)))
    : 0;
  return { headersBytes, bodyBytes, totalBytes, contentEncoding, estimatedWireBytes, savedPercent };
}
