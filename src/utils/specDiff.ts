import type { CollectionFile, HttpRequestSpec } from "../types/api";
import type { SpecDiffItem, SpecDiffReport, SpecDiffSeverity } from "../types/v028";

interface NormalizedEndpoint {
  key: string; method: string; path: string; name: string; description: string;
  queryParams: Set<string>; requiredQueryParams: Set<string>; headers: Set<string>;
  authRequired: boolean; bodyMode: string; bodyKeys: Set<string>;
}

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const SEVERITY_ORDER: Record<SpecDiffSeverity, number> = { breaking: 0, removed: 1, added: 2, modified: 3, unchanged: 4 };

function stripYamlComment(line: string): string {
  let q: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === "\\" && q === '"') { i++; continue; } if (ch === q) q = null; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1] ?? ""))) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}

function parseYamlScalar(raw: string): unknown {
  const s = raw.trim();
  if (!s || s === "~" || s === "null") return null;
  if (s === "true" || s === "false") return s === "true";
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  if ((s.startsWith("{") && s.endsWith("}")) || (s.startsWith("[") && s.endsWith("]"))) {
    try { return JSON.parse(s); } catch { return s; }
  }
  return s;
}

function splitKeyVal(text: string): [string, string] | null {
  const m = /^([^:#\n]+?):(?:\s+(.*)|\s*)$/.exec(text);
  return m ? [m[1]!.trim().replace(/^['"]|['"]$/g, ""), (m[2] ?? "").trim()] : null;
}

function parseSimpleYaml(text: string): unknown {
  const lines: { indent: number; content: string }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const clean = stripYamlComment(raw);
    const t = clean.trim();
    if (!t || t === "---" || t === "...") continue;
    const indent = clean.search(/\S/);
    lines.push({ indent, content: clean.slice(indent) });
  }
  let idx = 0;
  function parseBlock(minIndent: number): unknown {
    if (idx >= lines.length) return null;
    if (lines[idx]!.content.startsWith("- ") || lines[idx]!.content === "-") {
      const arr: unknown[] = [];
      while (idx < lines.length && lines[idx]!.indent === minIndent && (lines[idx]!.content.startsWith("- ") || lines[idx]!.content === "-")) {
        const rest = lines[idx++]!.content.slice(1).trim();
        const kv = rest && !rest.startsWith('"') && !rest.startsWith("'") ? splitKeyVal(rest) : null;
        if (!rest) {
          arr.push(idx < lines.length && lines[idx]!.indent > minIndent ? parseBlock(lines[idx]!.indent) : null);
        } else if (kv) {
          const obj: Record<string, unknown> = { [kv[0]]: kv[1] ? parseYamlScalar(kv[1]) : (idx < lines.length && lines[idx]!.indent > minIndent + 2 ? parseBlock(lines[idx]!.indent) : {}) };
          while (idx < lines.length && lines[idx]!.indent > minIndent) {
            const sub = lines[idx++]!;
            const skv = splitKeyVal(sub.content);
            if (skv) obj[skv[0]] = skv[1] ? parseYamlScalar(skv[1]) : (idx < lines.length && lines[idx]!.indent > sub.indent ? parseBlock(lines[idx]!.indent) : {});
          }
          arr.push(obj);
        } else arr.push(parseYamlScalar(rest));
      }
      return arr;
    }
    const obj: Record<string, unknown> = {};
    while (idx < lines.length && lines[idx]!.indent === minIndent && !lines[idx]!.content.startsWith("- ")) {
      const kv = splitKeyVal(lines[idx++]!.content);
      if (!kv) continue;
      if (kv[1] === "|" || kv[1] === ">") {
        const block: string[] = [];
        while (idx < lines.length && lines[idx]!.indent > minIndent) block.push(lines[idx++]!.content);
        obj[kv[0]] = block.join(kv[1] === "|" ? "\n" : " ");
      } else if (kv[1]) obj[kv[0]] = parseYamlScalar(kv[1]);
      else obj[kv[0]] = idx < lines.length && lines[idx]!.indent > minIndent ? parseBlock(lines[idx]!.indent) : {};
    }
    return obj;
  }
  return lines.length > 0 ? parseBlock(lines[0]!.indent) : null;
}

export function normalizeEndpointPath(rawUrl: string): string {
  let s = (rawUrl.trim().split("?")[0]?.split("#")[0] ?? "").replace(/^\{\{[^}]+\}\}/, "");
  const schemeIdx = s.indexOf("://");
  if (schemeIdx >= 0) {
    const slash = s.indexOf("/", schemeIdx + 3);
    s = slash >= 0 ? s.slice(slash) : "/";
  } else if (!s.startsWith("/")) {
    const slash = s.indexOf("/");
    s = slash >= 0 && (s.slice(0, slash).includes(".") || s.slice(0, slash).includes(":")) ? s.slice(slash) : `/${s}`;
  }
  const normalized = s.split("/").map((seg) => seg.replace(/^:([a-zA-Z_][a-zA-Z0-9_-]*)$/, "{$1}")).join("/");
  return normalized.replace(/\/+/g, "/").replace(/\/$/, "") || "/";
}

function canonicalKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, "{param}")}`;
}

function extractJsonKeys(raw: string): Set<string> {
  const keys = new Set<string>();
  try {
    const p: unknown = JSON.parse(raw);
    if (p && typeof p === "object" && !Array.isArray(p)) for (const k of Object.keys(p as Record<string, unknown>)) keys.add(k);
  } catch { /* non-json */ }
  return keys;
}

function fromHttpRequest(req: HttpRequestSpec): NormalizedEndpoint {
  const method = req.method.toUpperCase();
  const path = normalizeEndpointPath(req.url);
  return {
    key: canonicalKey(method, path), method, path, name: req.name, description: req.description ?? "",
    queryParams: new Set(req.params.filter((p) => p.enabled && p.key.trim()).map((p) => p.key.trim())),
    requiredQueryParams: new Set<string>(),
    headers: new Set(req.headers.filter((h) => h.enabled && h.key.trim()).map((h) => h.key.trim().toLowerCase())),
    authRequired: req.auth.type !== "none" && req.auth.type !== "inherit",
    bodyMode: req.body.mode,
    bodyKeys: req.body.mode === "json" ? extractJsonKeys(req.body.content) : new Set<string>(),
  };
}

function parseOpenApiDoc(doc: Record<string, unknown>): { format: string; endpoints: NormalizedEndpoint[] } {
  const format = typeof doc.openapi === "string" ? `OpenAPI ${doc.openapi}` : `Swagger ${String(doc.swagger ?? "2.0")}`;
  const paths = (doc.paths && typeof doc.paths === "object" ? doc.paths : {}) as Record<string, unknown>;
  const rootAuth = Array.isArray(doc.security) && doc.security.length > 0;
  const endpoints: NormalizedEndpoint[] = [];
  for (const [rawPath, pathObj] of Object.entries(paths)) {
    if (!pathObj || typeof pathObj !== "object") continue;
    const pRec = pathObj as Record<string, unknown>;
    const sharedParams = Array.isArray(pRec.parameters) ? pRec.parameters : [];
    for (const [m, opVal] of Object.entries(pRec)) {
      if (!HTTP_METHODS.has(m.toLowerCase()) || !opVal || typeof opVal !== "object") continue;
      const op = opVal as Record<string, unknown>;
      const method = m.toUpperCase();
      const path = normalizeEndpointPath(rawPath);
      const queryParams = new Set<string>();
      const requiredQueryParams = new Set<string>();
      const headers = new Set<string>();
      let bodyMode = "none";
      const bodyKeys = new Set<string>();
      for (const rawP of [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
        const p = rawP && typeof rawP === "object" ? (rawP as Record<string, unknown>) : null;
        const name = typeof p?.name === "string" ? p.name.trim() : "";
        if (!p || !name) continue;
        if (p.in === "query") { queryParams.add(name); if (p.required === true) requiredQueryParams.add(name); }
        else if (p.in === "header") headers.add(name.toLowerCase());
        else if (p.in === "body") {
          bodyMode = "json";
          const props = (p.schema as Record<string, unknown> | undefined)?.properties;
          if (props && typeof props === "object") for (const k of Object.keys(props as Record<string, unknown>)) bodyKeys.add(k);
        }
      }
      const content = (op.requestBody as Record<string, unknown> | undefined)?.content as Record<string, unknown> | undefined;
      if (content && typeof content === "object") {
        if ("application/json" in content) {
          bodyMode = "json";
          const props = ((content["application/json"] as Record<string, unknown> | undefined)?.schema as Record<string, unknown> | undefined)?.properties;
          if (props && typeof props === "object") for (const k of Object.keys(props as Record<string, unknown>)) bodyKeys.add(k);
        } else if ("multipart/form-data" in content) bodyMode = "multipart";
        else if ("application/x-www-form-urlencoded" in content) bodyMode = "form";
        else if (Object.keys(content).length > 0) bodyMode = "raw";
      }
      endpoints.push({
        key: canonicalKey(method, path), method, path,
        name: String(op.summary ?? op.operationId ?? `${method} ${path}`),
        description: String(op.description ?? ""), queryParams, requiredQueryParams, headers,
        authRequired: Array.isArray(op.security) ? op.security.length > 0 : rootAuth, bodyMode, bodyKeys,
      });
    }
  }
  return { format, endpoints };
}

function parsePostmanItems(items: unknown[], prefix: string, out: NormalizedEndpoint[]): void {
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const fullName = prefix ? `${prefix} / ${String(item.name ?? "Request")}` : String(item.name ?? "Request");
    if (Array.isArray(item.item)) { parsePostmanItems(item.item, fullName, out); continue; }
    const req = item.request as Record<string, unknown> | undefined;
    if (!req || typeof req !== "object") continue;
    const method = String(req.method ?? "GET").toUpperCase();
    const urlObj = typeof req.url === "object" && req.url ? (req.url as Record<string, unknown>) : undefined;
    const path = normalizeEndpointPath(typeof req.url === "string" ? req.url : String(urlObj?.raw ?? "/"));
    const queryParams = new Set<string>();
    if (Array.isArray(urlObj?.query)) for (const q of urlObj.query as Record<string, unknown>[]) if (!q.disabled && typeof q.key === "string" && q.key.trim()) queryParams.add(q.key.trim());
    const headers = new Set<string>();
    if (Array.isArray(req.header)) for (const h of req.header as Record<string, unknown>[]) if (!h.disabled && typeof h.key === "string" && h.key.trim()) headers.add(h.key.trim().toLowerCase());
    const bodyObj = req.body as Record<string, unknown> | undefined;
    const pmMode = typeof bodyObj?.mode === "string" ? bodyObj.mode : "none";
    const bodyMode = pmMode === "urlencoded" ? "form" : pmMode === "formdata" ? "multipart" : pmMode === "raw" ? "json" : pmMode;
    const authObj = req.auth as Record<string, unknown> | undefined;
    out.push({
      key: canonicalKey(method, path), method, path, name: fullName, description: String(req.description ?? ""),
      queryParams, requiredQueryParams: new Set<string>(), headers,
      authRequired: Boolean(authObj && authObj.type && authObj.type !== "noauth"),
      bodyMode, bodyKeys: typeof bodyObj?.raw === "string" ? extractJsonKeys(bodyObj.raw) : new Set<string>(),
    });
  }
}

function parseIncomingSpec(rawText: string): { format: string; endpoints: NormalizedEndpoint[] } {
  const trimmed = rawText.trim();
  if (!trimmed) throw new Error("Spec input is empty");
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { parsed = parseSimpleYaml(trimmed); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Unable to parse specification as JSON or YAML object");
  const doc = parsed as Record<string, unknown>;
  if ("openapi" in doc || "swagger" in doc || "paths" in doc) return parseOpenApiDoc(doc);
  if (Array.isArray(doc.item)) { const eps: NormalizedEndpoint[] = []; parsePostmanItems(doc.item, "", eps); return { format: "Postman Collection v2.1", endpoints: eps }; }
  if (Array.isArray(doc.requests)) return { format: "ApiForge Collection", endpoints: (doc.requests as HttpRequestSpec[]).map(fromHttpRequest) };
  throw new Error("Unsupported spec format (expected OpenAPI 3.0, Swagger 2.0, Postman v2.1, or ApiForge Collection)");
}

export function diffCollectionAgainstSpec(current: CollectionFile, rawSpecText: string): SpecDiffReport {
  const parsed = parseIncomingSpec(rawSpecText);
  const currentMap = new Map<string, NormalizedEndpoint>(current.requests.map((r) => { const ep = fromHttpRequest(r); return [ep.key, ep]; }));
  const incomingMap = new Map<string, NormalizedEndpoint>(parsed.endpoints.map((ep) => [ep.key, ep]));
  const items: SpecDiffItem[] = [];

  for (const [key, inc] of incomingMap) {
    const cur = currentMap.get(key);
    if (!cur) { items.push({ key, method: inc.method, path: inc.path, name: inc.name, severity: "added", details: ["New endpoint in incoming spec"] }); continue; }
    const breaking: string[] = [];
    const modified: string[] = [];
    if (cur.bodyMode !== inc.bodyMode) breaking.push(`Body mode changed: ${cur.bodyMode} -> ${inc.bodyMode}`);
    for (const q of cur.queryParams) if (!inc.queryParams.has(q)) breaking.push(`Query param removed: ${q}`);
    for (const rq of inc.requiredQueryParams) if (!cur.queryParams.has(rq)) breaking.push(`Required query param added: ${rq}`);
    if (!cur.authRequired && inc.authRequired) breaking.push("Authentication changed from none to required");
    for (const bk of cur.bodyKeys) if (inc.bodyKeys.size > 0 && !inc.bodyKeys.has(bk)) breaking.push(`Body field removed: ${bk}`);
    for (const q of inc.queryParams) if (!cur.queryParams.has(q) && !inc.requiredQueryParams.has(q)) modified.push(`Query param added: ${q}`);
    for (const h of inc.headers) if (!cur.headers.has(h)) modified.push(`Header added: ${h}`);
    for (const h of cur.headers) if (!inc.headers.has(h)) modified.push(`Header removed: ${h}`);
    for (const bk of inc.bodyKeys) if (!cur.bodyKeys.has(bk)) modified.push(`Body field added: ${bk}`);
    if (cur.authRequired && !inc.authRequired) modified.push("Authentication relaxed to optional/none");
    if (cur.description.trim() !== inc.description.trim() && inc.description.trim()) modified.push("Description updated");
    const severity: SpecDiffSeverity = breaking.length > 0 ? "breaking" : modified.length > 0 ? "modified" : "unchanged";
    items.push({ key, method: inc.method, path: inc.path, name: cur.name || inc.name, severity, details: [...breaking, ...modified] });
  }
  for (const [key, cur] of currentMap) {
    if (!incomingMap.has(key)) items.push({ key, method: cur.method, path: cur.path, name: cur.name, severity: "removed", details: ["Endpoint removed from incoming spec"] });
  }
  items.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  const summary: Record<SpecDiffSeverity, number> = { added: 0, removed: 0, breaking: 0, modified: 0, unchanged: 0 };
  for (const item of items) summary[item.severity]++;
  return { sourceFormat: parsed.format, summary, items };
}
