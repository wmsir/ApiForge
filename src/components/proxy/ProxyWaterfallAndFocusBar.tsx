import { AlertTriangle, Clock, Crosshair, HardDrive, Pin, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { ProxyTrafficEntry } from "../../types/api";
import type { WaterfallTiming } from "../../types/v070";
import { formatMs } from "../../utils/format";

export interface ProxyHighlightFilter {
  onlyErrors: boolean;
  onlySlow: boolean;
  onlyLarge: boolean;
}

export type WaterfallSegments = WaterfallTiming;

export interface WaterfallTimingBarProps {
  durationMs: number;
  maxDurationMs?: number;
  protocol?: string;
  sizeBytes?: number;
  timing?: Partial<WaterfallTiming>;
  compact?: boolean;
}

export interface ProxyWaterfallAndFocusBarProps {
  dict: I18nDict;
  entries: ProxyTrafficEntry[];
  focusEnabled: boolean;
  onToggleFocusEnabled: () => void;
  focusedHosts: string[];
  onToggleFocusHost: (host: string) => void;
  onClearFocusedHosts: () => void;
  bodyQuery: string;
  onBodyQueryChange: (q: string) => void;
  highlight: ProxyHighlightFilter;
  onHighlightChange: (next: ProxyHighlightFilter) => void;
  selectedHost?: string | null;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function extractEntryHost(entry: ProxyTrafficEntry): string {
  if (entry.host) return entry.host;
  try {
    return new URL(entry.url).host;
  } catch {
    return entry.url.split("/")[0] || "unknown";
  }
}

export function deriveWaterfallSegments(
  durationMs: number,
  protocol?: string,
  sizeBytes = 0,
  timing?: Partial<WaterfallTiming>
): WaterfallTiming {
  const total = Math.max(0, timing?.totalMs ?? durationMs);
  if (
    timing &&
    typeof timing.dnsMs === "number" &&
    typeof timing.connectMs === "number" &&
    typeof timing.ttfbMs === "number" &&
    typeof timing.downloadMs === "number"
  ) {
    return {
      dnsMs: Math.max(0, timing.dnsMs),
      connectMs: Math.max(0, timing.connectMs),
      tlsMs: Math.max(0, timing.tlsMs ?? 0),
      ttfbMs: Math.max(0, timing.ttfbMs),
      downloadMs: Math.max(0, timing.downloadMs),
      totalMs: Math.max(total, timing.dnsMs + timing.connectMs + (timing.tlsMs ?? 0) + timing.ttfbMs + timing.downloadMs),
    };
  }
  if (total <= 0) {
    return { dnsMs: 0, connectMs: 0, tlsMs: 0, ttfbMs: 0, downloadMs: 0, totalMs: 0 };
  }
  const isTls = !protocol || /https|h2|h3|wss|tls/i.test(protocol);
  const dnsMs = Math.round(total * 0.08 * 10) / 10;
  const connectMs = Math.round(total * 0.14 * 10) / 10;
  const tlsMs = isTls ? Math.round(total * 0.16 * 10) / 10 : 0;
  const dlWeight = sizeBytes > 100_000 ? 0.3 : sizeBytes > 16_384 ? 0.2 : 0.12;
  const downloadMs = Math.round(total * dlWeight * 10) / 10;
  const ttfbMs = Math.max(0, Math.round((total - dnsMs - connectMs - tlsMs - downloadMs) * 10) / 10);
  return { dnsMs, connectMs, tlsMs, ttfbMs, downloadMs, totalMs: total };
}

export function filterProxyEntriesAdvanced(
  entries: ProxyTrafficEntry[],
  opts: {
    focusEnabled: boolean;
    focusedHosts: string[];
    bodyQuery: string;
    highlight: ProxyHighlightFilter;
  }
): ProxyTrafficEntry[] {
  const hostSet = opts.focusEnabled && opts.focusedHosts.length > 0
    ? new Set(opts.focusedHosts.map((h) => h.toLowerCase()))
    : null;
  const q = opts.bodyQuery.trim().toLowerCase();
  return entries.filter((e) => {
    if (hostSet && !hostSet.has(extractEntryHost(e).toLowerCase())) return false;
    if (opts.highlight.onlyErrors && e.status < 400) return false;
    if (opts.highlight.onlySlow && e.durationMs <= 500) return false;
    if (opts.highlight.onlyLarge && e.sizeBytes <= 102_400) return false;
    if (q) {
      const reqMatch = (e.requestBodyPreview || "").toLowerCase().includes(q);
      const resMatch = (e.responseBodyPreview || "").toLowerCase().includes(q);
      const urlMatch = e.url.toLowerCase().includes(q);
      if (!reqMatch && !resMatch && !urlMatch) return false;
    }
    return true;
  });
}

export function WaterfallTimingBar({
  durationMs,
  maxDurationMs,
  protocol,
  sizeBytes = 0,
  timing,
  compact = false,
}: WaterfallTimingBarProps) {
  const seg = useMemo(
    () => deriveWaterfallSegments(durationMs, protocol, sizeBytes, timing),
    [durationMs, protocol, sizeBytes, timing]
  );
  const scaleMax = Math.max(seg.totalMs, maxDurationMs ?? seg.totalMs, 1);
  const barWidthPct = Math.max(4, Math.min(100, (seg.totalMs / scaleMax) * 100));
  const denom = Math.max(seg.totalMs, 0.01);
  const pct = (v: number) => `${Math.max(0, (v / denom) * 100).toFixed(1)}%`;
  const title = `DNS ${seg.dnsMs}ms · TCP ${seg.connectMs}ms · TLS ${seg.tlsMs}ms · TTFB ${seg.ttfbMs}ms · DL ${seg.downloadMs}ms (Total ${formatMs(seg.totalMs)})`;

  return (
    <div className={`flex items-center gap-1.5 ${compact ? "w-24" : "w-full min-w-[120px]"}`} title={title}>
      <div className="flex-1 h-2 rounded-full bg-slate-800/90 overflow-hidden">
        <div className="h-full flex rounded-full overflow-hidden" style={{ width: `${barWidthPct}%` }}>
          {seg.dnsMs > 0 && <span className="h-full bg-sky-400" style={{ width: pct(seg.dnsMs) }} />}
          {seg.connectMs > 0 && <span className="h-full bg-indigo-400" style={{ width: pct(seg.connectMs) }} />}
          {seg.tlsMs > 0 && <span className="h-full bg-violet-400" style={{ width: pct(seg.tlsMs) }} />}
          {seg.ttfbMs > 0 && <span className="h-full bg-amber-400" style={{ width: pct(seg.ttfbMs) }} />}
          {seg.downloadMs > 0 && <span className="h-full bg-emerald-400" style={{ width: pct(seg.downloadMs) }} />}
        </div>
      </div>
      {!compact && <span className="text-[10px] font-mono text-slate-400 shrink-0 w-14 text-right">{formatMs(seg.totalMs)}</span>}
    </div>
  );
}

export function ProxyWaterfallAndFocusBar({
  dict,
  entries,
  focusEnabled,
  onToggleFocusEnabled,
  focusedHosts,
  onToggleFocusHost,
  onClearFocusedHosts,
  bodyQuery,
  onBodyQueryChange,
  highlight,
  onHighlightChange,
  selectedHost,
}: ProxyWaterfallAndFocusBarProps) {
  const [hostMenuOpen, setHostMenuOpen] = useState(false);

  const uniqueHosts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries) {
      const h = extractEntryHost(e);
      counts.set(h, (counts.get(h) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [entries]);

  const stats = useMemo(() => {
    let errors = 0;
    let slow = 0;
    let large = 0;
    for (const e of entries) {
      if (e.status >= 400) errors += 1;
      if (e.durationMs > 500) slow += 1;
      if (e.sizeBytes > 102_400) large += 1;
    }
    return { errors, slow, large };
  }, [entries]);

  const focusedSet = useMemo(() => new Set(focusedHosts.map((h) => h.toLowerCase())), [focusedHosts]);

  return (
    <div className="px-2.5 py-2 border-b border-slate-800 bg-slate-900/70 space-y-1.5 text-xs">
      <div className="flex items-center gap-1.5 flex-wrap">
        <div className="relative">
          <button
            type="button"
            onClick={() => setHostMenuOpen((v) => !v)}
            className={`px-2 py-1 rounded-md border inline-flex items-center gap-1 font-medium cursor-pointer ${
              focusEnabled && focusedHosts.length > 0
                ? "border-indigo-500/60 bg-indigo-950/70 text-indigo-200"
                : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/50"
            }`}
          >
            <Crosshair className="w-3.5 h-3.5 text-indigo-400" />
            <span>{tr(dict, "proxyFocusHosts", "Focus Hosts")}</span>
            {focusedHosts.length > 0 && (
              <span className="px-1 rounded bg-indigo-500/30 text-indigo-200 font-mono text-[10px]">
                {focusedHosts.length}
              </span>
            )}
          </button>
          {hostMenuOpen && (
            <div className="absolute left-0 top-full mt-1 z-30 w-64 rounded-lg border border-slate-700 bg-slate-900 shadow-xl p-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-800">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                  <input type="checkbox" checked={focusEnabled} onChange={onToggleFocusEnabled} className="accent-indigo-500" />
                  <span>{tr(dict, "proxyFocusIsolate", "Isolate pinned domains")}</span>
                </label>
                {focusedHosts.length > 0 && (
                  <button type="button" onClick={onClearFocusedHosts} className="text-[10px] text-rose-400 hover:underline cursor-pointer">
                    {tr(dict, "clear", "Clear")}
                  </button>
                )}
              </div>
              <div className="max-h-44 overflow-y-auto space-y-0.5">
                {uniqueHosts.length === 0 ? (
                  <div className="py-3 text-center text-[11px] text-slate-500">{tr(dict, "proxyNoHosts", "No captured hosts yet")}</div>
                ) : (
                  uniqueHosts.map(([host, count]) => {
                    const pinned = focusedSet.has(host.toLowerCase());
                    return (
                      <button
                        key={host}
                        type="button"
                        onClick={() => onToggleFocusHost(host)}
                        className={`w-full px-2 py-1 rounded flex items-center justify-between gap-1.5 text-left text-[11px] cursor-pointer ${
                          pinned ? "bg-indigo-950/70 text-indigo-200" : "hover:bg-slate-800 text-slate-300"
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <Pin className={`w-3 h-3 shrink-0 ${pinned ? "text-amber-400 fill-amber-400" : "text-slate-500"}`} />
                          <span className="font-mono truncate">{host}</span>
                        </span>
                        <span className="text-[10px] font-mono text-slate-500 shrink-0">{count}</span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {selectedHost && (
          <button
            type="button"
            onClick={() => onToggleFocusHost(selectedHost)}
            title={tr(dict, "proxyPinSelectedHost", "Pin/Unpin selected host")}
            className={`px-2 py-1 rounded-md border inline-flex items-center gap-1 text-[11px] font-mono cursor-pointer ${
              focusedSet.has(selectedHost.toLowerCase())
                ? "border-amber-500/50 bg-amber-950/50 text-amber-300"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
            }`}
          >
            <Pin className="w-3 h-3" />
            <span className="max-w-[120px] truncate">{selectedHost}</span>
          </button>
        )}

        <div className="flex-1 min-w-[160px] flex items-center gap-1.5 px-2 h-7 rounded-md border border-slate-700 bg-slate-950 focus-within:border-indigo-500">
          <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <input
            value={bodyQuery}
            onChange={(e) => onBodyQueryChange(e.target.value)}
            placeholder={tr(dict, "proxyBodySearchPh", "Full-text search request/response body...")}
            className="flex-1 bg-transparent text-xs text-slate-100 outline-none"
          />
          {bodyQuery && (
            <button type="button" onClick={() => onBodyQueryChange("")} aria-label={tr(dict, "clear", "Clear")} className="text-slate-500 hover:text-slate-200 cursor-pointer">
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            onClick={() => onHighlightChange({ ...highlight, onlyErrors: !highlight.onlyErrors })}
            className={`px-2 py-1 rounded-full border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
              highlight.onlyErrors
                ? "border-rose-500/60 bg-rose-950/70 text-rose-200"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-rose-300"
            }`}
          >
            <AlertTriangle className="w-3 h-3" />
            <span>4xx/5xx ({stats.errors})</span>
          </button>
          <button
            type="button"
            onClick={() => onHighlightChange({ ...highlight, onlySlow: !highlight.onlySlow })}
            className={`px-2 py-1 rounded-full border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
              highlight.onlySlow
                ? "border-amber-500/60 bg-amber-950/70 text-amber-200"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-amber-300"
            }`}
          >
            <Clock className="w-3 h-3" />
            <span>&gt;500ms ({stats.slow})</span>
          </button>
          <button
            type="button"
            onClick={() => onHighlightChange({ ...highlight, onlyLarge: !highlight.onlyLarge })}
            className={`px-2 py-1 rounded-full border text-[11px] font-mono inline-flex items-center gap-1 cursor-pointer ${
              highlight.onlyLarge
                ? "border-violet-500/60 bg-violet-950/70 text-violet-200"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-violet-300"
            }`}
          >
            <HardDrive className="w-3 h-3" />
            <span>&gt;100KB ({stats.large})</span>
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-sky-400" />DNS</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-indigo-400" />TCP</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-violet-400" />TLS</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-amber-400" />TTFB</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-emerald-400" />Download</span>
        </div>
        {focusEnabled && focusedHosts.length > 0 && (
          <span className="text-indigo-300 font-mono truncate">
            {tr(dict, "proxyFocusingOn", "Focus")}: {focusedHosts.join(", ")}
          </span>
        )}
      </div>
    </div>
  );
}
