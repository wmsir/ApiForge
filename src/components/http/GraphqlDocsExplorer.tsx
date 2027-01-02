import { BookOpen, ChevronDown, ChevronRight, Code2, Copy, FileCode2, Play, Search, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { GraphqlDocsArg, GraphqlDocsField, GraphqlDocsSchema, GraphqlDocsType } from "../../types/v090";

export interface GraphqlDocsExplorerProps {
  dict: I18nDict;
  schemaJson?: string;
  sdlText?: string;
  onInsertOperation: (query: string, variablesJson?: string) => void;
  onNotify?: (msg: string) => void;
}

type OpKind = "query" | "mutation" | "subscription";
type SelectedItem = { kind: OpKind; field: GraphqlDocsField } | { kind: "type"; typeDef: GraphqlDocsType } | null;

const SCALARS = new Set(["String", "Int", "Float", "Boolean", "ID"]);
const SCALAR_DEFAULTS: Record<string, unknown> = { Int: 0, Float: 0, Boolean: false, ID: "1", String: "" };
const FOCUS = "focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-1";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const unwrapType = (t: string): string => t.replace(/[[\]!\s]/g, "");
const asObj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const strOf = (v: unknown): string => (typeof v === "string" ? v : "");
const mapNames = (raw: unknown): string[] => (Array.isArray(raw) ? raw.map((x) => strOf(asObj(x)?.name)).filter(Boolean) : []);

function fmtType(raw: unknown): string {
  const o = asObj(raw);
  if (!o) return "Unknown";
  if (o.kind === "NON_NULL") return `${fmtType(o.ofType)}!`;
  if (o.kind === "LIST") return `[${fmtType(o.ofType)}]`;
  return strOf(o.name) || "Unknown";
}

function parseIntrospectionFields(raw: unknown): GraphqlDocsField[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(asObj).filter((f): f is Record<string, unknown> => Boolean(f && typeof f.name === "string")).map((f) => ({
    name: String(f.name), description: strOf(f.description), returnType: fmtType(f.type),
    deprecated: Boolean(f.isDeprecated), deprecationReason: typeof f.deprecationReason === "string" ? f.deprecationReason : null,
    args: Array.isArray(f.args)
      ? f.args.map(asObj).filter((a): a is Record<string, unknown> => Boolean(a && typeof a.name === "string")).map((a): GraphqlDocsArg => ({
          name: String(a.name), typeName: fmtType(a.type), description: strOf(a.description),
          defaultValue: typeof a.defaultValue === "string" ? a.defaultValue : null,
        }))
      : [],
  }));
}

export function parseGraphqlIntrospection(raw: string): GraphqlDocsSchema | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  const root = asObj(parsed);
  const schema = asObj(asObj(root?.data)?.__schema) ?? asObj(root?.__schema) ?? root;
  if (!schema || !Array.isArray(schema.types)) return null;
  const queryTypeName = strOf(asObj(schema.queryType)?.name) || null;
  const mutationTypeName = strOf(asObj(schema.mutationType)?.name) || null;
  const subscriptionTypeName = strOf(asObj(schema.subscriptionType)?.name) || null;
  let queries: GraphqlDocsField[] = [], mutations: GraphqlDocsField[] = [], subscriptions: GraphqlDocsField[] = [];
  const types: GraphqlDocsType[] = [];
  for (const item of schema.types) {
    const t = asObj(item), name = strOf(t?.name);
    if (!t || !name || name.startsWith("__")) continue;
    if (name === queryTypeName) queries = parseIntrospectionFields(t.fields);
    else if (name === mutationTypeName) mutations = parseIntrospectionFields(t.fields);
    else if (name === subscriptionTypeName) subscriptions = parseIntrospectionFields(t.fields);
    else {
      const kind = strOf(t.kind) || "OBJECT";
      if (kind === "SCALAR" && SCALARS.has(name)) continue;
      types.push({ name, kind, description: strOf(t.description), fields: parseIntrospectionFields(kind === "INPUT_OBJECT" ? t.inputFields : t.fields), enumValues: mapNames(t.enumValues), possibleTypes: mapNames(t.possibleTypes) });
    }
  }
  return { queryTypeName, mutationTypeName, subscriptionTypeName, queries, mutations, subscriptions, types };
}

function splitTopArgs(raw: string): string[] {
  const parts: string[] = [];
  let buf = "", depth = 0, inStr = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (ch === '"' && raw[i - 1] !== "\\") inStr = !inStr;
    if (!inStr) {
      if (ch === "[" || ch === "(" || ch === "{") depth++;
      else if (ch === "]" || ch === ")" || ch === "}") depth = Math.max(0, depth - 1);
      else if ((ch === "," || ch === "\n") && depth === 0) { if (buf.trim()) parts.push(buf.trim()); buf = ""; continue; }
    }
    buf += ch;
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function parseSdlFields(body: string): GraphqlDocsField[] {
  const cleaned = body.replace(/#[^\n]*/g, ""), fields: GraphqlDocsField[] = [];
  const re = /(?:"""([\s\S]*?)"""|"([^"\n]*)")?\s*(\w+)\s*(?:\(([\s\S]*?)\))?\s*:\s*([\w[\]!]+)/g;
  for (let m = re.exec(cleaned); m; m = re.exec(cleaned)) {
    const args: GraphqlDocsArg[] = [];
    for (const seg of splitTopArgs(m[4] ?? "")) {
      const am = /^(?:"([^"\n]*)"\s+)?(\w+)\s*:\s*([\w[\]!]+)(?:\s*=\s*(.+))?$/.exec(seg);
      if (am) args.push({ name: am[2]!, typeName: am[3]!, description: (am[1] ?? "").trim(), defaultValue: am[4]?.trim() ?? null });
    }
    fields.push({ name: m[3]!, description: (m[1] ?? m[2] ?? "").trim(), returnType: m[5]!, args });
  }
  return fields;
}

export function parseGraphqlSdl(sdl: string): GraphqlDocsSchema | null {
  const src = sdl.trim();
  if (!src) return null;
  const sb = /schema\s*\{([^}]*)\}/.exec(src)?.[1] ?? "";
  const qName = /query\s*:\s*(\w+)/.exec(sb)?.[1] ?? "Query";
  const mName = /mutation\s*:\s*(\w+)/.exec(sb)?.[1] ?? "Mutation";
  const sName = /subscription\s*:\s*(\w+)/.exec(sb)?.[1] ?? "Subscription";
  let queries: GraphqlDocsField[] = [], mutations: GraphqlDocsField[] = [], subscriptions: GraphqlDocsField[] = [];
  const types: GraphqlDocsType[] = [];

  for (const bm of src.matchAll(/(?:"""([\s\S]*?)"""|"([^"\n]*)")?\s*(type|input|interface|enum)\s+(\w+)[^{]*\{([^}]*)\}/g)) {
    const desc = (bm[1] ?? bm[2] ?? "").trim(), [, , , kw, name = "", body = ""] = bm;
    if (kw === "type" && name === qName) queries = parseSdlFields(body);
    else if (kw === "type" && name === mName) mutations = parseSdlFields(body);
    else if (kw === "type" && name === sName) subscriptions = parseSdlFields(body);
    else if (kw === "enum") {
      const enumValues = body.replace(/#[^\n]*/g, "").replace(/"""[\s\S]*?"""|"[^"\n]*"/g, "").split(/[\s,]+/).filter(Boolean);
      types.push({ name, kind: "ENUM", description: desc, fields: [], enumValues, possibleTypes: [] });
    } else {
      const kind = kw === "input" ? "INPUT_OBJECT" : kw === "interface" ? "INTERFACE" : "OBJECT";
      types.push({ name, kind, description: desc, fields: parseSdlFields(body), enumValues: [], possibleTypes: [] });
    }
  }
  for (const m of src.matchAll(/union\s+(\w+)\s*=\s*([^\n]+)/g)) {
    types.push({ name: m[1]!, kind: "UNION", description: "", fields: [], enumValues: [], possibleTypes: m[2]!.split("|").map((s) => s.trim()).filter(Boolean) });
  }
  for (const m of src.matchAll(/^\s*scalar\s+(\w+)/gm)) {
    if (!SCALARS.has(m[1]!)) types.push({ name: m[1]!, kind: "SCALAR", description: "", fields: [], enumValues: [], possibleTypes: [] });
  }
  if (queries.length + mutations.length + subscriptions.length + types.length === 0) return null;
  return { queryTypeName: queries.length ? qName : null, mutationTypeName: mutations.length ? mName : null, subscriptionTypeName: subscriptions.length ? sName : null, queries, mutations, subscriptions, types };
}

function starterValue(typeName: string, typeMap: Map<string, GraphqlDocsType>, depth = 0): unknown {
  if (typeName.startsWith("[")) return [];
  const base = unwrapType(typeName);
  if (base in SCALAR_DEFAULTS) return SCALAR_DEFAULTS[base];
  const def = typeMap.get(base);
  if (def?.kind === "ENUM") return def.enumValues?.[0] ?? "";
  if (def?.kind === "INPUT_OBJECT" && depth < 2) {
    return Object.fromEntries(def.fields.slice(0, 8).map((f) => [f.name, starterValue(f.returnType, typeMap, depth + 1)]));
  }
  return "";
}

export function buildGraphqlOperationDraft(op: OpKind, field: GraphqlDocsField, typeMap: Map<string, GraphqlDocsType>): { query: string; variablesJson: string } {
  const cap = field.name.charAt(0).toUpperCase() + field.name.slice(1);
  const opName = op === "query" ? `Get${cap}` : op === "subscription" ? `On${cap}` : cap;
  const varDecls = field.args.map((a) => `$${a.name}: ${a.typeName}`).join(", ");
  const argPass = field.args.map((a) => `${a.name}: $${a.name}`).join(", ");
  const header = varDecls ? `${op} ${opName}(${varDecls})` : `${op} ${opName}`;
  const call = argPass ? `${field.name}(${argPass})` : field.name;
  const retBase = unwrapType(field.returnType), retDef = typeMap.get(retBase);
  let body = `  ${call}`;
  if (!SCALARS.has(retBase) && retDef?.kind !== "ENUM" && retDef?.kind !== "SCALAR") {
    const leaves = (retDef?.fields ?? []).filter((f) => { const b = unwrapType(f.returnType), td = typeMap.get(b); return SCALARS.has(b) || td?.kind === "ENUM" || td?.kind === "SCALAR"; });
    body = `  ${call} {\n${(leaves.length > 0 ? leaves.slice(0, 6).map((f) => `    ${f.name}`) : ["    __typename"]).join("\n")}\n  }`;
  }
  const vars: Record<string, unknown> = {};
  for (const arg of field.args) {
    let val: unknown;
    if (arg.defaultValue) { try { val = JSON.parse(arg.defaultValue); } catch { val = undefined; } }
    vars[arg.name] = val !== undefined ? val : starterValue(arg.typeName, typeMap);
  }
  return { query: `${header} {\n${body}\n}`, variablesJson: JSON.stringify(vars, null, 2) };
}

export function GraphqlDocsExplorer({ dict, schemaJson, sdlText, onInsertOperation, onNotify }: GraphqlDocsExplorerProps) {
  const searchId = useId();
  const [search, setSearch] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pastedSchema, setPastedSchema] = useState("");
  const [selected, setSelected] = useState<SelectedItem>(null);
  const [openSec, setOpenSec] = useState<Record<string, boolean>>({ queries: true, mutations: true, subscriptions: true, types: false });

  const schema = useMemo<GraphqlDocsSchema | null>(() => {
    const raw = pastedSchema.trim() || schemaJson?.trim() || sdlText?.trim() || "";
    if (!raw) return null;
    return raw.startsWith("{") ? (parseGraphqlIntrospection(raw) ?? parseGraphqlSdl(raw)) : (parseGraphqlSdl(raw) ?? parseGraphqlIntrospection(raw));
  }, [pastedSchema, schemaJson, sdlText]);

  const typeMap = useMemo(() => new Map((schema?.types ?? []).map((t) => [t.name, t])), [schema]);
  const q = search.trim().toLowerCase();
  const matchF = (f: GraphqlDocsField) => !q || f.name.toLowerCase().includes(q) || f.returnType.toLowerCase().includes(q) || f.description.toLowerCase().includes(q);
  const queries = useMemo(() => (schema?.queries ?? []).filter(matchF), [schema, q]);
  const mutations = useMemo(() => (schema?.mutations ?? []).filter(matchF), [schema, q]);
  const subscriptions = useMemo(() => (schema?.subscriptions ?? []).filter(matchF), [schema, q]);
  const types = useMemo(() => (schema?.types ?? []).filter((t) => !q || t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)), [schema, q]);
  const activeDraft = useMemo(() => (selected && selected.kind !== "type" ? buildGraphqlOperationDraft(selected.kind, selected.field, typeMap) : null), [selected, typeMap]);

  const jumpToType = (typeStr: string) => {
    const def = typeMap.get(unwrapType(typeStr));
    if (def) { setSelected({ kind: "type", typeDef: def }); setOpenSec((p) => ({ ...p, types: true })); }
  };

  const handleInsert = () => {
    if (!activeDraft || !selected || selected.kind === "type") return;
    onInsertOperation(activeDraft.query, activeDraft.variablesJson);
    onNotify?.(tr(dict, "gqlDocsInserted", `Inserted ${selected.kind} "${selected.field.name}" into editor`));
  };

  const opTone = (op: OpKind) => op === "query" ? "bg-emerald-950 text-emerald-300 border-emerald-500/40" : op === "mutation" ? "bg-amber-950 text-amber-300 border-amber-500/40" : "bg-sky-950 text-sky-300 border-sky-500/40";
  const renderGroup = (secKey: string, title: string, color: string, rows: Array<{ key: string; name: string; meta: string; active: boolean; onSelect: () => void }>) => {
    const isOpen = Boolean(q) || Boolean(openSec[secKey]);
    return (
      <div className="space-y-0.5">
        <button type="button" aria-expanded={isOpen} onClick={() => setOpenSec((p) => ({ ...p, [secKey]: !p[secKey] }))} className={`w-full flex items-center justify-between px-2 py-1 rounded text-[11px] font-semibold text-slate-300 hover:bg-slate-800/70 cursor-pointer ${FOCUS}`}>
          <span className="inline-flex items-center gap-1">{isOpen ? <ChevronDown className="w-3 h-3" aria-hidden="true" /> : <ChevronRight className="w-3 h-3" aria-hidden="true" />}<span className={color}>{title}</span></span>
          <span className="text-[10px] font-mono text-slate-500">{rows.length}</span>
        </button>
        {isOpen && rows.map((r) => (
          <button key={r.key} type="button" aria-current={r.active ? "true" : undefined} onClick={r.onSelect} className={`w-full text-left px-2.5 py-1 rounded text-xs font-mono flex items-center justify-between gap-2 cursor-pointer ${FOCUS} ${r.active ? "bg-indigo-600/30 text-indigo-200 border border-indigo-500/50" : "text-slate-300 hover:bg-slate-900 border border-transparent"}`}>
            <span className="truncate">{r.name}</span><span className="text-[10px] text-slate-500 shrink-0">{r.meta}</span>
          </button>
        ))}
      </div>
    );
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-950/90 text-slate-100 flex flex-col min-h-0 overflow-hidden">
      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-indigo-400" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-slate-100">{tr(dict, "gqlDocsTitle", "GraphQL Docs Explorer")}</h3>
          {schema && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">{schema.queries.length}Q · {schema.mutations.length}M · {schema.subscriptions.length}S · {schema.types.length}T</span>}
        </div>
        <div className="flex items-center gap-1.5">
          <div className="flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-slate-950">
            <Search className="w-3 h-3 text-slate-500" aria-hidden="true" />
            <label htmlFor={searchId} className="sr-only">{tr(dict, "gqlDocsSearchPh", "Search operations and types")}</label>
            <input id={searchId} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr(dict, "gqlDocsSearchPh", "Search operations & types...")} className="bg-transparent text-xs text-slate-100 outline-none w-40" />
            {search && <button type="button" onClick={() => setSearch("")} aria-label={tr(dict, "clear", "Clear")} className={`text-slate-500 hover:text-slate-200 cursor-pointer ${FOCUS}`}><X className="w-3 h-3" aria-hidden="true" /></button>}
          </div>
          <button type="button" aria-expanded={pasteOpen} onClick={() => setPasteOpen((v) => !v)} className={`h-7 px-2 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer ${FOCUS}`}>
            <FileCode2 className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" /><span>{tr(dict, "gqlDocsLoadSchema", "SDL / JSON")}</span>
          </button>
        </div>
      </div>

      {pasteOpen && (
        <div className="p-2.5 border-b border-slate-800 bg-slate-900/60">
          <textarea value={pastedSchema} onChange={(e) => setPastedSchema(e.target.value)} rows={4} aria-label={tr(dict, "gqlDocsPasteLabel", "Paste GraphQL introspection JSON or SDL")} placeholder={tr(dict, "gqlDocsPastePh", "Paste GraphQL introspection JSON or SDL (e.g. type Query { user(id: ID!): User })...")} className="w-full p-2 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
        </div>
      )}

      {!schema ? (
        <div className="p-6 text-center text-xs text-slate-400 space-y-2">
          <Code2 className="w-6 h-6 text-slate-600 mx-auto" aria-hidden="true" />
          <p>{tr(dict, "gqlDocsEmpty", "Run Introspection or paste a GraphQL SDL / schema JSON to browse Queries, Mutations, Subscriptions, and Types.")}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-12 min-h-[280px] max-h-[460px] divide-y md:divide-y-0 md:divide-x divide-slate-800">
          <nav aria-label={tr(dict, "gqlDocsTreeAria", "GraphQL schema browser")} className="md:col-span-5 overflow-y-auto p-2 space-y-2">
            {renderGroup("queries", tr(dict, "gqlDocsQueries", "Queries"), "text-emerald-400", queries.map((f) => ({ key: `q-${f.name}`, name: f.name, meta: f.returnType, active: selected?.kind === "query" && selected.field.name === f.name, onSelect: () => setSelected({ kind: "query", field: f }) })))}
            {renderGroup("mutations", tr(dict, "gqlDocsMutations", "Mutations"), "text-amber-400", mutations.map((f) => ({ key: `m-${f.name}`, name: f.name, meta: f.returnType, active: selected?.kind === "mutation" && selected.field.name === f.name, onSelect: () => setSelected({ kind: "mutation", field: f }) })))}
            {renderGroup("subscriptions", tr(dict, "gqlDocsSubscriptions", "Subscriptions"), "text-sky-400", subscriptions.map((f) => ({ key: `s-${f.name}`, name: f.name, meta: f.returnType, active: selected?.kind === "subscription" && selected.field.name === f.name, onSelect: () => setSelected({ kind: "subscription", field: f }) })))}
            {renderGroup("types", tr(dict, "gqlDocsTypes", "Types"), "text-indigo-400", types.map((t) => ({ key: `t-${t.name}`, name: t.name, meta: t.kind, active: selected?.kind === "type" && selected.typeDef.name === t.name, onSelect: () => setSelected({ kind: "type", typeDef: t }) })))}
          </nav>

          <div className="md:col-span-7 overflow-y-auto p-3 space-y-3 bg-slate-950/60">
            {!selected ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-500 text-center">{tr(dict, "gqlDocsSelectHint", "Select a Query, Mutation, Subscription, or Type to inspect fields and generate runnable operations.")}</div>
            ) : selected.kind === "type" ? (
              <div className="space-y-2.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-500/40">{selected.typeDef.kind}</span>
                  <span className="text-sm font-mono font-semibold text-slate-100">{selected.typeDef.name}</span>
                </div>
                {selected.typeDef.description && <p className="text-xs text-slate-400">{selected.typeDef.description}</p>}
                {(selected.typeDef.enumValues?.length ?? 0) > 0 && <div className="flex flex-wrap gap-1.5">{selected.typeDef.enumValues!.map((v) => <span key={v} className="px-2 py-0.5 text-xs font-mono rounded bg-slate-900 border border-slate-800 text-emerald-300">{v}</span>)}</div>}
                {(selected.typeDef.possibleTypes?.length ?? 0) > 0 && <div className="flex flex-wrap gap-1.5">{selected.typeDef.possibleTypes!.map((pt) => <button key={pt} type="button" onClick={() => jumpToType(pt)} className={`px-2 py-0.5 text-xs font-mono rounded bg-slate-900 border border-slate-700 text-indigo-300 hover:border-indigo-500 cursor-pointer ${FOCUS}`}>{pt}</button>)}</div>}
                {selected.typeDef.fields.length > 0 && (
                  <div className="space-y-1.5">{selected.typeDef.fields.map((f) => (
                    <div key={f.name} className="p-2 rounded border border-slate-800 bg-slate-900/70 text-xs font-mono space-y-0.5">
                      <div className="flex items-center justify-between gap-2"><span className="text-slate-100">{f.name}</span><button type="button" onClick={() => jumpToType(f.returnType)} className={`text-indigo-400 hover:underline cursor-pointer ${FOCUS}`}>{f.returnType}</button></div>
                      {f.description && <p className="text-[11px] font-sans text-slate-400">{f.description}</p>}
                    </div>
                  ))}</div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded border ${opTone(selected.kind)}`}>{selected.kind}</span>
                    <span className="text-sm font-mono font-semibold text-slate-100 truncate">{selected.field.name}</span>
                    {selected.field.deprecated && <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-950 text-rose-300 border border-rose-500/40">Deprecated</span>}
                    <button type="button" onClick={() => jumpToType(selected.field.returnType)} className={`text-xs font-mono text-indigo-400 hover:underline shrink-0 cursor-pointer ${FOCUS}`}>→ {selected.field.returnType}</button>
                  </div>
                  <button type="button" onClick={handleInsert} className={`h-7 px-2.5 text-xs font-semibold rounded-md bg-indigo-500 hover:bg-indigo-600 text-white inline-flex items-center gap-1 cursor-pointer ${FOCUS}`}>
                    <Play className="w-3 h-3" aria-hidden="true" /><span>{tr(dict, "gqlDocsInsertBtn", "Insert into Editor")}</span>
                  </button>
                </div>
                {selected.field.description && <p className="text-xs text-slate-400">{selected.field.description}</p>}
                <div className="space-y-1">
                  <div className="text-[11px] font-semibold text-slate-400 uppercase">{tr(dict, "gqlDocsArgs", "Arguments")} ({selected.field.args.length})</div>
                  {selected.field.args.length === 0 ? <div className="text-[11px] text-slate-500">{tr(dict, "gqlDocsNoArgs", "No arguments")}</div> : (
                    <div className="space-y-1">{selected.field.args.map((a) => (
                      <div key={a.name} className="px-2 py-1 rounded border border-slate-800 bg-slate-900/70 text-xs font-mono flex items-center justify-between gap-2">
                        <span className="text-slate-200">{a.name}{a.defaultValue ? <span className="text-slate-500"> = {a.defaultValue}</span> : null}</span>
                        <button type="button" onClick={() => jumpToType(a.typeName)} className={`text-indigo-400 hover:underline cursor-pointer ${FOCUS}`}>{a.typeName}</button>
                      </div>
                    ))}</div>
                  )}
                </div>
                {activeDraft && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-400 uppercase">{tr(dict, "gqlDocsPreview", "Generated Operation")}</span>
                      <button type="button" onClick={() => void copyTextToClipboard(activeDraft.query).then(() => onNotify?.(tr(dict, "copied", "Copied")))} className={`text-[11px] text-slate-400 hover:text-indigo-300 inline-flex items-center gap-1 cursor-pointer ${FOCUS}`}><Copy className="w-3 h-3" aria-hidden="true" /><span>{tr(dict, "copy", "Copy")}</span></button>
                    </div>
                    <pre className="p-2 rounded border border-slate-800 bg-slate-900 text-[11px] font-mono text-emerald-300 overflow-x-auto whitespace-pre">{activeDraft.query}</pre>
                    {selected.field.args.length > 0 && <pre className="p-2 rounded border border-slate-800 bg-slate-900 text-[11px] font-mono text-amber-200 overflow-x-auto whitespace-pre">{activeDraft.variablesJson}</pre>}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
