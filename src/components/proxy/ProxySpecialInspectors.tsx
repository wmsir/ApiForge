import {
  Binary, Check, Code2, Copy, Cpu, FileCode2, Film, Image as ImageIcon, Music, Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { ProxyTrafficEntry } from "../../types/api";
import { parseAndFormatJson } from "../../utils/format";
import { decodeProtobufWireToJson } from "../../utils/protobufDecode";

export interface ProxySpecialInspectorsProps {
  dict: I18nDict;
  entry: ProxyTrafficEntry;
  protoSource?: string;
  onProtoSourceChange?: (s: string) => void;
}

type InspectorMode = "graphql" | "grpc" | "hex" | "media";
interface HexRow { offset: string; hexA: string; hexB: string; ascii: string; }
interface ParsedGql { opType: string; opName: string; query: string; variables: string; respData: string; respErrors: string; }

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function headerVal(entry: ProxyTrafficEntry, name: string): string {
  const low = name.toLowerCase();
  return [...entry.responseHeaders, ...entry.requestHeaders].find((x) => x.key.toLowerCase() === low)?.value ?? "";
}

function resolveMime(entry: ProxyTrafficEntry): string {
  return (entry.contentType || headerVal(entry, "content-type")).split(";")[0]?.trim().toLowerCase() || "";
}

function parseGraphqlEntry(entry: ProxyTrafficEntry): ParsedGql | null {
  const reqRaw = entry.requestBodyPreview?.trim() || "";
  if (!reqRaw) return null;
  try {
    const obj: unknown = JSON.parse(reqRaw);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    const rec = obj as Record<string, unknown>;
    if (typeof rec.query !== "string" || !rec.query.trim()) return null;
    const query = rec.query.trim();
    const opMatch = /^\s*(query|mutation|subscription)\b\s*([A-Za-z_][A-Za-z0-9_]*)?/i.exec(query);
    const opType = (opMatch?.[1] || "query").toUpperCase();
    const opName = (typeof rec.operationName === "string" && rec.operationName.trim()) || opMatch?.[2] || "Anonymous";
    const variables = rec.variables !== undefined ? JSON.stringify(rec.variables, null, 2) : "{}";
    let respData = "";
    let respErrors = "";
    if (entry.responseBodyPreview?.trim()) {
      try {
        const r = JSON.parse(entry.responseBodyPreview) as Record<string, unknown>;
        if (r && typeof r === "object" && !Array.isArray(r)) {
          if ("data" in r) respData = JSON.stringify(r.data, null, 2);
          if ("errors" in r && r.errors) respErrors = JSON.stringify(r.errors, null, 2);
        }
        if (!respData && !respErrors) respData = JSON.stringify(r, null, 2);
      } catch { respData = entry.responseBodyPreview; }
    }
    return { opType, opName, query, variables, respData, respErrors };
  } catch { return null; }
}

function parseProtoFieldMap(protoSrc: string): Map<string, string> {
  const map = new Map<string, string>();
  const cleaned = protoSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const re = /\b(?:repeated\s+|optional\s+)?(?:map\s*<[^>]+>|[A-Za-z0-9_.]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)/g;
  for (let m = re.exec(cleaned); m; m = re.exec(cleaned)) {
    if (m[1] && m[2] && !map.has(m[2])) map.set(m[2], m[1]);
  }
  return map;
}

function annotateProtoJson(jsonText: string, fieldMap: Map<string, string>): string {
  if (fieldMap.size === 0) return jsonText;
  try {
    const walk = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
          const fname = fieldMap.get(k);
          out[fname ? `${k} (${fname})` : k] = walk(val);
        }
        return out;
      }
      return v;
    };
    return JSON.stringify(walk(JSON.parse(jsonText)), null, 2);
  } catch { return jsonText; }
}

function buildHexRows(text: string, maxBytes = 4096): { rows: HexRow[]; plain: string; totalBytes: number } {
  if (!text) return { rows: [], plain: "", totalBytes: 0 };
  const all = new TextEncoder().encode(text);
  const bytes = all.slice(0, maxBytes);
  const rows: HexRow[] = [];
  const lines: string[] = [];
  for (let off = 0; off < bytes.length; off += 16) {
    const offset = off.toString(16).padStart(8, "0");
    const hexParts: string[] = [];
    let ascii = "";
    for (let i = 0; i < 16; i++) {
      const b = off + i < bytes.length ? bytes[off + i] : undefined;
      hexParts.push(b !== undefined ? b.toString(16).padStart(2, "0") : "  ");
      if (b !== undefined) ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
    }
    const [hexA, hexB] = [hexParts.slice(0, 8).join(" "), hexParts.slice(8).join(" ")];
    rows.push({ offset, hexA, hexB, ascii });
    lines.push(`${offset}  ${hexA}  ${hexB}  |${ascii}|`);
  }
  return { rows, plain: lines.join("\n"), totalBytes: all.length };
}

function toSafeMediaDataUri(mime: string, body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  if (/^data:(?:image|audio|video|application\/pdf)[/;]/i.test(trimmed)) return trimmed;
  if (mime === "image/svg+xml") {
    try { return `data:image/svg+xml;base64,${btoa(Array.from(new TextEncoder().encode(trimmed), (b) => String.fromCharCode(b)).join(""))}`; }
    catch { return null; }
  }
  const cleanB64 = trimmed.replace(/\s+/g, "");
  if (cleanB64.length >= 16 && /^[A-Za-z0-9+/]+={0,2}$/.test(cleanB64)) return `data:${mime};base64,${cleanB64}`;
  try {
    let bin = "";
    for (let i = 0; i < Math.min(body.length, 262144); i++) bin += String.fromCharCode(body.charCodeAt(i) & 0xff);
    return `data:${mime};base64,${btoa(bin)}`;
  } catch { return null; }
}

function CodeBox({ title, titleCls, body, bodyCls, right }: {
  title: string; titleCls?: string; body: string; bodyCls: string; right?: React.ReactNode;
}) {
  return (
    <div className="rounded border border-slate-800 bg-slate-950 overflow-hidden">
      <div className={`px-2 py-1 border-b border-slate-800 text-[10px] font-semibold flex items-center justify-between ${titleCls || "text-slate-400"}`}>
        <span>{title}</span>{right}
      </div>
      <pre className={`p-2 font-mono text-[11px] overflow-auto max-h-44 whitespace-pre-wrap break-all ${bodyCls}`}>{body}</pre>
    </div>
  );
}

export function ProxySpecialInspectors({ dict, entry, protoSource, onProtoSourceChange }: ProxySpecialInspectorsProps) {
  const mime = useMemo(() => resolveMime(entry), [entry]);
  const gql = useMemo(() => parseGraphqlEntry(entry), [entry]);
  const isGrpc = useMemo(
    () => mime.includes("grpc") || mime.includes("protobuf") || (entry.protocol || "").toLowerCase().includes("grpc"),
    [mime, entry.protocol]
  );
  const mediaKind = useMemo<"image" | "audio" | "video" | "pdf" | null>(
    () => (mime.startsWith("image/") ? "image" : mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : mime === "application/pdf" ? "pdf" : null),
    [mime]
  );

  const [mode, setMode] = useState<InspectorMode>(() => (gql ? "graphql" : isGrpc ? "grpc" : mediaKind ? "media" : "hex"));
  const [payloadSide, setPayloadSide] = useState<"response" | "request">("response");
  const [localProto, setLocalProto] = useState(protoSource ?? "");
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { setMode(gql ? "graphql" : isGrpc ? "grpc" : mediaKind ? "media" : "hex"); }, [entry.id, gql, isGrpc, mediaKind]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const effectiveProto = protoSource !== undefined ? protoSource : localProto;
  const setProto = (next: string) => { if (onProtoSourceChange) onProtoSourceChange(next); else setLocalProto(next); };
  const activePayload = payloadSide === "response" ? entry.responseBodyPreview : entry.requestBodyPreview;

  const protoResult = useMemo(() => {
    if (mode !== "grpc") return null;
    const raw = activePayload || (payloadSide === "response" ? entry.requestBodyPreview : entry.responseBodyPreview) || "";
    if (!raw) return { ok: false, text: dict.emptyValue, frames: 0 };
    const decoded = decodeProtobufWireToJson(raw);
    if (!decoded.ok) return { ok: false, text: decoded.error || dict.emptyValue, frames: 0 };
    return { ok: true, text: annotateProtoJson(decoded.json || "{}", parseProtoFieldMap(effectiveProto)), frames: decoded.frameCount ?? 1 };
  }, [mode, activePayload, payloadSide, entry.requestBodyPreview, entry.responseBodyPreview, effectiveProto, dict.emptyValue]);

  const hexData = useMemo(() => (mode === "hex" ? buildHexRows(activePayload || "") : { rows: [], plain: "", totalBytes: 0 }), [mode, activePayload]);
  const mediaUri = useMemo(() => (mode === "media" && mediaKind ? toSafeMediaDataUri(mime, entry.responseBodyPreview || "") : null), [mode, mediaKind, mime, entry.responseBodyPreview]);

  const handleCopy = (text: string) => {
    if (!text) return;
    void copyTextToClipboard(text).then(() => {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1400);
    }).catch(() => undefined);
  };

  const grpcStatus = headerVal(entry, "grpc-status");
  const grpcMsg = headerVal(entry, "grpc-message");
  const mediaIcon = mediaKind === "audio" ? Music : mediaKind === "video" ? Film : ImageIcon;
  const tabs: { id: InspectorMode; label: string; badge?: string; icon: typeof Code2 }[] = [
    { id: "graphql", label: tr(dict, "proxySpecGql", "GraphQL"), badge: gql ? gql.opType : undefined, icon: Code2 },
    { id: "grpc", label: tr(dict, "proxySpecGrpc", "gRPC / Protobuf"), badge: isGrpc ? "BIN" : undefined, icon: Cpu },
    { id: "hex", label: tr(dict, "proxySpecHex", "Hex Dump"), icon: Binary },
    { id: "media", label: tr(dict, "proxySpecMedia", "Media / PDF"), badge: mediaKind ? mediaKind.toUpperCase() : undefined, icon: mediaIcon },
  ];

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/70 overflow-hidden text-xs">
      <div className="px-2.5 py-1.5 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1 flex-wrap">
          {tabs.map((t) => {
            const Icon = t.icon;
            return (
              <button key={t.id} type="button" onClick={() => setMode(t.id)} className={`px-2 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer border ${mode === t.id ? "bg-indigo-950 text-indigo-300 border-indigo-500/40" : "border-transparent text-slate-400 hover:text-slate-100"}`}>
                <Icon className="w-3 h-3" /><span>{t.label}</span>
                {t.badge && <span className="px-1 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30 font-mono text-[9px]">{t.badge}</span>}
              </button>
            );
          })}
        </div>
        {(mode === "grpc" || mode === "hex") && (
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded border border-slate-800 text-[10px]">
            {(["response", "request"] as const).map((side) => (
              <button key={side} type="button" onClick={() => setPayloadSide(side)} className={`px-2 py-0.5 rounded font-medium cursor-pointer ${payloadSide === side ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                {side === "response" ? dict.proxyTabResponse : dict.proxyTabRequest}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="p-2.5 space-y-2.5">
        {mode === "graphql" && (gql ? (
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap font-mono text-[11px]">
              <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 font-semibold">{gql.opType}</span>
              <span className="text-slate-200 font-semibold">{gql.opName}</span>
              {gql.respErrors && <span className="px-1.5 py-0.5 rounded border border-rose-500/40 bg-rose-950 text-rose-300 text-[10px]">ERRORS</span>}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <CodeBox title={tr(dict, "proxyGqlQuery", "Query Document")} body={gql.query} bodyCls="text-sky-300" right={<button type="button" onClick={() => handleCopy(gql.query)} className="text-indigo-400 hover:underline inline-flex items-center gap-0.5 cursor-pointer">{copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{dict.copyCode}</span></button>} />
              <CodeBox title={tr(dict, "proxyGqlVars", "Variables")} body={gql.variables} bodyCls="text-amber-200" />
              <CodeBox title={tr(dict, "proxyGqlData", "Response data")} titleCls="text-emerald-400" body={gql.respData || dict.emptyValue} bodyCls="text-emerald-300" />
              <CodeBox title={tr(dict, "proxyGqlErrors", "Response errors")} titleCls="text-rose-400" body={gql.respErrors || tr(dict, "proxyGqlNoErrors", "No GraphQL errors")} bodyCls="text-rose-300" />
            </div>
          </div>
        ) : (
          <div className="p-4 rounded border border-dashed border-slate-800 text-center text-slate-500">
            {tr(dict, "proxyGqlNotDetected", "No GraphQL JSON operation detected in request body.")}
            {entry.responseBodyPreview && <pre className="mt-2 p-2 text-left rounded bg-slate-950 border border-slate-800 font-mono text-[10px] text-slate-300 max-h-36 overflow-auto">{parseAndFormatJson(entry.responseBodyPreview).formatted}</pre>}
          </div>
        ))}

        {mode === "grpc" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 font-mono text-[10px]">
                <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300">{mime || "binary"}</span>
                {grpcStatus && <span className={`px-1.5 py-0.5 rounded border ${grpcStatus === "0" ? "bg-emerald-950 text-emerald-300 border-emerald-500/40" : "bg-rose-950 text-rose-300 border-rose-500/40"}`}>grpc-status: {grpcStatus}</span>}
                {grpcMsg && <span className="text-slate-400 truncate max-w-44">{grpcMsg}</span>}
                {protoResult?.ok && <span className="px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-500/40">{protoResult.frames} frame(s)</span>}
              </div>
              <div className="flex items-center gap-1.5">
                <input ref={fileRef} type="file" accept=".proto,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setProto); e.target.value = ""; }} />
                <button type="button" onClick={() => fileRef.current?.click()} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 text-[11px] cursor-pointer"><Upload className="w-3 h-3" /><span>{tr(dict, "proxyProtoLoad", "Load .proto")}</span></button>
                <button type="button" onClick={() => handleCopy(protoResult?.text || "")} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-indigo-300 hover:border-indigo-500/60 inline-flex items-center gap-1 text-[11px] cursor-pointer">{copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{dict.copyCode}</span></button>
              </div>
            </div>
            <label className="block space-y-1">
              <span className="text-[10px] text-slate-400 inline-flex items-center gap-1"><FileCode2 className="w-3 h-3 text-indigo-400" /><span>{tr(dict, "proxyProtoSchemaPh", "Optional .proto schema (maps field numbers to names)")}</span></span>
              <textarea rows={3} value={effectiveProto} onChange={(e) => setProto(e.target.value)} placeholder="message User { int64 id = 1; string name = 2; }" className="w-full p-2 font-mono text-[11px] rounded border border-slate-800 bg-slate-950 text-slate-200 outline-none focus:border-indigo-500 resize-y" />
            </label>
            <pre className={`p-2.5 rounded border font-mono text-[11px] overflow-auto max-h-56 whitespace-pre-wrap break-all ${protoResult?.ok ? "border-slate-800 bg-slate-950 text-sky-300" : "border-amber-500/40 bg-amber-950/30 text-amber-200"}`}>{protoResult?.text || dict.emptyValue}</pre>
          </div>
        )}

        {mode === "hex" && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
              <span>{hexData.totalBytes} bytes{hexData.totalBytes > 4096 ? " (first 4096 shown)" : ""}</span>
              <button type="button" disabled={!hexData.plain} onClick={() => handleCopy(hexData.plain)} className="text-indigo-400 hover:underline disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">{copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copied ? dict.copied : dict.copyCode}</span></button>
            </div>
            {hexData.rows.length === 0 ? <div className="p-4 rounded border border-dashed border-slate-800 text-center text-slate-500">{dict.emptyValue}</div> : (
              <div className="rounded border border-slate-800 bg-slate-950 overflow-auto max-h-64 p-2 font-mono text-[11px] leading-5">
                {hexData.rows.map((r) => (
                  <div key={r.offset} className="flex items-center gap-3 whitespace-pre hover:bg-slate-900/80 px-1 rounded">
                    <span className="text-indigo-400 select-none">{r.offset}</span>
                    <span className="text-emerald-300">{r.hexA}  {r.hexB}</span>
                    <span className="text-amber-300/90 border-l border-slate-800 pl-2">{r.ascii}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {mode === "media" && (mediaKind && mediaUri ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
              <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-emerald-300">{mime}</span>
              <span>{entry.sizeBytes} bytes</span>
            </div>
            {mediaKind === "image" && <div className="p-2 rounded border border-slate-800 bg-slate-900/60 flex items-center justify-center max-h-72 overflow-auto"><img src={mediaUri} alt={entry.url} className="max-h-64 max-w-full object-contain rounded" /></div>}
            {mediaKind === "audio" && <audio controls src={mediaUri} className="w-full" />}
            {mediaKind === "video" && <video controls src={mediaUri} className="w-full max-h-72 rounded bg-black border border-slate-800" />}
            {mediaKind === "pdf" && <object data={mediaUri} type="application/pdf" className="w-full h-72 rounded border border-slate-800 bg-white"><div className="p-4 text-center text-slate-400">{tr(dict, "proxyMediaPdfFallback", "Inline PDF preview is unavailable for this payload.")}</div></object>}
          </div>
        ) : (
          <div className="p-4 rounded border border-dashed border-slate-800 text-center text-slate-500">
            {tr(dict, "proxyMediaNone", "Response Content-Type is not an inline image, audio, video, or PDF asset.")}
            {mime && <div className="mt-1 font-mono text-[10px] text-slate-400">{mime}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}
