import { Activity, ChevronDown, ChevronRight, Clock, Loader2, Play, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import * as api from "../../services/tauriBridge";
import type { CollectionFile, EnvVariable } from "../../types/api";
import type { MonitorRunRecord, MonitorSchedule } from "../../types/v028";
import { formatMs } from "../../utils/format";
import { runScriptedCollection } from "../../utils/scriptedRunner";

export interface MonitorsPanelProps {
  dict: I18nDict;
  locale: Locale;
  collections: CollectionFile[];
  envVariables: EnvVariable[];
  globalVars?: EnvVariable[];
  onNotify: (msg: string) => void;
}

const STORAGE_KEY = "apiforge.monitors.v1";
const INTERVALS = [
  { sec: 30, label: "30s" },
  { sec: 60, label: "1m" },
  { sec: 300, label: "5m" },
  { sec: 900, label: "15m" },
  { sec: 1800, label: "30m" },
  { sec: 3600, label: "1h" },
] as const;

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

function loadMonitors(): MonitorSchedule[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as MonitorSchedule[]) : [];
  } catch {
    return [];
  }
}

const fmtIntv = (sec: number): string => INTERVALS.find((o) => o.sec === sec)?.label ?? `${sec}s`;

function uptimeBadge(history: MonitorRunRecord[]): { pct: number | null; cls: string } {
  if (history.length === 0) return { pct: null, cls: "bg-slate-800 text-slate-400 border-slate-700" };
  const pct = Math.round((history.filter((r) => r.passed).length / history.length) * 100);
  const cls =
    pct >= 95
      ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
      : pct >= 80
        ? "bg-amber-950 text-amber-300 border-amber-500/40"
        : "bg-rose-950 text-rose-400 border-rose-500/40";
  return { pct, cls };
}

export function MonitorsPanel({
  dict,
  locale,
  collections,
  envVariables,
  globalVars = [],
  onNotify,
}: MonitorsPanelProps) {
  const [monitors, setMonitors] = useState<MonitorSchedule[]>(loadMonitors);
  const [showForm, setShowForm] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftColId, setDraftColId] = useState(collections[0]?.id ?? "");
  const [draftInterval, setDraftInterval] = useState(300);
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [runningIds, setRunningIds] = useState<Set<string>>(() => new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const stateRef = useRef({ monitors, collections, envVariables, globalVars });
  stateRef.current = { monitors, collections, envVariables, globalVars };
  const inFlightRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, JSON.stringify(monitors));
    } catch { /* ignore storage errors */ }
  }, [monitors]);

  useEffect(() => {
    if (!draftColId && collections[0]?.id) setDraftColId(collections[0].id);
  }, [collections, draftColId]);

  const executeMonitor = useCallback(async (monitorId: string) => {
    if (inFlightRef.current.has(monitorId)) return;
    const cur = stateRef.current;
    const mon = cur.monitors.find((m) => m.id === monitorId);
    const col = mon ? cur.collections.find((c) => c.id === mon.collectionId) : undefined;
    if (!mon || !col || col.requests.length === 0) return;

    inFlightRef.current.add(monitorId);
    if (mountedRef.current) setRunningIds(new Set(inFlightRef.current));
    const now = Date.now();
    let record: MonitorRunRecord;
    try {
      const hasScripts = col.requests.some((r) => Boolean(r.preRequestScript?.trim() || r.postResponseScript?.trim()));
      const base = {
        collectionId: col.id, collectionName: col.name, requests: col.requests,
        selectedRequestIds: col.requests.map((r) => r.id), envVariables: cur.envVariables,
        delayMs: 0, stopOnFailure: false, collectionAuth: col.auth ?? null, collectionHeaders: col.headers ?? null,
      };
      const report = hasScripts
        ? await runScriptedCollection({ ...base, globalVars: cur.globalVars, isCancelled: () => !mountedRef.current, onProgress: () => undefined })
        : await api.runCollection({ ...base, persistExtractedVars: false });
      const fail = report.steps.find((s) => !s.passed);
      record = {
        id: `run-${now}`, timestampMs: now, passed: report.failedSteps === 0,
        passedCount: report.passedSteps, totalCount: report.totalSteps,
        avgDurationMs: Math.round(report.totalDurationMs / Math.max(1, report.executedSteps)),
        errorSummary: fail ? fail.error || `${fail.requestName} (${fail.status ?? "ERR"})` : undefined,
      };
    } catch (err) {
      record = {
        id: `run-${now}`, timestampMs: now, passed: false, passedCount: 0,
        totalCount: col.requests.length, avgDurationMs: 0, errorSummary: api.extractErrorMessage(err),
      };
    } finally {
      inFlightRef.current.delete(monitorId);
      if (mountedRef.current) setRunningIds(new Set(inFlightRef.current));
    }
    if (!mountedRef.current) return;
    if (!record.passed) onNotify(`${tr(dict, "monitorAlertFailed", "Monitor failed")}: ${mon.name}`);
    setMonitors((prev) =>
      prev.map((m) => (m.id === monitorId ? { ...m, lastRunAt: now, history: [record, ...m.history].slice(0, 20) } : m))
    );
  }, [dict, onNotify]);

  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      for (const m of stateRef.current.monitors) {
        if (m.enabled && !inFlightRef.current.has(m.id) && now - (m.lastRunAt ?? 0) >= m.intervalSec * 1000) {
          void executeMonitor(m.id);
        }
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [executeMonitor]);

  const handleCreate = () => {
    const col = collections.find((c) => c.id === draftColId) ?? collections[0];
    if (!col) return;
    const next: MonitorSchedule = {
      id: `mon-${Date.now().toString(36)}`,
      name: draftName.trim() || `${col.name} (${fmtIntv(draftInterval)})`,
      collectionId: col.id, intervalSec: draftInterval, enabled: draftEnabled, alertThreshold: 1, history: [],
    };
    setMonitors((prev) => [next, ...prev]);
    setDraftName("");
    setShowForm(false);
  };

  const toggleExpand = (id: string) =>
    setExpandedIds((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 text-xs">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-100">{tr(dict, "monitorTitle", "Scheduled Monitors")}</h2>
          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
            {monitors.filter((m) => m.enabled).length}/{monitors.length}
          </span>
        </div>
        <button type="button" onClick={() => setShowForm((v) => !v)} className="h-8 px-3 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
          <Plus className="w-3.5 h-3.5" /><span>{tr(dict, "monitorNew", "New Monitor")}</span>
        </button>
      </div>

      {showForm && (
        <div className="p-3 border-b border-slate-800 bg-slate-950/70 flex items-center gap-2 flex-wrap">
          <input value={draftName} onChange={(e) => setDraftName(e.target.value)} placeholder={tr(dict, "monitorNamePlaceholder", "Monitor name (e.g. Health Check)")} aria-label={tr(dict, "monitorNamePlaceholder", "Monitor name")} className="flex-1 min-w-44 h-8 px-2.5 rounded-md border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500" />
          <select value={draftColId} onChange={(e) => setDraftColId(e.target.value)} aria-label={dict.runnerSelectCollection} className="h-8 px-2 rounded-md border border-slate-700 bg-slate-900 text-slate-100">
            {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={draftInterval} onChange={(e) => setDraftInterval(Number(e.target.value) || 300)} aria-label={tr(dict, "monitorInterval", "Interval")} className="h-8 px-2 rounded-md border border-slate-700 bg-slate-900 text-slate-100 font-mono">
            {INTERVALS.map((o) => <option key={o.sec} value={o.sec}>{o.label}</option>)}
          </select>
          <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input type="checkbox" checked={draftEnabled} onChange={(e) => setDraftEnabled(e.target.checked)} className="accent-indigo-500" />
            <span>{dict.enabled}</span>
          </label>
          <button type="button" disabled={collections.length === 0} onClick={handleCreate} className="h-8 px-3 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold cursor-pointer">
            {tr(dict, "monitorCreate", "Create Monitor")}
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {monitors.length === 0 && (
          <div className="p-8 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
            {tr(dict, "monitorNoMonitors", "No monitors scheduled yet. Create a monitor to run collections automatically.")}
          </div>
        )}

        {monitors.map((mon) => {
          const col = collections.find((c) => c.id === mon.collectionId);
          const { pct, cls } = uptimeBadge(mon.history);
          const isRunning = runningIds.has(mon.id);
          const expanded = expandedIds.has(mon.id);
          const bars = [...mon.history].slice(0, 16).reverse();
          const maxMs = Math.max(10, ...bars.map((b) => b.avgDurationMs));
          return (
            <div key={mon.id} className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
              <div className="p-3 flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <button type="button" onClick={() => toggleExpand(mon.id)} aria-label={tr(dict, "monitorHistory", "Run History")} className="p-0.5 text-slate-400 hover:text-slate-100 cursor-pointer">
                    {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  </button>
                  <input type="checkbox" checked={mon.enabled} aria-label={mon.name} onChange={(e) => setMonitors((p) => p.map((x) => (x.id === mon.id ? { ...x, enabled: e.target.checked } : x)))} className="accent-indigo-500 cursor-pointer" />
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-100 truncate">{mon.name}</div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-2 flex-wrap">
                      <span>{col?.name ?? mon.collectionId}</span>
                      <span className="inline-flex items-center gap-1 font-mono text-indigo-300"><Clock className="w-3 h-3" />{fmtIntv(mon.intervalSec)}</span>
                      {mon.lastRunAt && <span>{tr(dict, "monitorLastRun", "Last run")}: {formatTimeLocale(mon.lastRunAt, locale)}</span>}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`px-2 py-0.5 rounded border font-mono text-[11px] font-semibold ${cls}`}>
                    {tr(dict, "monitorUptime", "Uptime")}: {pct === null ? "--" : `${pct}%`}
                  </span>
                  <div className="flex items-end gap-0.5 h-6 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800" aria-label={tr(dict, "monitorLatency", "Latency")}>
                    {bars.length === 0 ? <span className="text-[10px] text-slate-600 px-1">--</span> : bars.map((b) => (
                      <span
                        key={b.id}
                        title={`${formatTimeLocale(b.timestampMs, locale)} · ${b.passed ? dict.passed : dict.failed} · ${formatMs(b.avgDurationMs, locale)}`}
                        className={`w-1.5 rounded-t ${b.passed ? "bg-emerald-500" : "bg-rose-500"}`}
                        style={{ height: `${Math.max(20, Math.round((b.avgDurationMs / maxMs) * 100))}%` }}
                      />
                    ))}
                  </div>
                  <button type="button" disabled={isRunning || !col} onClick={() => void executeMonitor(mon.id)} className="h-7 px-2.5 rounded-md border border-indigo-500/50 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer">
                    {isRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                    <span>{isRunning ? tr(dict, "monitorRunning", "Running...") : tr(dict, "monitorRunNow", "Run Now")}</span>
                  </button>
                  <button type="button" aria-label={tr(dict, "monitorDelete", "Delete monitor")} onClick={() => setMonitors((p) => p.filter((x) => x.id !== mon.id))} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {expanded && (
                <div className="border-t border-slate-800 bg-slate-950/60 px-3 py-2 space-y-1">
                  {mon.history.length === 0 ? (
                    <div className="text-[11px] text-slate-500 py-1">{tr(dict, "monitorNoHistory", "No runs recorded yet.")}</div>
                  ) : mon.history.map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 text-[11px] font-mono py-1 border-b border-slate-800/60 last:border-b-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`px-1.5 py-0.5 rounded font-semibold ${r.passed ? "bg-emerald-950 text-emerald-400" : "bg-rose-950 text-rose-400"}`}>
                          {r.passed ? dict.passed : dict.failed}
                        </span>
                        <span className="text-slate-400">{formatTimeLocale(r.timestampMs, locale)}</span>
                        <span className="text-slate-200">{r.passedCount}/{r.totalCount}</span>
                        {r.errorSummary && <span className="text-rose-300 truncate">{r.errorSummary}</span>}
                      </div>
                      <span className="text-indigo-300 shrink-0">{formatMs(r.avgDurationMs, locale)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
