import {
  ArrowLeftRight,
  BookmarkPlus,
  Check,
  Code2,
  Copy,
  GitFork,
  OctagonAlert,
  Pencil,
  RotateCcw,
  ShieldBan,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { HttpRequestSpec, HttpResponseData, ProxyTrafficEntry } from "../../types/api";
import { buildCurlClient } from "../../utils/curl";
import { formatBytes, formatMs, parseAndFormatJson } from "../../utils/format";
import { CodeSnippetModal } from "../http/CodeSnippetModal";
import { ProxyComposeRepeatModal } from "./ProxyComposeRepeatModal";
import { ProxyGrpcDecodeCard } from "./ProxyGrpcDecodeCard";
import { ProxySpecialInspectors } from "./ProxySpecialInspectors";

interface ProxyDetailInspectorProps {
  dict: I18nDict;
  locale: Locale;
  entry: ProxyTrafficEntry | null;
  allEntries?: ProxyTrafficEntry[];
  diffPinnedId?: string | null;
  externalComposeTab?: "compose" | "repeat" | null;
  onExternalComposeHandled?: () => void;
  onReplay: (entry: ProxyTrafficEntry) => void;
  onSaveToCollection?: (entry: ProxyTrafficEntry) => void;
  onSaveAsMock?: (req: HttpRequestSpec, resp: HttpResponseData) => void;
  onPinForDiff?: (entry: ProxyTrafficEntry) => void;
  onQuickRule?: (kind: "rewrite" | "breakpoint" | "mirror" | "block", entry: ProxyTrafficEntry) => void;
  onNotify?: (msg: string) => void;
}

function entryToRequestSpec(entry: ProxyTrafficEntry): HttpRequestSpec {
  return {
    id: entry.id,
    name: `${entry.method} ${entry.host || entry.url}`,
    method: entry.method,
    url: entry.url,
    params: [],
    headers: entry.requestHeaders,
    auth: { type: "none" },
    body: entry.requestBodyPreview
      ? { mode: "raw", content: entry.requestBodyPreview, content_type: "application/json" }
      : { mode: "none" },
    assertions: [],
    timeoutMs: 15000,
    followRedirects: true,
  };
}

export function ProxyDetailInspector({
  dict, locale, entry, allEntries, diffPinnedId, externalComposeTab, onExternalComposeHandled,
  onReplay, onSaveToCollection, onSaveAsMock, onPinForDiff, onQuickRule, onNotify,
}: ProxyDetailInspectorProps) {
  const [tab, setTab] = useState<"response" | "request" | "inspect" | "ws" | "overview">("response");
  const [protoSource, setProtoSource] = useState("");
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [composeTab, setComposeTab] = useState<"compose" | "repeat" | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  useEffect(() => {
    if (externalComposeTab && entry) {
      setComposeTab(externalComposeTab);
      onExternalComposeHandled?.();
    }
  }, [externalComposeTab, entry, onExternalComposeHandled]);

  const formattedReqBody = useMemo(
    () => (entry?.requestBodyPreview ? parseAndFormatJson(entry.requestBodyPreview).formatted : ""),
    [entry?.requestBodyPreview]
  );
  const formattedRespBody = useMemo(
    () => (entry?.responseBodyPreview ? parseAndFormatJson(entry.responseBodyPreview).formatted : ""),
    [entry?.responseBodyPreview]
  );

  if (!entry) {
    return (
      <div className="h-full flex items-center justify-center text-xs text-slate-500 p-4">
        {dict.proxySelectHint}
      </div>
    );
  }

  const reqSpec = entryToRequestSpec(entry);
  const handleCopyCurl = async () => {
    await copyTextToClipboard(buildCurlClient(reqSpec, [], true)).catch(() => undefined);
    setCopiedCurl(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedCurl(false), 1500);
  };

  const handleSaveMock = () => {
    if (!onSaveAsMock) return;
    onSaveAsMock(reqSpec, {
      status: entry.status,
      statusText: "OK",
      durationMs: entry.durationMs,
      sizeBytes: entry.sizeBytes,
      contentType: entry.contentType || "application/json",
      finalUrl: entry.url,
      headers: entry.responseHeaders,
      body: entry.responseBodyPreview,
      assertions: [],
      extractedVars: [],
    });
  };

  return (
    <div className="overflow-y-auto p-3 bg-slate-900/40 space-y-3">
      <div className="space-y-2">
        <div className="min-w-0">
          <div className="text-xs font-mono font-semibold text-slate-100 break-all">
            {entry.method} {entry.url}
          </div>
          <div className="text-[11px] font-mono text-slate-400 mt-0.5 flex items-center gap-2 flex-wrap">
            <span>HTTP {entry.status}</span>
            <span>· {formatMs(entry.durationMs, locale)}</span>
            <span>· {formatBytes(entry.sizeBytes, locale)}</span>
            {entry.protocol && <span className="text-indigo-400">· {entry.protocol}</span>}
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => onReplay(entry)}
            className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /><span>{dict.proxyReplay}</span>
          </button>
          <button
            type="button"
            onClick={() => setComposeTab("compose")}
            className="px-2 py-1 rounded-md border border-indigo-500/40 bg-indigo-950/60 text-indigo-200 hover:bg-indigo-500 hover:text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <span>{(dict as Record<string, string>).proxyComposeBtn || "Compose / Repeat"}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowCode(true)}
            className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <Code2 className="w-3 h-3 text-indigo-400" /><span>{dict.generateCode}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopyCurl()}
            className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            {copiedCurl ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copiedCurl ? dict.copied : dict.copyCurl}</span>
          </button>
          {onSaveToCollection && (
            <button
              type="button"
              onClick={() => onSaveToCollection(entry)}
              className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <BookmarkPlus className="w-3 h-3 text-indigo-400" /><span>{dict.saveToCollection}</span>
            </button>
          )}
          {onSaveAsMock && (
            <button
              type="button"
              onClick={handleSaveMock}
              className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-emerald-500/60 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3 h-3 text-emerald-400" /><span>{dict.saveAsMock}</span>
            </button>
          )}
          {onPinForDiff && (
            <button
              type="button"
              onClick={() => onPinForDiff(entry)}
              className={`px-2 py-1 rounded-md border text-xs inline-flex items-center gap-1 cursor-pointer ${
                diffPinnedId === entry.id
                  ? "border-amber-500 bg-amber-950/60 text-amber-300"
                  : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60"
              }`}
            >
              <ArrowLeftRight className="w-3 h-3" />
              <span>{diffPinnedId ? dict.proxyCompareWithPinned : dict.proxyPinForDiff}</span>
            </button>
          )}
        </div>

        {onQuickRule && (
          <div className="flex items-center gap-1.5 flex-wrap pt-1 border-t border-slate-800/70">
            <button type="button" onClick={() => onQuickRule("rewrite", entry)} className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[11px] text-indigo-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
              <Pencil className="w-3 h-3" /><span>+ {dict.proxyTabRewrite}</span>
            </button>
            <button type="button" onClick={() => onQuickRule("breakpoint", entry)} className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[11px] text-amber-300 hover:border-amber-500/60 inline-flex items-center gap-1 cursor-pointer">
              <OctagonAlert className="w-3 h-3" /><span>+ {dict.proxyTabBreakpoint}</span>
            </button>
            <button type="button" onClick={() => onQuickRule("mirror", entry)} className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[11px] text-emerald-300 hover:border-emerald-500/60 inline-flex items-center gap-1 cursor-pointer">
              <GitFork className="w-3 h-3" /><span>+ {dict.proxyTabMirror}</span>
            </button>
            <button type="button" onClick={() => onQuickRule("block", entry)} className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[11px] text-rose-300 hover:border-rose-500/60 inline-flex items-center gap-1 cursor-pointer">
              <ShieldBan className="w-3 h-3" /><span>+ {dict.proxyGwBlock}</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 border-b border-slate-800 pb-1.5 flex-wrap">
        {([
          { id: "response", label: `${dict.proxyTabResponse} (${entry.responseHeaders.length})` },
          { id: "request", label: `${dict.proxyTabRequest} (${entry.requestHeaders.length})` },
          { id: "inspect", label: (dict as Record<string, string>).proxySpecialInspectTab || "GraphQL / gRPC / Hex" },
          ...(entry.wsFrames && entry.wsFrames.length > 0
            ? [{ id: "ws" as const, label: `WS (${entry.wsFrames.length})` }]
            : []),
          { id: "overview", label: dict.proxyOverviewTab },
        ] as const).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
              tab === t.id
                ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "request" && (
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">{dict.proxyRequestHeaders}</div>
            <div className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-0.5 max-h-40 overflow-auto">
              {entry.requestHeaders.length === 0 ? <span className="text-slate-500">{dict.emptyValue}</span> : entry.requestHeaders.map((h, i) => (
                <div key={i}><span className="text-indigo-400">{h.key}:</span> <span className="text-slate-300 break-all">{h.value}</span></div>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">{dict.proxyRequestBody}</div>
            <pre className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all max-h-64 overflow-auto">
              {formattedReqBody || dict.emptyValue}
            </pre>
          </div>
        </div>
      )}

      {tab === "response" && (
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">{dict.proxyResponseHeaders}</div>
            <div className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-0.5 max-h-40 overflow-auto">
              {entry.responseHeaders.length === 0 ? <span className="text-slate-500">{dict.emptyValue}</span> : entry.responseHeaders.map((h, i) => (
                <div key={i}><span className="text-indigo-400">{h.key}:</span> <span className="text-slate-300 break-all">{h.value}</span></div>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">{dict.proxyResponsePreview}</div>
            <pre className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all max-h-64 overflow-auto">
              {formattedRespBody || dict.emptyValue}
            </pre>
          </div>
        </div>
      )}

      {tab === "inspect" && (
        <div className="space-y-3">
          <ProxySpecialInspectors dict={dict} entry={entry} protoSource={protoSource} onProtoSourceChange={setProtoSource} />
          <ProxyGrpcDecodeCard dict={dict} entry={entry} allEntries={allEntries} onNotify={onNotify} />
        </div>
      )}

      {tab === "ws" && (
        <div className="space-y-1.5 max-h-96 overflow-auto font-mono text-[11px]">
          {(entry.wsFrames ?? []).map((f, idx) => (
            <div key={idx} className="p-2 rounded border border-slate-800 bg-slate-950 space-y-0.5">
              <div className="flex items-center gap-2 text-[10px]">
                <span className={f.direction === "client" ? "text-indigo-400 font-semibold" : "text-emerald-400 font-semibold"}>
                  {f.direction === "client" ? "↑ CLIENT" : "↓ SERVER"}
                </span>
                <span className="text-slate-400">{f.opcode}</span>
                <span className="text-slate-500">{f.sizeBytes} B</span>
              </div>
              <pre className="text-slate-200 whitespace-pre-wrap break-all">{f.payload || dict.emptyValue}</pre>
            </div>
          ))}
        </div>
      )}

      {tab === "overview" && (
        <div className="p-3 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1.5 text-slate-300">
          <div><span className="text-slate-500">URL:</span> <span className="break-all">{entry.url}</span></div>
          <div><span className="text-slate-500">Host:</span> {entry.host || "-"}</div>
          <div><span className="text-slate-500">Client/Process:</span> {entry.processName || "-"}</div>
          <div><span className="text-slate-500">Protocol:</span> {entry.protocol || "http"}</div>
          <div><span className="text-slate-500">Status:</span> HTTP {entry.status}</div>
          <div><span className="text-slate-500">Content-Type:</span> {entry.contentType || "-"}</div>
          <div><span className="text-slate-500">Duration:</span> {formatMs(entry.durationMs, locale)}</div>
          <div><span className="text-slate-500">Size:</span> {formatBytes(entry.sizeBytes, locale)}</div>
          <div><span className="text-slate-500">Tags:</span> {(entry.tags ?? []).join(", ") || "-"}</div>
        </div>
      )}

      {showCode && (
        <CodeSnippetModal dict={dict} request={reqSpec} envVariables={[]} onClose={() => setShowCode(false)} />
      )}
      {composeTab && (
        <ProxyComposeRepeatModal
          open={Boolean(composeTab)}
          entry={entry}
          initialTab={composeTab}
          dict={dict}
          onClose={() => setComposeTab(null)}
        />
      )}
    </div>
  );
}
