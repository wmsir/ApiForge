import { AlertTriangle, Maximize2 } from "lucide-react";
import { useMemo } from "react";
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
  const sliced = useMemo(() => {
    if (showFull) {
      return { text, truncated: false, totalChars: text.length };
    }
    return truncateForDisplay(text, MAX_DISPLAY_CHARS);
  }, [text, showFull]);

  return (
    <div className="flex-1 flex flex-col min-h-0">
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

      <pre
        className={`flex-1 overflow-auto p-3 text-xs font-mono leading-relaxed whitespace-pre-wrap break-all ${textClassName}`}
      >
        {sliced.text || emptyPlaceholder || dict.emptyValue}
      </pre>
    </div>
  );
}
