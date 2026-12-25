import { CheckCircle2, ChevronDown, ChevronRight, Search, Terminal, Trash2, X, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict, Locale } from "../i18n";
import type { ConsoleLogEntry } from "../types/api";
import { formatBytes, formatMs, methodBadgeClass, statusBadgeClass } from "../utils/format";

interface ConsoleDrawerProps {
  dict: I18nDict;
  locale: Locale;
  entries: ConsoleLogEntry[];
  onClear: () => void;
  onClose: () => void;
}

export function ConsoleDrawer({ dict, locale, entries, onClear, onClose }: ConsoleDrawerProps) {
  const [filter, setFilter] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return entries.filter((e) => {
      if (errorsOnly && !e.error && (e.status === null || e.status < 400)) return false;
      if (!q) return true;
      return (
        e.url.toLowerCase().includes(q) ||
        e.method.toLowerCase().includes(q) ||
        String(e.status ?? "").includes(q) ||
        e.scriptLogs.some((l) => l.message.toLowerCase().includes(q))
      );
    });
  }, [entries, filter, errorsOnly]);

  return (
    <section
      aria-label={dict.statusBarConsole}
      className="h-64 shrink-0 border-t border-slate-700 bg-slate-950 flex flex-col min-h-0"
    >
      <div className="px-3 py-1.5 border-b border-slate-800 bg-slate-900 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs">
          <Terminal className="w-3.5 h-3.5 text-indigo-400" />
          <span className="font-semibold text-slate-100">{dict.consoleDrawerTitle}</span>
          <span className="text-[11px] font-mono text-slate-500">({visible.length})</span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 px-2 py-0.5 rounded border border-slate-700 bg-slate-950">
            <Search className="w-3 h-3 text-slate-500" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={dict.consoleFilterPlaceholder}
              className="bg-transparent text-xs text-slate-200 outline-none w-36"
            />
          </div>
          <label className="flex items-center gap-1 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={errorsOnly}
              onChange={(e) => setErrorsOnly(e.target.checked)}
              className="accent-rose-500"
            />
            <span>{dict.consoleErrorsOnly}</span>
          </label>
          <button
            type="button"
            onClick={onClear}
            className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-400 inline-flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>{dict.clearHistory}</span>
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

      <div className="flex-1 overflow-y-auto divide-y divide-slate-800/80 font-mono text-xs">
        {visible.length === 0 ? (
          <div className="p-6 text-center font-sans text-xs text-slate-500">{dict.consoleEmpty}</div>
        ) : (
          visible.map((e) => {
            const expanded = expandedId === e.id;
            const passedTests = e.scriptTests.filter((t) => t.passed).length;
            return (
              <div key={e.id} className="bg-slate-950/60">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : e.id)}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-start hover:bg-slate-900/80 cursor-pointer"
                >
                  {expanded ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  )}
                  <span className="text-[10px] text-slate-500 shrink-0">
                    {new Date(e.timestampMs).toLocaleTimeString()}
                  </span>
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(e.method)}`}>
                    {e.method}
                  </span>
                  <span className="truncate flex-1 text-slate-200">{e.finalUrl || e.url}</span>
                  {e.scriptTests.length > 0 && (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${passedTests === e.scriptTests.length ? "bg-emerald-950 text-emerald-300" : "bg-rose-950 text-rose-300"}`}>
                      Tests {passedTests}/{e.scriptTests.length}
                    </span>
                  )}
                  {e.status !== null ? (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${statusBadgeClass(e.status)}`}>
                      {e.status}
                    </span>
                  ) : (
                    <span className="text-[10px] px-1.5 py-0.5 rounded border border-rose-500/40 bg-rose-950 text-rose-300 shrink-0">
                      ERR
                    </span>
                  )}
                  <span className="text-[10px] text-slate-400 shrink-0">
                    {formatMs(e.durationMs, locale)} · {formatBytes(e.sizeBytes, locale)}
                  </span>
                </button>

                {expanded && (
                  <div className="px-6 py-2.5 bg-slate-900/60 border-t border-slate-800/70 space-y-2 text-[11px]">
                    {e.error && <div className="text-rose-400">Error: {e.error}</div>}
                    {e.scriptLogs.length > 0 && (
                      <div className="space-y-0.5">
                        <div className="font-sans font-semibold text-indigo-300">{dict.scriptLogsTitle}</div>
                        {e.scriptLogs.map((l, idx) => (
                          <div key={idx} className={l.level === "error" ? "text-rose-400" : l.level === "warn" ? "text-amber-300" : "text-slate-300"}>
                            [{l.phase}:{l.level}] {l.message}
                          </div>
                        ))}
                      </div>
                    )}
                    {e.scriptTests.length > 0 && (
                      <div className="space-y-0.5">
                        <div className="font-sans font-semibold text-emerald-300">{dict.scriptTestsTitle}</div>
                        {e.scriptTests.map((t, idx) => (
                          <div key={idx} className="flex items-center gap-1.5">
                            {t.passed ? <CheckCircle2 className="w-3 h-3 text-emerald-400" /> : <XCircle className="w-3 h-3 text-rose-400" />}
                            <span className={t.passed ? "text-emerald-300" : "text-rose-300"}>{t.name}</span>
                            {t.error && <span className="text-rose-400">— {t.error}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <div className="font-sans font-semibold text-slate-400 mb-1">
                          {dict.wireSentHeaders} ({e.sentHeaders.length})
                        </div>
                        {e.sentHeaders.map((h, i) => (
                          <div key={i} className="truncate text-slate-300">
                            <span className="text-indigo-400">{h.key}:</span> {h.value}
                          </div>
                        ))}
                      </div>
                      <div>
                        <div className="font-sans font-semibold text-slate-400 mb-1">
                          {dict.respHeaders} ({e.responseHeaders.length})
                        </div>
                        {e.responseHeaders.slice(0, 12).map((h, i) => (
                          <div key={i} className="truncate text-slate-300">
                            <span className="text-emerald-400">{h.key}:</span> {h.value}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
