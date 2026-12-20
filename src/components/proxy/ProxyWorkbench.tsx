import { useVirtualizer } from "@tanstack/react-virtual";
import { Play, RotateCcw, Search, Square, Trash2 } from "lucide-react";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import {
  extractErrorMessage,
  proxyClearEntries,
  proxyListEntries,
  proxyStart,
  proxyStop,
} from "../../services/tauriBridge";
import type { ProxyStatus, ProxyTrafficEntry } from "../../types/api";
import { formatBytes, formatMs, methodBadgeClass, statusBadgeClass } from "../../utils/format";
import { ProGateBanner } from "../ProGateBanner";

interface ProxyWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  isPro: boolean;
  status: ProxyStatus;
  entries: ProxyTrafficEntry[];
  onStatusChange: (status: ProxyStatus) => void;
  onEntriesChange: (entries: ProxyTrafficEntry[]) => void;
  onReplay: (entry: ProxyTrafficEntry) => void;
  onUnlockPro: (notice?: string) => void;
  onNotify: (msg: string) => void;
}

export function ProxyWorkbench({
  dict,
  locale,
  isPro,
  status,
  entries,
  onStatusChange,
  onEntriesChange,
  onReplay,
  onUnlockPro,
  onNotify,
}: ProxyWorkbenchProps) {
  const [port, setPort] = useState(status.port || 8899);
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.url.toLowerCase().includes(q) ||
        e.method.toLowerCase().includes(q) ||
        String(e.status).includes(q)
    );
  }, [entries, deferredFilter]);

  const selected = useMemo(
    () => entries.find((e) => e.id === selectedId) ?? filtered[0] ?? null,
    [entries, filtered, selectedId]
  );

  const listRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 40,
    overscan: 12,
  });

  const handleToggle = async () => {
    if (!status.running && !isPro) {
      onNotify(dict.proActionPrompt);
      onUnlockPro(dict.proActionPrompt);
      return;
    }
    try {
      if (status.running) {
        onStatusChange(await proxyStop());
      } else {
        const next = await proxyStart(port);
        onStatusChange(next);
        onEntriesChange(await proxyListEntries());
      }
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleClear = async () => {
    try {
      const next = await proxyClearEntries();
      onStatusChange(next);
      onEntriesChange([]);
      setSelectedId(null);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      {!isPro && <ProGateBanner dict={dict} onUnlock={onUnlockPro} />}

      <div className="p-3 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-200">{dict.proxyTitle}</span>
          <label className="text-xs text-slate-400 flex items-center gap-1.5">
            <span>{dict.proxyPort}</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={port}
              disabled={status.running}
              onChange={(e) => setPort(Number(e.target.value) || 8899)}
              className="w-20 px-2 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
            />
          </label>
          <button
            type="button"
            onClick={handleToggle}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold text-white flex items-center gap-1 cursor-pointer ${
              status.running ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"
            }`}
          >
            {status.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{status.running ? dict.stopProxy : dict.startProxy}</span>
          </button>
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
              status.running
                ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
                : "bg-slate-800 text-slate-400 border-slate-700"
            }`}
          >
            {status.running ? `${dict.proxyRunning} :${status.port}` : dict.proxyStopped}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950">
            <Search className="w-3.5 h-3.5 text-slate-500" />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={dict.proxyFilter}
              className="bg-transparent text-xs text-slate-100 outline-none w-48"
            />
          </div>
          <button
            type="button"
            onClick={handleClear}
            className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-xs text-slate-300 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{dict.proxyClear}</span>
          </button>
        </div>
      </div>

      <div className="px-3 py-1.5 bg-slate-950/60 border-b border-slate-800 text-[11px] font-mono text-slate-400">
        {dict.proxyUsageHint}
        {status.running ? status.port : port}
      </div>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div ref={listRef} className="overflow-y-auto p-2 bg-slate-950/30">
          {filtered.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-slate-500">
              {dict.proxyEmpty}
            </div>
          ) : (
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: "100%",
                position: "relative",
              }}
            >
              {virtualizer.getVirtualItems().map((row) => {
                const entry = filtered[row.index];
                if (!entry) return null;
                const isSelected = selected?.id === entry.id;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => setSelectedId(entry.id)}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${row.start}px)`,
                    }}
                    className={`h-9 px-2.5 rounded-md flex items-center gap-2 text-xs text-left cursor-pointer ${
                      isSelected
                        ? "bg-indigo-950 text-indigo-200 border border-indigo-500/40"
                        : "hover:bg-slate-800/70 text-slate-300 border border-transparent"
                    }`}
                  >
                    <span
                      className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(entry.method)}`}
                    >
                      {entry.method}
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${statusBadgeClass(entry.status)}`}
                    >
                      {entry.status}
                    </span>
                    <span className="font-mono truncate flex-1">{entry.url}</span>
                    <span className="font-mono text-[10px] text-slate-500 shrink-0">
                      {formatMs(entry.durationMs, locale)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="overflow-y-auto p-3 bg-slate-900/40 space-y-3">
          {selected ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-mono font-semibold text-slate-100 truncate">
                    {selected.method} {selected.url}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    HTTP {selected.status} · {formatMs(selected.durationMs, locale)} ·{" "}
                    {formatBytes(selected.sizeBytes, locale)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onReplay(selected)}
                  className="px-2.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{dict.proxyReplay}</span>
                </button>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-slate-400">
                  {dict.proxyRequestHeaders}
                </div>
                <div className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-0.5 max-h-36 overflow-auto">
                  {selected.requestHeaders.map((h, i) => (
                    <div key={i}>
                      <span className="text-indigo-400">{h.key}:</span>{" "}
                      <span className="text-slate-300">{h.value}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-slate-400">
                  {dict.proxyResponsePreview}
                </div>
                <pre className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all max-h-60 overflow-auto">
                  {selected.responseBodyPreview || dict.emptyValue}
                </pre>
              </div>
            </>
          ) : (
            <div className="h-full flex items-center justify-center text-xs text-slate-500">
              {dict.proxySelectHint}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
