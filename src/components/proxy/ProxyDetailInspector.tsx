import { BookmarkPlus, Check, Copy, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { ProxyTrafficEntry } from "../../types/api";
import { buildCurlClient } from "../../utils/curl";
import { formatBytes, formatMs, parseAndFormatJson } from "../../utils/format";

interface ProxyDetailInspectorProps {
  dict: I18nDict;
  locale: Locale;
  entry: ProxyTrafficEntry | null;
  onReplay: (entry: ProxyTrafficEntry) => void;
  onSaveToCollection?: (entry: ProxyTrafficEntry) => void;
}

export function ProxyDetailInspector({
  dict,
  locale,
  entry,
  onReplay,
  onSaveToCollection,
}: ProxyDetailInspectorProps) {
  const [tab, setTab] = useState<"response" | "request">("response");
  const [copiedCurl, setCopiedCurl] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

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

  const handleCopyCurl = async () => {
    const cmd = buildCurlClient(
      {
        id: entry.id,
        name: entry.method,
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
      },
      [],
      true
    );
    await copyTextToClipboard(cmd).catch(() => undefined);
    setCopiedCurl(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedCurl(false), 1500);
  };

  return (
    <div className="overflow-y-auto p-3 bg-slate-900/40 space-y-3">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-mono font-semibold text-slate-100 break-all">
            {entry.method} {entry.url}
          </div>
          <div className="text-[11px] font-mono text-slate-400 mt-0.5">
            HTTP {entry.status} · {formatMs(entry.durationMs, locale)} · {formatBytes(entry.sizeBytes, locale)}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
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
              className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-300 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <BookmarkPlus className="w-3 h-3 text-indigo-400" />
              <span>{dict.saveToCollection}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onReplay(entry)}
            className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{dict.proxyReplay}</span>
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1 border-b border-slate-800 pb-1.5">
        <button
          type="button"
          onClick={() => setTab("response")}
          className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
            tab === "response"
              ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          {dict.proxyTabResponse} ({entry.responseHeaders.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("request")}
          className={`px-2.5 py-1 rounded text-xs font-medium cursor-pointer ${
            tab === "request"
              ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          {dict.proxyTabRequest} ({entry.requestHeaders.length})
        </button>
      </div>

      {tab === "request" ? (
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">{dict.proxyRequestHeaders}</div>
            <div className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-0.5 max-h-40 overflow-auto">
              {entry.requestHeaders.length === 0 ? (
                <span className="text-slate-500">{dict.emptyValue}</span>
              ) : (
                entry.requestHeaders.map((h, i) => (
                  <div key={i}>
                    <span className="text-indigo-400">{h.key}:</span>{" "}
                    <span className="text-slate-300 break-all">{h.value}</span>
                  </div>
                ))
              )}
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">{dict.proxyRequestBody}</div>
            <pre className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all max-h-60 overflow-auto">
              {formattedReqBody || dict.emptyValue}
            </pre>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">{dict.proxyResponseHeaders}</div>
            <div className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-0.5 max-h-40 overflow-auto">
              {entry.responseHeaders.length === 0 ? (
                <span className="text-slate-500">{dict.emptyValue}</span>
              ) : (
                entry.responseHeaders.map((h, i) => (
                  <div key={i}>
                    <span className="text-indigo-400">{h.key}:</span>{" "}
                    <span className="text-slate-300 break-all">{h.value}</span>
                  </div>
                ))
              )}
            </div>
          </div>
          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">{dict.proxyResponsePreview}</div>
            <pre className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all max-h-60 overflow-auto">
              {formattedRespBody || dict.emptyValue}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
