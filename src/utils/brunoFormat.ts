import type {
  AssertionRule, AuthConfig, BodyConfig, CollectionFile, HttpRequestSpec, KeyValueItem,
} from "../types/api";
import { splitRequestPath } from "./folderTree";
import { syncPathParams } from "./pathParams";

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const CODE_BLOCKS = new Set(["body:json", "body:graphql", "body:graphql:vars", "script:pre-request", "script:post-response", "tests"]);
const RAW_BLOCKS = new Set(["body:text", "body:xml", "docs"]);
const SENSITIVE_HDR_RE = /^(authorization|proxy-authorization|x-api-key|api-key|x-auth-token|cookie)$/i;
const FILE_SEP_RE = /^===\s*FILE:\s*(.+?)\s*===\s*$/gm;

let bruSeq = 0;
const makeId = (pfx: string): string => `${pfx}-${Date.now().toString(36)}-${++bruSeq}`;
const isPlaceholder = (v: string): boolean => /^\{\{[^}]+\}\}$/.test(v.trim());

function dedentLines(lines: string[]): string {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) return "";
  const minIndent = Math.min(...nonEmpty.map((l) => l.match(/^([ \t]*)/)?.[1]?.length ?? 0));
  return lines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : l.trimStart())).join("\n").trimEnd();
}

function updateBraceDepth(line: string, depth: number): number {
  let d = depth, quote: string | null = null, esc = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (esc) { esc = false; continue; }
    if (quote) { if (ch === "\\") esc = true; else if (ch === quote) quote = null; continue; }
    if (ch === "/" && line[i + 1] === "/") break;
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === "{") d += 1; else if (ch === "}") d -= 1;
  }
  return d;
}

function parseBrunoBlocks(raw: string): Map<string, string> {
  const blocks = new Map<string, string>();
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; ) {
    const m = (lines[i] ?? "").match(/^([a-zA-Z][a-zA-Z0-9_:-]*)\s*\{\s*$/);
    if (!m?.[1]) { i += 1; continue; }
    const name = m[1].toLowerCase();
    i += 1;
    const body: string[] = [];
    if (CODE_BLOCKS.has(name)) {
      let depth = 1;
      while (i < lines.length) {
        const line = lines[i] ?? "";
        if (/^\}\s*$/.test(line) && depth <= 1) { i += 1; break; }
        depth = updateBraceDepth(line, depth);
        if (depth <= 0) { i += 1; break; }
        body.push(line); i += 1;
      }
    } else {
      const endRe = RAW_BLOCKS.has(name) ? /^\}\s*$/ : /^\s*\}\s*$/;
      while (i < lines.length) {
        const line = lines[i] ?? "";
        if (endRe.test(line)) { i += 1; break; }
        body.push(line); i += 1;
      }
    }
    blocks.set(name, dedentLines(body));
  }
  return blocks;
}

function parseKvBlock(content: string | undefined): KeyValueItem[] {
  if (!content) return [];
  const items: KeyValueItem[] = [];
  for (const rawLine of content.split("\n")) {
    let line = rawLine.trim();
    if (!line || line.startsWith("//")) continue;
    let enabled = true;
    if (line.startsWith("~")) { enabled = false; line = line.slice(1).trim(); }
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    if (key) items.push({ key, value: line.slice(sep + 1).trim(), enabled });
  }
  return items;
}

function kvToMap(items: KeyValueItem[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const it of items) if (it.enabled && it.key) out[it.key.toLowerCase()] = it.value;
  return out;
}

function parseAssertBlock(content: string | undefined): AssertionRule[] {
  return parseKvBlock(content).map((item) => {
    const lhs = item.key.trim(), rhs = item.value.trim(), sp = rhs.indexOf(" ");
    const op = (sp >= 0 ? rhs.slice(0, sp) : rhs).toLowerCase();
    let expected = sp >= 0 ? rhs.slice(sp + 1).trim() : "";
    let kind: AssertionRule["kind"] = "json_field_equals", target = lhs;
    if (lhs === "res.status" && op === "eq") { kind = "status_equals"; target = "status"; }
    else if (lhs === "res.status" && op === "in") {
      kind = "status_in"; target = "status";
      expected = expected.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean).join(",");
    } else if (lhs === "res.responseTime" && op === "lt") { kind = "duration_lt"; target = "duration"; }
    else if (lhs.startsWith("res.headers.")) {
      target = lhs.slice(12); kind = op === "isdefined" ? "header_exists" : "header_equals";
      if (kind === "header_exists") expected = "";
    } else if (lhs === "res.body" && op === "contains") { kind = "body_contains"; target = "body"; }
    else if (lhs === "res.body" && op === "matches") { kind = "body_matches_regex"; target = "body"; }
    else if (lhs.startsWith("res.body.")) {
      const sub = lhs.slice(9);
      if (sub.endsWith(".length") && op === "eq") { kind = "json_array_length"; target = `$.${sub.slice(0, -7)}`; }
      else if (op === "isdefined") { kind = "json_field_exists"; target = `$.${sub}`; expected = ""; }
      else if (op === "neq") { kind = "json_field_not_equals"; target = `$.${sub}`; }
      else { kind = "json_field_equals"; target = `$.${sub}`; }
    }
    return { id: makeId("asrt"), kind, target, expected, enabled: item.enabled };
  });
}

function splitUrlAndQuery(rawUrl: string, existing: KeyValueItem[]): { cleanUrl: string; params: KeyValueItem[] } {
  const params = existing.map((p) => ({ ...p }));
  const seen = new Set(params.map((p) => `${p.key}=${p.value}`));
  const qIdx = rawUrl.indexOf("?");
  if (qIdx < 0) return { cleanUrl: rawUrl, params };
  const hIdx = rawUrl.indexOf("#", qIdx);
  const queryStr = hIdx >= 0 ? rawUrl.slice(qIdx + 1, hIdx) : rawUrl.slice(qIdx + 1);
  const cleanUrl = hIdx >= 0 ? `${rawUrl.slice(0, qIdx)}${rawUrl.slice(hIdx)}` : rawUrl.slice(0, qIdx);
  for (const part of queryStr.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = decodeURIComponent(eq >= 0 ? part.slice(0, eq) : part);
    const value = decodeURIComponent(eq >= 0 ? part.slice(eq + 1) : "");
    if (key && !seen.has(`${key}=${value}`)) { seen.add(`${key}=${value}`); params.push({ key, value, enabled: true }); }
  }
  return { cleanUrl, params };
}

export function isBrunoText(raw: string): boolean {
  const t = raw.trim();
  if (!t || t.startsWith("{") || t.startsWith("[")) return false;
  if (/^===\s*FILE:\s*.+\.bru\s*===/m.test(t)) return true;
  const hasMeta = /^meta\s*\{\s*$/m.test(t);
  const hasMethod = /^(?:get|post|put|patch|delete|head|options)\s*\{\s*$/m.test(t);
  return (hasMeta && (hasMethod || /\btype\s*:\s*http\b/i.test(t))) || (hasMethod && /\burl\s*:\s*\S+/m.test(t));
}

function parseAuth(blocks: Map<string, string>, hint: string): AuthConfig {
  if (hint === "inherit") return { type: "inherit" };
  if (hint === "bearer" || (hint !== "none" && blocks.has("auth:bearer"))) {
    return { type: "bearer", token: kvToMap(parseKvBlock(blocks.get("auth:bearer"))).token ?? "" };
  }
  if (hint === "basic" || (hint !== "none" && blocks.has("auth:basic"))) {
    const kv = kvToMap(parseKvBlock(blocks.get("auth:basic")));
    return { type: "basic", username: kv.username ?? "", password: kv.password ?? "" };
  }
  if (hint === "apikey" || (hint !== "none" && blocks.has("auth:apikey"))) {
    const kv = kvToMap(parseKvBlock(blocks.get("auth:apikey")));
    return { type: "api_key", key: kv.key ?? "", value: kv.value ?? "", in_location: kv.placement === "query" ? "query" : "header" };
  }
  return { type: "none" };
}

function parseBody(blocks: Map<string, string>, hint: string): BodyConfig {
  if (hint === "none") return { mode: "none" };
  if (hint === "json" || blocks.has("body:json")) return { mode: "json", content: blocks.get("body:json") ?? "" };
  if (hint === "formurlencoded" || blocks.has("body:form-urlencoded")) return { mode: "form", fields: parseKvBlock(blocks.get("body:form-urlencoded")) };
  if (hint === "xml" || blocks.has("body:xml")) return { mode: "raw", content: blocks.get("body:xml") ?? "", content_type: "application/xml" };
  if (hint === "text" || blocks.has("body:text")) return { mode: "raw", content: blocks.get("body:text") ?? "", content_type: "text/plain" };
  if (hint === "graphql" || blocks.has("body:graphql")) return { mode: "graphql", query: blocks.get("body:graphql") ?? "", variables: blocks.get("body:graphql:vars") ?? "{}" };
  return { mode: "none" };
}

export function parseBrunoToRequest(raw: string, fallbackName = "Imported Request"): HttpRequestSpec {
  const blocks = parseBrunoBlocks(raw);
  const meta = kvToMap(parseKvBlock(blocks.get("meta")));
  let method = "GET", methodKv: Record<string, string> = {};
  for (const m of HTTP_METHODS) {
    if (blocks.has(m)) { method = m.toUpperCase(); methodKv = kvToMap(parseKvBlock(blocks.get(m))); break; }
  }
  const { cleanUrl, params } = splitUrlAndQuery(methodKv.url ?? "", parseKvBlock(blocks.get("params:query")));
  const pre = blocks.get("script:pre-request") || undefined;
  const postParts = [blocks.get("script:post-response"), blocks.get("tests")].filter((s): s is string => Boolean(s?.trim()));
  const post = postParts.length > 0 ? postParts.join("\n\n") : undefined;
  return {
    id: makeId("req"), name: meta.name?.trim() || fallbackName, method, url: cleanUrl,
    pathParams: syncPathParams(cleanUrl, parseKvBlock(blocks.get("params:path"))), params,
    headers: parseKvBlock(blocks.get("headers")),
    auth: parseAuth(blocks, (methodKv.auth ?? "").toLowerCase()),
    body: parseBody(blocks, (methodKv.body ?? "").toLowerCase()),
    assertions: parseAssertBlock(blocks.get("assert")), extractors: [],
    timeoutMs: 15000, followRedirects: true, verifyTls: true, useCookieJar: true,
    description: blocks.get("docs") ?? "",
    ...(pre ? { preRequestScript: pre } : {}),
    ...(post ? { postResponseScript: post } : {}),
  };
}

export function parseBrunoToCollection(raw: string, name?: string): CollectionFile {
  const normalized = raw.replace(/\r\n/g, "\n");
  const matches = Array.from(normalized.matchAll(FILE_SEP_RE));
  let detectedName = name?.trim() || "", colAuth: AuthConfig | undefined, colHeaders: KeyValueItem[] | undefined;
  const items: Array<{ seq: number; idx: number; req: HttpRequestSpec }> = [];
  if (matches.length > 0) {
    matches.forEach((m, idx) => {
      const filePath = (m[1] ?? "").trim().replace(/\\/g, "/");
      const chunk = normalized.slice((m.index ?? 0) + m[0].length, matches[idx + 1]?.index ?? normalized.length).trim();
      if (!chunk) return;
      const lower = filePath.toLowerCase();
      if (lower.endsWith("bruno.json")) {
        try { const p = JSON.parse(chunk) as { name?: unknown }; if (!detectedName && typeof p.name === "string") detectedName = p.name.trim(); } catch { /* ignore */ }
        return;
      }
      if (lower.endsWith("collection.bru")) {
        const cb = parseBrunoBlocks(chunk), h = parseKvBlock(cb.get("headers")), a = parseAuth(cb, "");
        if (h.length) colHeaders = h;
        if (a.type !== "none") colAuth = a;
        return;
      }
      if (!lower.endsWith(".bru")) return;
      const segs = filePath.split("/").filter(Boolean);
      const req = parseBrunoToRequest(chunk, (segs.pop() ?? "Request").replace(/\.bru$/i, ""));
      if (segs.length && !req.name.includes(" / ")) req.name = `${segs.join(" / ")} / ${req.name}`;
      const seq = Number.parseInt(kvToMap(parseKvBlock(parseBrunoBlocks(chunk).get("meta"))).seq ?? "", 10);
      items.push({ seq: Number.isFinite(seq) ? seq : idx + 1, idx, req });
    });
    items.sort((a, b) => a.seq - b.seq || a.idx - b.idx);
  } else items.push({ seq: 1, idx: 0, req: parseBrunoToRequest(normalized) });

  const finalName = detectedName || items[0]?.req.name.split(" / ")[0] || "Bruno Collection";
  const slug = finalName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "bruno-collection";
  return {
    id: makeId("col"), name: finalName, fileName: `${slug}.json`, description: "",
    ...(colAuth ? { auth: colAuth } : {}), ...(colHeaders ? { headers: colHeaders } : {}),
    requests: items.map((x) => x.req),
  };
}

const fmtBlock = (n: string, lines: string[]): string => `${n} {\n${lines.map((l) => (l.length ? `  ${l}` : "")).join("\n")}\n}`;
const fmtKv = (items: KeyValueItem[]): string[] => items.filter((i) => i.key.trim()).map((i) => `${i.enabled ? "" : "~"}${i.key.trim()}: ${i.value}`);

function formatAssertRule(r: AssertionRule): string {
  const p = r.enabled ? "" : "~", t = r.target.replace(/^\$\.?/, "");
  if (r.kind === "status_equals") return `${p}res.status: eq ${r.expected}`;
  if (r.kind === "status_in") return `${p}res.status: in [${r.expected}]`;
  if (r.kind === "duration_lt") return `${p}res.responseTime: lt ${r.expected}`;
  if (r.kind === "header_exists") return `${p}res.headers.${r.target}: isDefined`;
  if (r.kind === "header_equals") return `${p}res.headers.${r.target}: eq ${r.expected}`;
  if (r.kind === "body_contains") return `${p}res.body: contains ${r.expected}`;
  if (r.kind === "body_matches_regex") return `${p}res.body: matches ${r.expected}`;
  if (r.kind === "json_field_exists") return `${p}res.body.${t}: isDefined`;
  if (r.kind === "json_field_not_equals") return `${p}res.body.${t}: neq ${r.expected}`;
  if (r.kind === "json_array_length") return `${p}res.body.${t}.length: eq ${r.expected}`;
  return `${p}res.body.${t}: eq ${r.expected}`;
}

export function exportRequestToBruno(req: HttpRequestSpec, seq = 1): string {
  const m = (req.method || "GET").trim().toLowerCase();
  const bodyKind = req.body.mode === "json" ? "json" : req.body.mode === "form" ? "formUrlEncoded"
    : req.body.mode === "graphql" ? "graphql"
      : req.body.mode === "raw" ? (req.body.content_type.toLowerCase().includes("xml") ? "xml" : "text") : "none";
  const authKind = req.auth.type === "bearer" ? "bearer" : req.auth.type === "basic" ? "basic"
    : req.auth.type === "api_key" ? "apikey" : req.auth.type === "inherit" ? "inherit" : "none";
  const sec: string[] = [
    fmtBlock("meta", [`name: ${req.name || "Request"}`, "type: http", `seq: ${seq}`]),
    fmtBlock(HTTP_METHODS.has(m) ? m : "get", [`url: ${req.url}`, `body: ${bodyKind}`, `auth: ${authKind}`]),
  ];
  const q = fmtKv(req.params ?? []); if (q.length) sec.push(fmtBlock("params:query", q));
  const p = fmtKv(req.pathParams ?? []); if (p.length) sec.push(fmtBlock("params:path", p));
  const h = fmtKv(req.headers ?? []); if (h.length) sec.push(fmtBlock("headers", h));
  if (req.auth.type === "bearer") sec.push(fmtBlock("auth:bearer", [`token: ${req.auth.token}`]));
  else if (req.auth.type === "basic") sec.push(fmtBlock("auth:basic", [`username: ${req.auth.username}`, `password: ${req.auth.password}`]));
  else if (req.auth.type === "api_key") sec.push(fmtBlock("auth:apikey", [`key: ${req.auth.key}`, `value: ${req.auth.value}`, `placement: ${req.auth.in_location}`]));
  if (req.body.mode === "json") sec.push(fmtBlock("body:json", req.body.content.split("\n")));
  else if (req.body.mode === "raw") sec.push(fmtBlock(req.body.content_type.toLowerCase().includes("xml") ? "body:xml" : "body:text", req.body.content.split("\n")));
  else if (req.body.mode === "form") { const f = fmtKv(req.body.fields); if (f.length) sec.push(fmtBlock("body:form-urlencoded", f)); }
  else if (req.body.mode === "graphql") {
    sec.push(fmtBlock("body:graphql", req.body.query.split("\n")));
    if (req.body.variables.trim()) sec.push(fmtBlock("body:graphql:vars", req.body.variables.split("\n")));
  }
  if (req.assertions.length) sec.push(fmtBlock("assert", req.assertions.map(formatAssertRule)));
  if (req.preRequestScript?.trim()) sec.push(fmtBlock("script:pre-request", req.preRequestScript.split("\n")));
  if (req.postResponseScript?.trim()) sec.push(fmtBlock("script:post-response", req.postResponseScript.split("\n")));
  if (req.description?.trim()) sec.push(fmtBlock("docs", req.description.split("\n")));
  return `${sec.join("\n\n")}\n`;
}

function maskRequestSecrets(req: HttpRequestSpec): HttpRequestSpec {
  const mask = (v: string): string => (!v.trim() || isPlaceholder(v) ? v : "[REDACTED]");
  const auth = req.auth.type === "bearer" ? { ...req.auth, token: mask(req.auth.token) }
    : req.auth.type === "basic" ? { ...req.auth, password: mask(req.auth.password) }
      : req.auth.type === "api_key" ? { ...req.auth, value: mask(req.auth.value) } : req.auth;
  const headers = req.headers.map((h) => (SENSITIVE_HDR_RE.test(h.key.trim()) ? { ...h, value: mask(h.value) } : h));
  return { ...req, auth, headers };
}

export function exportCollectionToBrunoBundle(col: CollectionFile, maskSecrets = true): string {
  const clean = (s: string): string => s.replace(/[<>:"|?*\\]/g, "_").trim() || "request";
  return col.requests.map((req, idx) => {
    const { folders, leaf } = splitRequestPath(req.name);
    const relPath = [...folders.map(clean), `${clean(leaf)}.bru`].join("/");
    return `=== FILE: ${relPath} ===\n${exportRequestToBruno(maskSecrets ? maskRequestSecrets(req) : req, idx + 1)}`;
  }).join("\n");
}
