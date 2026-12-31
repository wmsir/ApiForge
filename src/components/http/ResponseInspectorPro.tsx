import {
  AlertTriangle, Binary, Check, CheckCircle2, Copy, Eye, FileCode2, KeyRound, ListTree, Search,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { HttpResponseData } from "../../types/api";
import { parseAndFormatJson } from "../../utils/format";
import { decodeProtobufWireToJson } from "../../utils/protobufDecode";
import { detectAndDecodeJwts, filterJsonByPath, formatHexDump } from "../../utils/responseInspector";

export type ProInspectorTab = "jsonpath" | "hex" | "jwt" | "media" | "protobuf";

export interface ResponseInspectorProProps {
  dict: I18nDict;
  response: HttpResponseData;
  initialTab?: ProInspectorTab;
  onCopy?: (text: string) => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function MiniJsonNode({ name, value, depth = 0 }: { name?: string; value: unknown; depth?: number }) {
  const [open, setOpen] = useState(depth < 2);
  const isArr = Array.isArray(value);
  const isObj = value !== null && typeof value === "object";
  if (!isObj) {
    const cls =
      typeof value === "string" ? "text-emerald-300" :
      typeof value === "number" ? "text-sky-300" :
      typeof value === "boolean" ? "text-amber-300" : "text-slate-400";
    return (
      <div className="pl-3 leading-5 font-mono text-[11px] truncate">
        {name !== undefined && <span className="text-indigo-300">{name}: </span>}
        <span className={cls}>{typeof value === "string" ? `"${value}"` : String(value)}</span>
      </div>
    );
  }
  const entries = isArr
    ? value.map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);
  return (
    <div className="pl-3 font-mono text-[11px]">
      <button type="button" onClick={() => setOpen((o) => !o)} className="text-left hover:text-indigo-300 text-slate-200 cursor-pointer leading-5">
        <span className="text-slate-500 mr-1">{open ? "▾" : "▸"}</span>
        {name !== undefined && <span className="text-indigo-300">{name}: </span>}
        <span className="text-slate-400">{isArr ? `[${entries.length}]` : `{${entries.length}}`}</span>
      </button>
      {open && entries.slice(0, 200).map(([k, v]) => <MiniJsonNode key={k} name={k} value={v} depth={depth + 1} />)}
    </div>
  );
}

export function ResponseInspectorPro({
  dict, response, initialTab = "jsonpath", onCopy,
}: ResponseInspectorProProps) {
  const [tab, setTab] = useState<ProInspectorTab>(initialTab);
  const [jsonPath, setJsonPath] = useState("$");
  const [hexLimit, setHexLimit] = useState(4096);
  const [protoInput, setProtoInput] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const parsedJson = useMemo(() => parseAndFormatJson(response.body), [response.body]);
  const jpResult = useMemo(
    () => (parsedJson.isJson ? filterJsonByPath(parsedJson.parsed, jsonPath) : null),
    [parsedJson, jsonPath],
  );
  const jpFormatted = useMemo(
    () => (jpResult && !jpResult.error ? JSON.stringify(jpResult.matched, null, 2) : ""),
    [jpResult],
  );
  const hexDump = useMemo(() => formatHexDump(response.body, hexLimit), [response.body, hexLimit]);
  const jwts = useMemo(() => {
    const headerBlob = response.headers.map((h) => `${h.key}: ${h.value}`).join("\n");
    return detectAndDecodeJwts(`${headerBlob}\n${response.body}`);
  }, [response.headers, response.body]);
  const protoResult = useMemo(
    () => decodeProtobufWireToJson(protoInput.trim() || response.body),
    [protoInput, response.body],
  );

  const mediaKind = useMemo(() => {
    const ct = (response.headers.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "").toLowerCase();
    const trimmed = response.body.trim();
    if (ct.includes("text/html") || /^<!doctype html|^<html[\s>]/i.test(trimmed)) return "html";
    if (ct.includes("image/svg") || /^<svg[\s>]/i.test(trimmed)) return "svg";
    if (ct.startsWith("image/") || /^data:image\//i.test(trimmed)) return "image";
    return "none";
  }, [response.headers, response.body]);

  const copyText = (key: string, text: string) => {
    if (onCopy) onCopy(text);
    else void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1400);
  };

  const tabs: Array<{ id: ProInspectorTab; label: string; badge?: string; icon: typeof ListTree }> = [
    { id: "jsonpath", label: tr(dict, "proTabJsonPath", "JSONPath Tree"), icon: ListTree },
    { id: "hex", label: tr(dict, "proTabHex", "Hex View"), icon: Binary },
    { id: "jwt", label: tr(dict, "proTabJwt", "JWT Inspector"), badge: jwts.length ? String(jwts.length) : undefined, icon: KeyRound },
    { id: "media", label: tr(dict, "proTabMedia", "Media / HTML"), icon: Eye },
    { id: "protobuf", label: tr(dict, "proTabProtobuf", "Protobuf"), icon: FileCode2 },
  ];

  return (
    <div className="flex flex-col h-full min-h-0 bg-slate-950 text-slate-100 text-xs">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center gap-1.5 flex-wrap">
        {tabs.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-2.5 py-1 rounded-md border font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                tab === t.id ? "bg-indigo-950 text-indigo-300 border-indigo-500/50" : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-100"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
              {t.badge && <span className="px-1.5 rounded-full bg-indigo-500/20 text-indigo-300 font-mono text-[10px]">{t.badge}</span>}
            </button>
          );
        })}
      </div>

      {tab === "jsonpath" && (
        <div className="flex-1 flex flex-col min-h-0 p-3 gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
              <input
                value={jsonPath}
                onChange={(e) => setJsonPath(e.target.value)}
                placeholder="$.data.items[*].name"
                className="w-full pl-8 pr-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>
            {jpResult && !jpResult.error && (
              <span className="px-2 py-1 rounded border border-emerald-500/40 bg-emerald-950/60 text-emerald-300 font-mono text-[11px]">
                {jpResult.count} {tr(dict, "proMatches", "matches")}
              </span>
            )}
            {jpResult?.error && (
              <span className="px-2 py-1 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px]">{jpResult.error}</span>
            )}
            {jpResult && !jpResult.error && (
              <button type="button" onClick={() => copyText("jp", jpFormatted)} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
                {copiedKey === "jp" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{tr(dict, "copyBody", "Copy")}</span>
              </button>
            )}
          </div>
          {!parsedJson.isJson ? (
            <div className="flex-1 flex items-center justify-center text-slate-400">{tr(dict, "proNotJson", "Response body is not valid JSON.")}</div>
          ) : (
            <div className="flex-1 grid grid-cols-1 md:grid-cols-2 gap-2 min-h-0">
              <div className="rounded-lg border border-slate-800 bg-slate-900/50 p-2 overflow-auto">
                <MiniJsonNode value={jpResult && !jpResult.error ? jpResult.matched : parsedJson.parsed} />
              </div>
              <pre className="rounded-lg border border-slate-800 bg-slate-900/50 p-2.5 overflow-auto font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all">
                {jpFormatted}
              </pre>
            </div>
          )}
        </div>
      )}

      {tab === "hex" && (
        <div className="flex-1 flex flex-col min-h-0 p-3 gap-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span className="font-mono">{tr(dict, "proHexShowing", "Limit")}: {hexLimit} B</span>
            {response.sizeBytes > hexLimit && (
              <button type="button" onClick={() => setHexLimit((n) => Math.min(n + 8192, 65536))} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-indigo-300 hover:border-indigo-500 cursor-pointer">
                {tr(dict, "proHexLoadMore", "Load +8 KB")}
              </button>
            )}
          </div>
          <pre className="flex-1 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 overflow-auto font-mono text-[11px] leading-5 text-slate-200">
            {hexDump || tr(dict, "proEmptyBody", "(Empty payload)")}
          </pre>
        </div>
      )}

      {tab === "jwt" && (
        <div className="flex-1 overflow-auto p-3 space-y-3">
          {jwts.length === 0 ? (
            <div className="py-10 text-center text-slate-400">{tr(dict, "proNoJwtFound", "No JWT tokens detected in response headers or body.")}</div>
          ) : jwts.map((tok, idx) => (
            <div key={tok.raw} className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-indigo-300">JWT #{idx + 1}</span>
                  <span className="font-mono text-[11px] text-slate-400">{tok.source} · {tok.algorithm}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {tok.expiresInSec !== null && (
                    <span className={`px-2 py-0.5 rounded border font-mono text-[10px] inline-flex items-center gap-1 ${tok.expired ? "border-rose-500/40 bg-rose-950 text-rose-300" : "border-emerald-500/40 bg-emerald-950 text-emerald-300"}`}>
                      {tok.expired ? <AlertTriangle className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                      {tok.expired ? tr(dict, "proJwtExpired", "Expired") : `${tr(dict, "proJwtValid", "Valid")} (${tok.expiresInSec}s)`}
                    </span>
                  )}
                  <button type="button" onClick={() => copyText(`jwt-${idx}`, tok.raw)} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500 cursor-pointer">
                    {copiedKey === `jwt-${idx}` ? tr(dict, "copied", "Copied") : tr(dict, "copyBody", "Copy")}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                <pre className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-sky-300 overflow-auto max-h-40">{JSON.stringify(tok.header, null, 2)}</pre>
                <pre className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-emerald-300 overflow-auto max-h-40">{JSON.stringify(tok.payload, null, 2)}</pre>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "media" && (
        <div className="flex-1 flex flex-col min-h-0 p-3">
          {mediaKind === "html" && (
            <iframe sandbox="" srcDoc={response.body} title={tr(dict, "proHtmlSandboxTitle", "Sandboxed HTML Preview")} className="flex-1 w-full rounded-lg border border-slate-700 bg-white" />
          )}
          {mediaKind === "svg" && (
            <div className="flex-1 flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900/60 p-4 overflow-auto">
              <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(response.body)}`} alt="SVG Preview" className="max-w-full max-h-full object-contain" />
            </div>
          )}
          {mediaKind === "image" && (
            <div className="flex-1 flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900/60 p-4 overflow-auto">
              <img src={response.body.trim().startsWith("data:image/") ? response.body.trim() : response.finalUrl} alt="Image Preview" className="max-w-full max-h-full object-contain" />
            </div>
          )}
          {mediaKind === "none" && (
            <div className="flex-1 flex items-center justify-center text-slate-400">{tr(dict, "proNoMedia", "No HTML, SVG, or image content detected for sandbox preview.")}</div>
          )}
        </div>
      )}

      {tab === "protobuf" && (
        <div className="flex-1 flex flex-col min-h-0 p-3 gap-2">
          <input
            value={protoInput}
            onChange={(e) => setProtoInput(e.target.value)}
            placeholder={tr(dict, "proProtoOverridePh", "Optional hex / base64 wire payload override (defaults to response body)")}
            className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500"
          />
          {protoResult.ok ? (
            <>
              <div className="flex items-center justify-between text-[11px] text-emerald-300 font-mono">
                <span>Frames: {protoResult.frameCount ?? 1}</span>
                <button type="button" onClick={() => copyText("proto", protoResult.json ?? "")} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500 cursor-pointer">
                  {copiedKey === "proto" ? tr(dict, "copied", "Copied") : tr(dict, "copyBody", "Copy")}
                </button>
              </div>
              <pre className="flex-1 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 overflow-auto font-mono text-[11px] text-slate-200">{protoResult.json}</pre>
            </>
          ) : (
            <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-950/40 text-amber-300 font-mono text-[11px]">
              {protoResult.error || tr(dict, "proProtoFail", "Unable to decode payload as Protobuf wire format.")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
