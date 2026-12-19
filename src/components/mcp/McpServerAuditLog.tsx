import { Trash2 } from "lucide-react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import type { McpAuditEntry } from "../../types/mcp";
import { formatMs } from "../../utils/format";

interface McpServerAuditLogProps {
  dict: I18nDict;
  locale: Locale;
  entries: McpAuditEntry[];
  onClear: () => void;
}

function auditBadgeClass(status: string): string {
  switch (status) {
    case "ok":
      return "bg-emerald-950 text-emerald-400 border-emerald-500/40";
    case "denied":
      return "bg-amber-950 text-amber-400 border-amber-500/40";
    case "rate_limited":
      return "bg-amber-950 text-amber-300 border-amber-500/40";
    default:
      return "bg-rose-950 text-rose-400 border-rose-500/40";
  }
}

export function McpServerAuditLog({ dict, locale, entries, onClear }: McpServerAuditLogProps) {
  return (
    <div className="flex flex-col min-h-0 bg-slate-900/40">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <span>{dict.mcpAuditTitle}</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-slate-400">
            {entries.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClear}
          className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-300 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
          <span>{dict.mcpClearAudit}</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
        {entries.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-500">
            {dict.mcpAuditEmpty}
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              className="p-2 rounded-md border border-slate-800 bg-slate-950/70 space-y-1 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold uppercase shrink-0 ${auditBadgeClass(entry.status)}`}
                  >
                    {entry.status}
                  </span>
                  <span className="font-mono text-indigo-300 truncate">{entry.method}</span>
                  {entry.toolName && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-slate-200 truncate">
                      {entry.toolName}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-[10px] font-mono text-slate-500 shrink-0">
                  <span>{formatMs(entry.durationMs, locale)}</span>
                  <span>{formatTimeLocale(entry.timestampMs, locale)}</span>
                </div>
              </div>
              {entry.summary && (
                <div className="text-[11px] text-slate-400 truncate" title={entry.summary}>
                  {entry.summary}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
