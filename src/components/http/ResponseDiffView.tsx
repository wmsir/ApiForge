import { useVirtualizer } from "@tanstack/react-virtual";
import { CheckCircle2, Maximize2, Pin, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { fmt, formatNumberLocale, type I18nDict, type Locale } from "../../i18n";
import { statusBadgeClass } from "../../utils/format";
import { computeLineDiff } from "../../utils/textDiff";

const MAX_DIFF_LINES = 4000;

export interface PinnedBaseline {
  bodyFormatted: string;
  status: number;
  statusText: string;
  finalUrl: string;
  envName: string;
  pinnedAt: string;
}

interface ResponseDiffViewProps {
  dict: I18nDict;
  locale: Locale;
  baseline: PinnedBaseline | null;
  currentFormatted: string;
  currentStatus: number;
  currentEnvName: string;
  onPinBaseline: () => void;
  onClearBaseline: () => void;
}

export function ResponseDiffView({
  dict,
  locale,
  baseline,
  currentFormatted,
  currentStatus,
  currentEnvName,
  onPinBaseline,
  onClearBaseline,
}: ResponseDiffViewProps) {
  const [showAllLines, setShowAllLines] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setShowAllLines(false);
  }, [baseline, currentFormatted]);

  const diff = useMemo(() => {
    if (!baseline) return null;
    return computeLineDiff(baseline.bodyFormatted, currentFormatted);
  }, [baseline, currentFormatted]);

  const visibleLines = useMemo(() => {
    if (!diff) return [];
    return showAllLines || diff.lines.length <= MAX_DIFF_LINES
      ? diff.lines
      : diff.lines.slice(0, MAX_DIFF_LINES);
  }, [diff, showAllLines]);

  const virtualizer = useVirtualizer({
    count: visibleLines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 22,
    overscan: 20,
  });

  if (!baseline || !diff) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-xs text-slate-400 max-w-md leading-relaxed">{dict.diffNoBaseline}</p>
        <button
          type="button"
          onClick={onPinBaseline}
          className="px-3 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Pin className="w-3.5 h-3.5" />
          <span>{dict.pinBaseline}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-3 py-2 border-b border-slate-800/80 flex items-center justify-between gap-2 flex-wrap text-[11px]">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-slate-400">{dict.diffBaselineLabel}:</span>
          <span className={`font-mono px-1.5 py-0.5 rounded border ${statusBadgeClass(baseline.status)}`}>
            {baseline.status}
          </span>
          <span className="font-mono text-slate-300">{baseline.envName}</span>
          <span className="text-slate-500">{dict.diffVs}</span>
          <span className="text-slate-400">{dict.diffCurrentLabel}:</span>
          <span className={`font-mono px-1.5 py-0.5 rounded border ${statusBadgeClass(currentStatus)}`}>
            {currentStatus}
          </span>
          <span className="font-mono text-slate-300">{currentEnvName}</span>
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-500/30">
            +{diff.added} {dict.diffAdded}
          </span>
          <span className="font-mono px-1.5 py-0.5 rounded bg-rose-950 text-rose-400 border border-rose-500/30">
            -{diff.removed} {dict.diffRemoved}
          </span>
          <button
            type="button"
            onClick={onClearBaseline}
            title={dict.clearBaseline}
            aria-label={dict.clearBaseline}
            className="p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {diff.identical ? (
        <div className="flex-1 flex items-center justify-center gap-2 text-xs text-emerald-400 p-6">
          <CheckCircle2 className="w-4 h-4" />
          <span>{dict.diffIdentical}</span>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {!showAllLines && diff.lines.length > MAX_DIFF_LINES && (
            <div className="px-3 py-1.5 border-b border-amber-500/30 bg-amber-950/50 text-amber-300 text-[11px] flex items-center justify-between gap-2">
              <span>
                {fmt(dict.diffLinesShown, {
                  shown: formatNumberLocale(MAX_DIFF_LINES, locale),
                  total: formatNumberLocale(diff.lines.length, locale),
                })}
              </span>
              <button
                type="button"
                onClick={() => setShowAllLines(true)}
                className="px-2 py-0.5 rounded border border-amber-400/50 bg-amber-900/60 hover:bg-amber-800/80 text-amber-100 font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <Maximize2 className="w-3 h-3" />
                <span>{dict.showFullBody}</span>
              </button>
            </div>
          )}
          <div ref={scrollRef} className="flex-1 overflow-auto font-mono text-xs leading-relaxed">
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {virtualizer.getVirtualItems().map((row) => {
                const line = visibleLines[row.index];
                if (!line) return null;
                const rowCls =
                  line.type === "added"
                    ? "bg-emerald-950/60 text-emerald-300"
                    : line.type === "removed"
                      ? "bg-rose-950/60 text-rose-300"
                      : "text-slate-300";
                const sign = line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
                return (
                  <div
                    key={row.key}
                    data-index={row.index}
                    ref={virtualizer.measureElement}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${row.start}px)`,
                    }}
                    className={`flex px-2 py-0.5 ${rowCls}`}
                  >
                    <span className="w-8 shrink-0 text-right pr-2 text-slate-500 select-none">
                      {line.oldLineNum ?? ""}
                    </span>
                    <span className="w-8 shrink-0 text-right pr-2 text-slate-500 select-none">
                      {line.newLineNum ?? ""}
                    </span>
                    <span className="w-4 shrink-0 font-bold select-none">{sign}</span>
                    <span className="whitespace-pre-wrap break-all flex-1">{line.text}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
