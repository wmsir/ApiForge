import { BookmarkPlus } from "lucide-react";
import type { I18nDict, Locale } from "../i18n";
import type { HistoryEntry } from "../types/api";
import { formatMs, methodBadgeClass, statusBadgeClass } from "../utils/format";

interface SidebarHistoryListProps {
  dict: I18nDict;
  locale: Locale;
  totalCount: number;
  entries: HistoryEntry[];
  onSelectHistory: (entry: HistoryEntry) => void;
  onSaveHistoryToCollection?: (entry: HistoryEntry) => void;
  onClearHistory: () => void;
}

export function SidebarHistoryList({
  dict,
  locale,
  totalCount,
  entries,
  onSelectHistory,
  onSaveHistoryToCollection,
  onClearHistory,
}: SidebarHistoryListProps) {
  return (
    <div className="space-y-1.5">
      {totalCount > 0 && (
        <button
          type="button"
          onClick={onClearHistory}
          className="w-full py-1 text-[11px] text-slate-400 hover:text-rose-400 border border-slate-800 rounded cursor-pointer"
        >
          {dict.clearHistory}
        </button>
      )}
      {entries.length === 0 ? (
        <p className="text-xs text-slate-500 text-center py-6">{dict.noHistory}</p>
      ) : (
        entries.map((h) => (
          <div
            key={h.id}
            className="group p-2 rounded-lg border border-slate-800 bg-slate-950/60 hover:border-indigo-500/40 space-y-1"
          >
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={() => onSelectHistory(h)}
                className="flex items-center gap-1.5 min-w-0 flex-1 text-start cursor-pointer"
              >
                <span className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(h.method)}`}>
                  {h.method}
                </span>
                <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${statusBadgeClass(h.status)}`}>
                  {h.status} · {formatMs(h.durationMs, locale)}
                </span>
              </button>
              {onSaveHistoryToCollection && (
                <button
                  type="button"
                  onClick={() => onSaveHistoryToCollection(h)}
                  title={dict.saveToCollection}
                  aria-label={dict.saveToCollection}
                  className="p-0.5 text-slate-500 hover:text-indigo-400 opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer shrink-0"
                >
                  <BookmarkPlus className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => onSelectHistory(h)}
              className="w-full text-start text-[11px] font-mono text-slate-300 truncate cursor-pointer block"
            >
              {h.url}
            </button>
          </div>
        ))
      )}
    </div>
  );
}
