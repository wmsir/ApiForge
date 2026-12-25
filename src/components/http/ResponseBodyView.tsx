import { AlertTriangle, Hash, Maximize2, WrapText } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import { formatBytes, MAX_DISPLAY_CHARS, truncateForDisplay } from "../../utils/format";

interface ResponseBodyViewProps {
  dict: I18nDict;
  locale: Locale;
  text: string;
  showFull: boolean;
  onShowFull: () => void;
  backendTruncated?: boolean;
  emptyPlaceholder?: string;
  textClassName?: string;
}

export function ResponseBodyView({
  dict,
  locale,
  text,
  showFull,
  onShowFull,
  backendTruncated = false,
  emptyPlaceholder,
  textClassName = "text-slate-200",
}: ResponseBodyViewProps) {
  const [wordWrap, setWordWrap] = useState(true);
  const [lineNumbers, setLineNumbers] = useState(false);

  const sliced = useMemo(() => {
    if (showFull) {
      return { text, truncated: false, totalChars: text.length };
    }
    return truncateForDisplay(text, MAX_DISPLAY_CHARS);
  }, [text, showFull]);

  const lines = useMemo(() => {
    if (!lineNumbers) return null;
    const raw = sliced.text || emptyPlaceholder || dict.emptyValue;
    return raw.split("\n").slice(0, 4000);
  }, [lineNumbers, sliced.text, emptyPlaceholder, dict.emptyValue]);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-3 py-1 border-b border-slate-800/70 bg-slate-900/30 flex items-center justify-end gap-1.5 text-[11px]">
        <button
          type="button"
          onClick={() => setWordWrap((v) => !v)}
          className={`px-1.5 py-0.5 rounded border inline-flex items-center gap-1 cursor-pointer ${
            wordWrap ? "border-indigo-500/40 bg-indigo-950/60 text-indigo-300" : "border-slate-800 text-slate-400 hover:text-slate-200"
          }`}
        >
          <WrapText className="w-3 h-3" />
          <span>{dict.wordWrap}</span>
        </button>
        <button
          type="button"
          onClick={() => setLineNumbers((v) => !v)}
          className={`px-1.5 py-0.5 rounded border inline-flex items-center gap-1 cursor-pointer ${
            lineNumbers ? "border-indigo-500/40 bg-indigo-950/60 text-indigo-300" : "border-slate-800 text-slate-400 hover:text-slate-200"
          }`}
        >
          <Hash className="w-3 h-3" />
          <span>{dict.lineNumbers}</span>
        </button>
      </div>

      {backendTruncated && (
        <div className="px-3 py-1.5 border-b border-rose-500/30 bg-rose-950/50 text-rose-300 text-[11px] flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{dict.bodyStreamTruncated}</span>
        </div>
      )}

      {sliced.truncated && (
        <div className="px-3 py-1.5 border-b border-amber-500/30 bg-amber-950/50 text-amber-300 text-[11px] flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              {dict.bodyLargeGuardHint} ({formatBytes(sliced.totalChars, locale)})
            </span>
          </div>
          <button
            type="button"
            onClick={onShowFull}
            className="px-2 py-0.5 rounded border border-amber-400/50 bg-amber-900/60 hover:bg-amber-800/80 text-amber-100 font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" />
            <span>{dict.showFullBody}</span>
          </button>
        </div>
      )}

      {lineNumbers && lines ? (
        <div className="flex-1 overflow-auto p-3 text-xs font-mono leading-relaxed">
          {lines.map((line, i) => (
            <div key={i} className="flex gap-3">
              <span className="w-10 text-end text-slate-500 select-none shrink-0">{i + 1}</span>
              <span className={`flex-1 min-w-0 ${wordWrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"} ${textClassName}`}>
                {line || " "}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <pre
          className={`flex-1 overflow-auto p-3 text-xs font-mono leading-relaxed ${
            wordWrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"
          } ${textClassName}`}
        >
          {sliced.text || emptyPlaceholder || dict.emptyValue}
        </pre>
      )}
    </div>
  );
}
