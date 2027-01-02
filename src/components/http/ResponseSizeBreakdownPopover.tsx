import { Clock, HardDrive, Layers } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { HttpResponseData } from "../../types/api";
import { formatBytes, formatMs } from "../../utils/format";
import { computeResponseSizeBreakdown } from "../../utils/proxyHighlightPresets";

export interface ResponseSizeBreakdownPopoverProps {
  dict: I18nDict;
  locale: Locale;
  response: HttpResponseData;
}

interface ResponseTimingLike {
  dnsMs?: number; connectMs?: number; tlsMs?: number; ttfbMs?: number; downloadMs?: number; totalMs?: number;
}

type ResponseWithTiming = HttpResponseData & { timing?: ResponseTimingLike | null };

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function ResponseSizeBreakdownPopover({ dict, locale, response }: ResponseSizeBreakdownPopoverProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const breakdown = useMemo(() => computeResponseSizeBreakdown(response), [response]);
  const enc = (breakdown.contentEncoding || "").trim().toLowerCase();
  const isCompressed = Boolean(enc) && enc !== "none" && enc !== "identity";

  const denom = Math.max(breakdown.totalBytes, 1);
  const headersPct = Math.round((breakdown.headersBytes / denom) * 1000) / 10;
  const bodyPct = Math.round((breakdown.bodyBytes / denom) * 1000) / 10;
  const savedPct = Math.max(0, Math.round(breakdown.savedPercent * 10) / 10);

  const timing = (response as ResponseWithTiming).timing ?? null;
  const timingPhases = useMemo(() => {
    if (!timing) return [];
    const defs: Array<[number | undefined, string, string]> = [
      [timing.dnsMs, tr(dict, "sizeBreakdownDns", "DNS"), "bg-sky-500"],
      [timing.connectMs, tr(dict, "sizeBreakdownConnect", "Connect"), "bg-amber-500"],
      [timing.tlsMs, tr(dict, "sizeBreakdownTls", "TLS"), "bg-violet-500"],
      [timing.ttfbMs, tr(dict, "sizeBreakdownTtfb", "TTFB"), "bg-indigo-500"],
      [timing.downloadMs, tr(dict, "sizeBreakdownDownload", "Download"), "bg-emerald-500"],
    ];
    return defs
      .filter((d): d is [number, string, string] => typeof d[0] === "number" && Number.isFinite(d[0]))
      .map(([ms, label, barCls]) => ({ ms, label, barCls }));
  }, [timing, dict]);

  const timingTotalMs = timing && typeof timing.totalMs === "number" ? timing.totalMs : response.durationMs;
  const timingSumMs = Math.max(timingPhases.reduce((s, p) => s + Math.max(0, p.ms), 0), timingTotalMs, 1);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (ev: MouseEvent) => { if (containerRef.current && !containerRef.current.contains(ev.target as Node)) setOpen(false); };
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") { setOpen(false); triggerRef.current?.focus(); } };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDocClick); document.removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={panelId}
        aria-label={tr(dict, "sizeBreakdownAriaLabel", "Inspect response size breakdown")}
        className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700/80 border border-slate-700/80 hover:border-indigo-500/50 text-slate-200 inline-flex items-center gap-1.5 text-xs font-mono cursor-pointer"
      >
        <HardDrive className="w-3 h-3 text-indigo-400 shrink-0" aria-hidden="true" />
        <span>{formatBytes(response.sizeBytes, locale)}</span>
        {isCompressed && <span className="px-1 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30 text-[10px] font-semibold uppercase">{enc}</span>}
      </button>

      {open && (
        <div id={panelId} role="dialog" aria-label={tr(dict, "sizeBreakdownTitle", "Response Size Breakdown")} className="absolute z-40 mt-1.5 end-0 w-76 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl p-3 space-y-2.5 text-xs font-sans text-slate-200">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-slate-100">
              <Layers className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
              <span>{tr(dict, "sizeBreakdownTitle", "Response Size Breakdown")}</span>
            </div>
            <span className="font-mono text-[11px] font-semibold text-indigo-400">
              {formatBytes(breakdown.totalBytes, locale)}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="h-2 w-full rounded-full overflow-hidden bg-slate-800 flex">
              {breakdown.headersBytes > 0 && (
                <div className="bg-indigo-500 h-full" style={{ width: `${Math.max(4, headersPct)}%` }} />
              )}
              {breakdown.bodyBytes > 0 && (
                <div className="bg-emerald-500 h-full flex-1" style={{ width: `${Math.max(4, bodyPct)}%` }} />
              )}
            </div>
            <div className="space-y-1 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-slate-400">
                  <span className="w-2 h-2 rounded-full bg-indigo-500" aria-hidden="true" />
                  <span>{tr(dict, "sizeBreakdownHeaders", "Headers")}</span>
                </span>
                <span className="font-mono text-slate-200">{formatBytes(breakdown.headersBytes, locale)} <span className="text-slate-500">({headersPct}%)</span></span>
              </div>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-slate-400">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" aria-hidden="true" />
                  <span>{tr(dict, "sizeBreakdownBody", "Body")}</span>
                </span>
                <span className="font-mono text-slate-200">{formatBytes(breakdown.bodyBytes, locale)} <span className="text-slate-500">({bodyPct}%)</span></span>
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-slate-800/80 font-medium">
                <span className="text-slate-300">{tr(dict, "sizeBreakdownTotal", "Total")}</span>
                <span className="font-mono text-slate-100">{formatBytes(breakdown.totalBytes, locale)}</span>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2 space-y-1 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">{tr(dict, "sizeBreakdownEncoding", "Content-Encoding")}</span>
              <span className={`font-mono font-semibold ${isCompressed ? "text-emerald-400" : "text-slate-300"}`}>
                {breakdown.contentEncoding || tr(dict, "sizeBreakdownUncompressed", "none")}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">{tr(dict, "sizeBreakdownWire", "Est. Wire Transfer")}</span>
              <span className="font-mono text-slate-200">{formatBytes(breakdown.estimatedWireBytes, locale)}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">{tr(dict, "sizeBreakdownSaved", "Bandwidth Saved")}</span>
              <span className={`font-mono font-semibold ${savedPct > 0 ? "text-emerald-400" : "text-slate-400"}`}>{savedPct}%</span>
            </div>
          </div>

          {timingPhases.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between font-medium text-slate-300">
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3 h-3 text-indigo-400" aria-hidden="true" />
                  <span>{tr(dict, "sizeBreakdownTiming", "Request Timing")}</span>
                </span>
                <span className="font-mono text-indigo-400">{formatMs(timingTotalMs, locale)}</span>
              </div>
              <div className="h-1.5 w-full rounded-full overflow-hidden bg-slate-800 flex">
                {timingPhases.map((p) => (
                  <div key={p.label} className={`${p.barCls} h-full`} style={{ width: `${Math.max(3, (Math.max(0, p.ms) / timingSumMs) * 100)}%` }} title={`${p.label}: ${formatMs(p.ms, locale)}`} />
                ))}
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
                {timingPhases.map((p) => (
                  <div key={p.label} className="flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-slate-400">
                      <span className={`w-1.5 h-1.5 rounded-full ${p.barCls}`} aria-hidden="true" />
                      <span>{p.label}</span>
                    </span>
                    <span className="font-mono text-slate-200">{formatMs(p.ms, locale)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
