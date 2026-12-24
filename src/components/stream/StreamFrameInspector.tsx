import { Check, Copy, FileCode2, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { StreamFrame } from "../../types/api";
import { parseAndFormatJson } from "../../utils/format";
import { assembleAiStream } from "../../utils/sseAiParser";

interface StreamFrameInspectorProps {
  dict: I18nDict;
  locale: Locale;
  protocol: "ws" | "sse";
  frames: StreamFrame[];
  selectedFrame: StreamFrame | null;
}

export function StreamFrameInspector({
  dict,
  locale,
  protocol,
  frames,
  selectedFrame,
}: StreamFrameInspectorProps) {
  const [tab, setTab] = useState<"ai" | "detail">(protocol === "sse" ? "ai" : "detail");
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (selectedFrame) setTab("detail");
  }, [selectedFrame?.id]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const ai = useMemo(() => assembleAiStream(frames), [frames]);
  const formattedSelected = useMemo(() => {
    if (!selectedFrame) return "";
    return parseAndFormatJson(selectedFrame.payload).formatted;
  }, [selectedFrame]);

  const copyContent = async (text: string) => {
    if (!text) return;
    await copyTextToClipboard(text).catch(() => undefined);
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex flex-col min-h-0 bg-slate-900/40">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTab("ai")}
            className={`px-2 py-1 rounded text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
              tab === "ai"
                ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{dict.streamAiOutputTab}</span>
            {ai.chunkCount > 0 && (
              <span className="text-[10px] font-mono px-1 rounded bg-emerald-950 text-emerald-400">
                {ai.chunkCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab("detail")}
            className={`px-2 py-1 rounded text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
              tab === "detail"
                ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>{dict.streamFrameDetailTab}</span>
          </button>
        </div>

        <button
          type="button"
          disabled={tab === "ai" ? !ai.text && !ai.reasoning : !formattedSelected}
          onClick={() =>
            void copyContent(
              tab === "ai"
                ? [ai.reasoning ? `[Reasoning]\n${ai.reasoning}` : "", ai.text].filter(Boolean).join("\n\n")
                : formattedSelected
            )
          }
          className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 text-[11px] inline-flex items-center gap-1 cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? dict.copied : dict.copyCode}</span>
        </button>
      </div>

      {tab === "ai" ? (
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {(ai.model || ai.usageSummary || ai.done) && (
            <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
              {ai.model && (
                <span className="px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-500/30">
                  {ai.model}
                </span>
              )}
              {ai.usageSummary && (
                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                  {ai.usageSummary}
                </span>
              )}
              {ai.done && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-500/30">
                  DONE
                </span>
              )}
            </div>
          )}

          {ai.reasoning && (
            <details className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
              <summary className="cursor-pointer font-medium text-amber-400 select-none">
                {dict.streamAiReasoning}
              </summary>
              <pre className="mt-2 font-mono text-[11px] text-slate-400 whitespace-pre-wrap break-words leading-relaxed">
                {ai.reasoning}
              </pre>
            </details>
          )}

          {ai.text ? (
            <div className="p-3 rounded-lg border border-slate-800 bg-slate-950 text-xs text-slate-100 whitespace-pre-wrap break-words leading-relaxed">
              {ai.text}
            </div>
          ) : (
            <div className="h-40 flex items-center justify-center text-xs text-slate-500 text-center px-4">
              {dict.streamAiEmpty}
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {selectedFrame ? (
            <>
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span>
                  {selectedFrame.direction.toUpperCase()} · {selectedFrame.eventType}
                </span>
                <span>{formatTimeLocale(selectedFrame.timestampMs, locale)}</span>
              </div>
              <pre className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 text-xs font-mono text-slate-200 whitespace-pre-wrap break-all leading-relaxed">
                {formattedSelected || dict.emptyValue}
              </pre>
            </>
          ) : (
            <div className="h-40 flex items-center justify-center text-xs text-slate-500 text-center px-4">
              {dict.streamSelectFrameHint}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
