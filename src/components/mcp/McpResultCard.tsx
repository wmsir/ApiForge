import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { McpClientCallResult } from "../../types/mcp";
import { formatBytes, formatMs, parseAndFormatJson } from "../../utils/format";

const MAX_RESULT_PREVIEW_CHARS = 100_000;

function extractRawResultText(result: McpClientCallResult): string {
  if (result.rawJson && result.rawJson.trim()) {
    return result.rawJson;
  }
  try {
    return JSON.stringify(result.content ?? {}, null, 2);
  } catch {
    return String(result.content ?? "");
  }
}

interface McpResultCardProps {
  dict: I18nDict;
  locale: Locale;
  result: McpClientCallResult | null;
  onNotify: (msg: string) => void;
}

export function McpResultCard({ dict, locale, result, onNotify }: McpResultCardProps) {
  const [copied, setCopied] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setShowFull(false);
  }, [result]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const rawText = useMemo(() => (result ? extractRawResultText(result) : ""), [result]);

  const { displayText, isPreviewClipped } = useMemo(() => {
    if (!rawText) return { displayText: "", isPreviewClipped: false };
    if (!showFull && rawText.length > MAX_RESULT_PREVIEW_CHARS) {
      return {
        displayText: rawText.slice(0, MAX_RESULT_PREVIEW_CHARS),
        isPreviewClipped: true,
      };
    }
    const parsed = parseAndFormatJson(rawText);
    const formatted = parsed.isJson ? parsed.formatted : rawText;
    if (!showFull && formatted.length > MAX_RESULT_PREVIEW_CHARS) {
      return {
        displayText: formatted.slice(0, MAX_RESULT_PREVIEW_CHARS),
        isPreviewClipped: true,
      };
    }
    return { displayText: formatted, isPreviewClipped: false };
  }, [rawText, showFull]);

  if (!result) return null;

  const handleCopy = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      const copyPayload = isPreviewClipped ? rawText : displayText;
      await navigator.clipboard.writeText(copyPayload);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      setCopied(true);
      onNotify(dict.copied);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1500);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/70 overflow-hidden flex flex-col min-h-0">
      <div className="px-2.5 py-1.5 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-300">{dict.mcpResultLabel}</span>
          <span
            className={`px-1.5 py-0.5 rounded font-mono font-semibold border ${
              result.ok
                ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
                : "bg-rose-950 text-rose-400 border-rose-500/40"
            }`}
          >
            {result.ok ? dict.passed : dict.failed}
          </span>
          <span className="font-mono text-slate-400">{formatMs(result.durationMs, locale)}</span>
          {result.truncated && (
            <span className="px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-500/40 font-mono text-[10px]">
              TRUNCATED
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label={dict.copyBody}
          className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-slate-100 inline-flex items-center gap-1 cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? dict.copied : dict.copyBody}</span>
        </button>
      </div>
      {result.error && (
        <div className="px-2.5 py-1.5 bg-rose-950/60 border-b border-rose-500/30 text-xs font-mono text-rose-300">
          {result.error}
        </div>
      )}
      {isPreviewClipped && (
        <div className="px-2.5 py-1.5 bg-amber-950/40 border-b border-amber-500/30 flex items-center justify-between gap-2 text-[11px] text-amber-200">
          <span>
            {dict.bodyLargeGuardHint} ({formatBytes(rawText.length, locale)})
          </span>
          <button
            type="button"
            onClick={() => setShowFull(true)}
            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 font-semibold shrink-0 cursor-pointer"
          >
            {dict.showFullBody}
          </button>
        </div>
      )}
      <pre className="p-2.5 text-xs font-mono text-slate-200 overflow-auto max-h-72 whitespace-pre-wrap break-all leading-relaxed">
        {displayText}
      </pre>
    </div>
  );
}
