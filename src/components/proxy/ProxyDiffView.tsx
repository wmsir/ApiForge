import { ArrowLeftRight, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { ProxyTrafficEntry } from "../../types/api";
import { formatBytes, formatMs, parseAndFormatJson } from "../../utils/format";
import { computeLineDiff } from "../../utils/textDiff";

interface ProxyDiffViewProps {
  dict: I18nDict;
  locale: Locale;
  left: ProxyTrafficEntry;
  right: ProxyTrafficEntry;
  onSwap: () => void;
  onClose: () => void;
}

export function ProxyDiffView({ dict, locale, left, right, onSwap, onClose }: ProxyDiffViewProps) {
  const [section, setSection] = useState<"response" | "request" | "headers">("response");

  const diff = useMemo(() => {
    if (section === "response") {
      const a = parseAndFormatJson(left.responseBodyPreview || "").formatted;
      const b = parseAndFormatJson(right.responseBodyPreview || "").formatted;
      return computeLineDiff(a, b);
    }
    if (section === "request") {
      const a = parseAndFormatJson(left.requestBodyPreview || "").formatted;
      const b = parseAndFormatJson(right.requestBodyPreview || "").formatted;
      return computeLineDiff(a, b);
    }
    const fmtHdrs = (e: ProxyTrafficEntry) =>
      [
        `# Request Headers`,
        ...e.requestHeaders.map((h) => `${h.key}: ${h.value}`),
        ``,
        `# Response Headers`,
        ...e.responseHeaders.map((h) => `${h.key}: ${h.value}`),
      ].join("\n");
    return computeLineDiff(fmtHdrs(left), fmtHdrs(right));
  }, [left, right, section]);

  return (
    <div className="flex flex-col min-h-0 h-full bg-slate-900/40">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-300">
          <ArrowLeftRight className="w-3.5 h-3.5" />
          <span>{dict.proxyDiffTitle}</span>
          <span className="text-[11px] font-mono text-emerald-400">+{diff.added}</span>
          <span className="text-[11px] font-mono text-rose-400">-{diff.removed}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {(["response", "request", "headers"] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setSection(s)}
              className={`px-2 py-0.5 rounded text-[11px] cursor-pointer border ${
                section === s
                  ? "bg-indigo-950 text-indigo-300 border-indigo-500/40"
                  : "text-slate-400 border-slate-800 hover:text-slate-100"
              }`}
            >
              {s === "response" ? dict.proxyTabResponse : s === "request" ? dict.proxyTabRequest : dict.tabHeaders}
            </button>
          ))}
          <button
            type="button"
            onClick={onSwap}
            className="px-2 py-0.5 rounded text-[11px] border border-slate-700 text-slate-300 hover:border-indigo-500/60 cursor-pointer"
          >
            A ⇄ B
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.close}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 px-3 py-2 border-b border-slate-800 bg-slate-950/60 text-[11px] font-mono">
        <div className="min-w-0">
          <div className="text-rose-400 font-semibold truncate">
            A: {left.method} {left.url}
          </div>
          <div className="text-slate-400">
            HTTP {left.status} · {formatMs(left.durationMs, locale)} · {formatBytes(left.sizeBytes, locale)}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-emerald-400 font-semibold truncate">
            B: {right.method} {right.url}
          </div>
          <div className="text-slate-400">
            HTTP {right.status} · {formatMs(right.durationMs, locale)} · {formatBytes(right.sizeBytes, locale)}
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-2 font-mono text-[11px]">
        {diff.identical ? (
          <div className="py-10 text-center text-slate-400">{dict.diffIdentical}</div>
        ) : (
          <div className="rounded border border-slate-800 bg-slate-950 overflow-hidden">
            {diff.lines.map((line, i) => (
              <div
                key={i}
                className={`px-2 py-0.5 flex gap-2 whitespace-pre-wrap break-all ${
                  line.type === "added"
                    ? "bg-emerald-950/60 text-emerald-300"
                    : line.type === "removed"
                      ? "bg-rose-950/60 text-rose-300"
                      : "text-slate-300"
                }`}
              >
                <span className="w-4 shrink-0 select-none opacity-70">
                  {line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}
                </span>
                <span className="flex-1">{line.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
