import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownLeft, ArrowUpRight, Info } from "lucide-react";
import { useRef } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import type { StreamFrame } from "../../types/api";

interface StreamFrameListProps {
  dict: I18nDict;
  locale: Locale;
  frames: StreamFrame[];
  selectedFrameId: string | null;
  onSelectFrame: (id: string) => void;
}

export function StreamFrameList({
  dict,
  locale,
  frames,
  selectedFrameId,
  onSelectFrame,
}: StreamFrameListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: frames.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 48,
    overscan: 10,
  });

  return (
    <div ref={listRef} className="overflow-y-auto p-3 bg-slate-950/40">
      {frames.length === 0 ? (
        <div className="h-full flex items-center justify-center text-xs text-slate-500">
          {dict.streamEmptyFrames}
        </div>
      ) : (
        <div style={{ height: `${virtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
          {virtualizer.getVirtualItems().map((row) => {
            const frame = frames[row.index];
            if (!frame) return null;
            const isOut = frame.direction === "out";
            const isSys = frame.direction === "sys";
            const isSelected = selectedFrameId === frame.id;
            return (
              <div
                key={frame.id}
                style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${row.start}px)` }}
                className="pb-1.5"
              >
                <button
                  type="button"
                  onClick={() => onSelectFrame(frame.id)}
                  className={`w-full p-2 rounded-lg border flex items-center gap-2 text-xs text-start cursor-pointer ${
                    isSelected
                      ? "border-indigo-500/60 bg-indigo-950/60"
                      : "border-slate-800 bg-slate-900 hover:border-slate-700"
                  }`}
                >
                  <span
                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold flex items-center gap-1 shrink-0 ${
                      isSys ? "bg-slate-800 text-slate-400" : isOut ? "bg-indigo-950 text-indigo-400" : "bg-emerald-950 text-emerald-400"
                    }`}
                  >
                    {isSys ? <Info className="w-3 h-3" /> : isOut ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownLeft className="w-3 h-3" />}
                    {frame.eventType}
                  </span>
                  <span className="font-mono text-slate-200 truncate flex-1">{frame.payload}</span>
                  <span className="font-mono text-[10px] text-slate-500 shrink-0">
                    {formatTimeLocale(frame.timestampMs, locale)}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
