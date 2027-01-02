import type { CollectionFile, HttpRequestSpec, KeyValueItem } from "../types/api";
import type {
  GlobalSearchMatch, GlobalSearchOptions, GlobalSearchScope, GlobalSearchSubField,
} from "../types/v100";

const ALL_SCOPES: GlobalSearchScope[] = ["url", "headers", "params", "body", "scripts", "assertions"];

function buildSearchRegex(options: GlobalSearchOptions): RegExp | null {
  if (!options.query) return null;
  try {
    const src = options.useRegex
      ? options.query
      : options.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(src, options.caseSensitive ? "g" : "gi");
  } catch {
    return null;
  }
}

function inspectTextMatches(text: string, re: RegExp): { count: number; idx: number; len: number } {
  if (!text) return { count: 0, idx: -1, len: 0 };
  re.lastIndex = 0;
  let count = 0, idx = -1, len = 0, m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (count === 0) { idx = m.index; len = m[0].length; }
    count += 1;
    if (m[0].length === 0) {
      re.lastIndex += 1;
      if (re.lastIndex > text.length) break;
    }
  }
  return { count, idx, len };
}

function makeSnippet(text: string, start: number, len: number): string {
  const s = Math.max(0, start - 28), e = Math.min(text.length, start + Math.max(1, len) + 48);
  return `${s > 0 ? "..." : ""}${text.slice(s, e).replace(/\r?\n/g, " ")}${e < text.length ? "..." : ""}`;
}

function pushIfMatch(
  out: GlobalSearchMatch[], re: RegExp, col: CollectionFile, req: HttpRequestSpec,
  scope: GlobalSearchScope, fieldLabel: string, text: string | undefined,
  itemIndex?: number, subField?: GlobalSearchSubField
): void {
  if (!text) return;
  const hit = inspectTextMatches(text, re);
  if (hit.count === 0) return;
  out.push({
    id: `${col.id}::${req.id}::${scope}::${itemIndex ?? "-"}::${subField ?? "-"}`,
    collectionId: col.id, collectionName: col.name,
    requestId: req.id, requestName: req.name, method: req.method,
    scope, fieldLabel,
    ...(itemIndex !== undefined ? { itemIndex } : {}),
    ...(subField !== undefined ? { subField } : {}),
    originalText: text, matchCount: hit.count, previewSnippet: makeSnippet(text, hit.idx, hit.len),
  });
}

function scanKv(
  out: GlobalSearchMatch[], re: RegExp, col: CollectionFile, req: HttpRequestSpec,
  scope: GlobalSearchScope, prefix: string, items: Array<Pick<KeyValueItem, "key" | "value">>
): void {
  items.forEach((it, idx) => {
    pushIfMatch(out, re, col, req, scope, `${prefix} Key`, it.key, idx, "key");
    const label = it.key.trim() ? `${prefix}: ${it.key.trim()}` : `${prefix} #${idx + 1}`;
    pushIfMatch(out, re, col, req, scope, label, it.value, idx, "value");
  });
}

export function searchAcrossCollections(
  collections: CollectionFile[], options: GlobalSearchOptions
): GlobalSearchMatch[] {
  const re = buildSearchRegex(options);
  if (!re) return [];
  const scopes = new Set<GlobalSearchScope>(options.scopes ?? ALL_SCOPES);
  if (scopes.size === 0) return [];
  const out: GlobalSearchMatch[] = [];
  for (const col of collections) {
    for (const req of col.requests) {
      if (scopes.has("url")) pushIfMatch(out, re, col, req, "url", "URL", req.url);
      if (scopes.has("headers")) scanKv(out, re, col, req, "headers", "Header", req.headers ?? []);
      if (scopes.has("params")) scanKv(out, re, col, req, "params", "Param", req.params ?? []);
      if (scopes.has("body")) {
        if (req.body.mode === "json" || req.body.mode === "raw") {
          pushIfMatch(out, re, col, req, "body", req.body.mode === "json" ? "Body (JSON)" : "Body (Raw)", req.body.content, undefined, "content");
        } else if (req.body.mode === "form") scanKv(out, re, col, req, "body", "Form Field", req.body.fields);
        else if (req.body.mode === "multipart") scanKv(out, re, col, req, "body", "Multipart", req.body.fields);
        else if (req.body.mode === "graphql") {
          pushIfMatch(out, re, col, req, "body", "GraphQL Query", req.body.query, undefined, "query");
          pushIfMatch(out, re, col, req, "body", "GraphQL Variables", req.body.variables, undefined, "variables");
        }
      }
      if (scopes.has("scripts")) {
        pushIfMatch(out, re, col, req, "scripts", "Pre-Request Script", req.preRequestScript, undefined, "pre");
        pushIfMatch(out, re, col, req, "scripts", "Post-Response Script", req.postResponseScript, undefined, "post");
      }
      if (scopes.has("assertions")) {
        (req.assertions ?? []).forEach((rule, idx) => {
          pushIfMatch(out, re, col, req, "assertions", `Assertion Target #${idx + 1}`, rule.target, idx, "target");
          pushIfMatch(out, re, col, req, "assertions", `Assertion Expected #${idx + 1}`, rule.expected, idx, "expected");
        });
      }
    }
  }
  return out;
}

function replaceText(text: string, re: RegExp, repl: string, useRegex: boolean): { next: string; count: number } {
  const { count } = inspectTextMatches(text, re);
  if (count === 0) return { next: text, count: 0 };
  re.lastIndex = 0;
  return { next: useRegex ? text.replace(re, repl) : text.replace(re, () => repl), count };
}

function patchKv(list: KeyValueItem[], origList: KeyValueItem[], idx: number, field: "key" | "value", val: string): KeyValueItem[] {
  const cloned = list === origList ? origList.map((x) => ({ ...x })) : list;
  const item = cloned[idx];
  if (item) cloned[idx] = { ...item, [field]: val };
  return cloned;
}

function applyToRequest(
  req: HttpRequestSpec, list: GlobalSearchMatch[], re: RegExp, repl: string, useRegex: boolean
): { nextReq: HttpRequestSpec; replaced: number } {
  let nextReq = req, replaced = 0;
  const cloneReq = (): HttpRequestSpec => (nextReq === req ? (nextReq = { ...req }) : nextReq);

  for (const m of list) {
    if (m.scope === "url") {
      const r = replaceText(nextReq.url, re, repl, useRegex);
      if (r.count) { cloneReq().url = r.next; replaced += r.count; }
    } else if (m.scope === "headers" && m.itemIndex !== undefined && (m.subField === "key" || m.subField === "value")) {
      const orig = nextReq.headers[m.itemIndex];
      if (!orig) continue;
      const r = replaceText(orig[m.subField], re, repl, useRegex);
      if (r.count) { const t = cloneReq(); t.headers = patchKv(t.headers, req.headers, m.itemIndex, m.subField, r.next); replaced += r.count; }
    } else if (m.scope === "params" && m.itemIndex !== undefined && (m.subField === "key" || m.subField === "value")) {
      const orig = nextReq.params[m.itemIndex];
      if (!orig) continue;
      const r = replaceText(orig[m.subField], re, repl, useRegex);
      if (r.count) { const t = cloneReq(); t.params = patchKv(t.params, req.params, m.itemIndex, m.subField, r.next); replaced += r.count; }
    } else if (m.scope === "body") {
      const b = nextReq.body;
      if ((b.mode === "json" || b.mode === "raw") && m.subField === "content") {
        const r = replaceText(b.content, re, repl, useRegex);
        if (r.count) { cloneReq().body = { ...b, content: r.next }; replaced += r.count; }
      } else if ((b.mode === "form" || b.mode === "multipart") && m.itemIndex !== undefined && (m.subField === "key" || m.subField === "value")) {
        const orig = b.fields[m.itemIndex];
        if (!orig) continue;
        const r = replaceText(orig[m.subField], re, repl, useRegex);
        if (r.count) {
          const sf = m.subField;
          const fields = b.fields.map((x, i) => (i === m.itemIndex ? { ...x, [sf]: r.next } : { ...x }));
          cloneReq().body = b.mode === "form"
            ? { mode: "form", fields: fields as typeof b.fields }
            : { mode: "multipart", fields: fields as typeof b.fields };
          replaced += r.count;
        }
      } else if (b.mode === "graphql" && (m.subField === "query" || m.subField === "variables")) {
        const r = replaceText(b[m.subField], re, repl, useRegex);
        if (r.count) { cloneReq().body = { ...b, [m.subField]: r.next }; replaced += r.count; }
      }
    } else if (m.scope === "scripts") {
      if (m.subField === "pre" && nextReq.preRequestScript) {
        const r = replaceText(nextReq.preRequestScript, re, repl, useRegex);
        if (r.count) { cloneReq().preRequestScript = r.next; replaced += r.count; }
      } else if (m.subField === "post" && nextReq.postResponseScript) {
        const r = replaceText(nextReq.postResponseScript, re, repl, useRegex);
        if (r.count) { cloneReq().postResponseScript = r.next; replaced += r.count; }
      }
    } else if (m.scope === "assertions" && m.itemIndex !== undefined && (m.subField === "target" || m.subField === "expected")) {
      const orig = nextReq.assertions[m.itemIndex];
      if (!orig) continue;
      const r = replaceText(orig[m.subField], re, repl, useRegex);
      if (r.count) {
        const sf = m.subField;
        const cloned = nextReq.assertions === req.assertions ? req.assertions.map((x) => ({ ...x })) : nextReq.assertions;
        cloned[m.itemIndex] = { ...orig, [sf]: r.next };
        cloneReq().assertions = cloned;
        replaced += r.count;
      }
    }
  }
  return { nextReq, replaced };
}

export function applyGlobalReplacements(
  collections: CollectionFile[], matches: GlobalSearchMatch[],
  selectedMatchIds: Set<string>, replacement: string, options: GlobalSearchOptions
): { updatedCollections: CollectionFile[]; changedCollectionIds: string[]; replacedOccurrences: number } {
  const re = buildSearchRegex(options);
  if (!re || selectedMatchIds.size === 0) {
    return { updatedCollections: collections.slice(), changedCollectionIds: [], replacedOccurrences: 0 };
  }
  const byColReq = new Map<string, Map<string, GlobalSearchMatch[]>>();
  for (const m of matches) {
    if (!selectedMatchIds.has(m.id)) continue;
    const reqMap = byColReq.get(m.collectionId) ?? new Map<string, GlobalSearchMatch[]>();
    byColReq.set(m.collectionId, reqMap);
    const arr = reqMap.get(m.requestId) ?? [];
    arr.push(m);
    reqMap.set(m.requestId, arr);
  }
  const changedCollectionIds: string[] = [];
  let replacedOccurrences = 0;
  const useRegex = Boolean(options.useRegex);
  const updatedCollections = collections.map((col) => {
    const reqMap = byColReq.get(col.id);
    if (!reqMap) return col;
    let colReplaced = 0;
    const nextRequests = col.requests.map((req) => {
      const reqMatches = reqMap.get(req.id);
      if (!reqMatches) return req;
      const res = applyToRequest(req, reqMatches, re, replacement, useRegex);
      colReplaced += res.replaced;
      return res.nextReq;
    });
    if (colReplaced === 0) return col;
    changedCollectionIds.push(col.id);
    replacedOccurrences += colReplaced;
    return { ...col, requests: nextRequests };
  });
  return { updatedCollections, changedCollectionIds, replacedOccurrences };
}
