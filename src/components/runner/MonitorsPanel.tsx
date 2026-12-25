import { Activity, Bell, ChevronDown, ChevronRight, Clock, Loader2, Mail, Play, Plus, Server, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { UseMonitorSchedulerResult } from "../../hooks/useMonitorScheduler";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import type { CollectionFile } from "../../types/api";
import type { MonitorRunRecord } from "../../types/v028";
import type { MonitorScheduleV3, SmtpAlertConfig } from "../../types/v030";
import { formatMs } from "../../utils/format";
import { MonitorDaemonModal } from "./MonitorDaemonModal";
import { MonitorSmtpFields } from "./MonitorSmtpFields";

export interface MonitorsPanelProps {
  dict: I18nDict;
  locale: Locale;
  collections: CollectionFile[];
  scheduler: UseMonitorSchedulerResult;
  onNotify?: (msg: string) => void;
}

const DEFAULT_SMTP: SmtpAlertConfig = {
  enabled: false, host: "", port: 587, tlsMode: "starttls", verifyTls: true, username: "", password: "", from: "", to: "",
};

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

export function MonitorsPanel({ dict, locale, collections, scheduler, onNotify }: MonitorsPanelProps) {
  const notify = onNotify ?? (() => undefined);
  const { monitors, runningIds, saveMonitor, deleteMonitor, runMonitorNow } = scheduler;
  const [showForm, setShowForm] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftColId, setDraftColId] = useState(collections[0]?.id ?? "");
  const [draftInterval, setDraftInterval] = useState(300);
  const [draftWebhook, setDraftWebhook] = useState("");
  const [draftSmtp, setDraftSmtp] = useState<SmtpAlertConfig>(DEFAULT_SMTP);
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [daemonMon, setDaemonMon] = useState<{ mon: MonitorScheduleV3; fileName: string } | null>(null);

  useEffect(() => {
    if (!draftColId && collections[0]?.id) setDraftColId(collections[0].id);
  }, [collections, draftColId]);

  const handleCreate = () => {
    const col = collections.find((c) => c.id === draftColId) ?? collections[0];
    if (!col) return;
    const next: MonitorScheduleV3 = {
      id: `mon-${Date.now().toString(36)}`,
      name: draftName.trim() || `${col.name} (${fmtIntv(draftInterval)})`,
      collectionId: col.id,
      intervalSec: draftInterval,
      enabled: draftEnabled,
      alertThreshold: 1,
      webhookUrl: draftWebhook.trim() || undefined,
      smtp: draftSmtp.enabled || draftSmtp.host.trim() ? draftSmtp : undefined,
      history: [],
    };
    void saveMonitor(next);
    setDraftName("");
    setDraftWebhook("");
    setDraftSmtp(DEFAULT_SMTP);
    setShowForm(false);
  };

  const toggleExpand = (id: string) =>
    setExpandedIds((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 text-xs">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-100">{tr(dict, "monitorTitle", "Scheduled Monitors")}</h2>
          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
            {monitors.filter((m) => m.enabled).length}/{monitors.length}
          </span>
          <span className="text-[10px] text-emerald-400/90 font-mono hidden sm:inline">
            {tr(dict, "monitorBgActive", "Background + YAML")}
          </span>
        </div>
        <button type="button" onClick={() => setShowForm((v) => !v)} className="h-8 px-3 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
          <Plus className="w-3.5 h-3.5" /><span>{tr(dict, "monitorNew", "New Monitor")}</span>
        </button>
      </div>

      {showForm && (
        <div className="p-3 border-b border-slate-800 bg-slate-950/70 space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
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
          <div className="flex items-center gap-2">
            <Bell className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <input
              value={draftWebhook}
              onChange={(e) => setDraftWebhook(e.target.value)}
              placeholder={tr(dict, "monitorWebhookPlaceholder", "Alert Webhook URL (Feishu / DingTalk / WeCom / Slack / JSON — optional)")}
              aria-label={tr(dict, "monitorWebhookLabel", "Webhook Alert URL")}
              className="flex-1 h-7 px-2.5 font-mono text-[11px] rounded-md border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500"
            />
          </div>
          <MonitorSmtpFields dict={dict} value={draftSmtp} onChange={setDraftSmtp} onNotify={notify} />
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
                  <input type="checkbox" checked={mon.enabled} aria-label={mon.name} onChange={(e) => void saveMonitor({ ...mon, enabled: e.target.checked })} className="accent-indigo-500 cursor-pointer" />
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-100 truncate flex items-center gap-1.5">
                      <span>{mon.name}</span>
                      {mon.webhookUrl?.trim() && (
                        <span title={mon.webhookUrl} className="px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-500/30 text-amber-300 font-mono text-[9px] inline-flex items-center gap-0.5">
                          <Bell className="w-2.5 h-2.5" />Webhook
                        </span>
                      )}
                      {mon.smtp?.enabled && (
                        <span title={mon.smtp.to} className="px-1.5 py-0.5 rounded bg-indigo-950/60 border border-indigo-500/30 text-indigo-300 font-mono text-[9px] inline-flex items-center gap-0.5">
                          <Mail className="w-2.5 h-2.5" />SMTP
                        </span>
                      )}
                    </div>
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
                  <button type="button" disabled={isRunning || !col} onClick={() => void runMonitorNow(mon.id)} className="h-7 px-2.5 rounded-md border border-indigo-500/50 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer">
                    {isRunning ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                    <span>{isRunning ? tr(dict, "monitorRunning", "Running...") : tr(dict, "monitorRunNow", "Run Now")}</span>
                  </button>
                  <button type="button" disabled={!col} onClick={() => col && setDaemonMon({ mon, fileName: col.fileName })} title={tr(dict, "daemonInstallBtn", "OS Daemon / CI")} className="h-7 px-2 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                    <Server className="w-3 h-3 text-emerald-400" /><span>{tr(dict, "daemonShortBtn", "Daemon")}</span>
                  </button>
                  <button type="button" aria-label={tr(dict, "monitorDelete", "Delete monitor")} onClick={() => void deleteMonitor(mon.id)} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {expanded && (
                <div className="border-t border-slate-800 bg-slate-950/60 px-3 py-2 space-y-2">
                  <div className="flex items-center gap-2">
                    <Bell className="w-3 h-3 text-amber-400 shrink-0" />
                    <input
                      value={mon.webhookUrl ?? ""}
                      onChange={(e) => void saveMonitor({ ...mon, webhookUrl: e.target.value.trim() || undefined })}
                      placeholder={tr(dict, "monitorWebhookPlaceholder", "Alert Webhook URL (Feishu / DingTalk / WeCom / Slack / JSON — optional)")}
                      aria-label={tr(dict, "monitorWebhookLabel", "Webhook Alert URL")}
                      className="flex-1 h-6 px-2 font-mono text-[11px] rounded border border-slate-800 bg-slate-900 text-slate-200 outline-none focus:border-indigo-500"
                    />
                  </div>
                  <MonitorSmtpFields dict={dict} value={mon.smtp ?? DEFAULT_SMTP} onChange={(nextSmtp) => void saveMonitor({ ...mon, smtp: nextSmtp })} onNotify={notify} />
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
      {daemonMon && (
        <MonitorDaemonModal
          dict={dict}
          monitorId={daemonMon.mon.id}
          monitorName={daemonMon.mon.name}
          collectionFile={daemonMon.fileName}
          intervalSec={daemonMon.mon.intervalSec}
          webhookUrl={daemonMon.mon.webhookUrl}
          onNotify={notify}
          onClose={() => setDaemonMon(null)}
        />
      )}
    </div>
  );
}
