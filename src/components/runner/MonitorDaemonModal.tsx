import {
  CalendarClock, Check, Copy, Download, Loader2, RefreshCw, Terminal, Trash2, X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { monitorDaemonInstall, monitorDaemonPreview } from "../../services/v040Bridge";
import type { MonitorDaemonPreview, MonitorDaemonRequest } from "../../types/v040";

export interface MonitorDaemonModalProps {
  dict: I18nDict;
  monitorId: string;
  monitorName: string;
  collectionFile: string;
  intervalSec: number;
  webhookUrl?: string;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

type PlatformTab = "windows" | "macos" | "systemd" | "crontab" | "ci";

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

function inferInitialTab(platform: string): PlatformTab {
  const p = platform.toLowerCase();
  if (p.includes("win")) return "windows";
  if (p.includes("mac") || p.includes("darwin")) return "macos";
  if (p.includes("linux")) return "systemd";
  return "crontab";
}

export function MonitorDaemonModal({
  dict, monitorId, monitorName, collectionFile, intervalSec, webhookUrl, onNotify, onClose,
}: MonitorDaemonModalProps) {
  const titleId = useId();
  const [preview, setPreview] = useState<MonitorDaemonPreview | null>(null);
  const [tab, setTab] = useState<PlatformTab>("windows");
  const [cliPath, setCliPath] = useState("");
  const [busy, setBusy] = useState<"load" | "install" | "uninstall" | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const buildRequest = useCallback((): MonitorDaemonRequest => ({
    monitorId,
    monitorName,
    collectionFile,
    intervalSec,
    cliPath: cliPath.trim() || undefined,
    webhookUrl: webhookUrl?.trim() || undefined,
  }), [monitorId, monitorName, collectionFile, intervalSec, cliPath, webhookUrl]);

  const loadPreview = useCallback(async (syncPlatformTab: boolean) => {
    setBusy("load");
    setErrMsg(null);
    try {
      const next = await monitorDaemonPreview(buildRequest());
      setPreview(next);
      if (syncPlatformTab && next.platform) setTab(inferInitialTab(next.platform));
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }, [buildRequest]);

  useEffect(() => { void loadPreview(true); }, [loadPreview]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [onClose]);

  const tabs: readonly { id: PlatformTab; label: string }[] = [
    { id: "windows", label: tr(dict, "monitorDaemonTabWin", "Windows Task Scheduler") },
    { id: "macos", label: tr(dict, "monitorDaemonTabMac", "macOS LaunchAgent") },
    { id: "systemd", label: tr(dict, "monitorDaemonTabSystemd", "Linux systemd") },
    { id: "crontab", label: tr(dict, "monitorDaemonTabCron", "Crontab") },
    { id: "ci", label: tr(dict, "monitorDaemonTabCi", "CI Workflow YAML") },
  ];

  const activeSnippet = useMemo(() => {
    if (!preview) return "";
    if (tab === "windows") return preview.windowsCmd;
    if (tab === "macos") return preview.macosPlist;
    if (tab === "systemd") {
      return [
        `# ${preview.taskName}.service`,
        preview.linuxSystemdService,
        "",
        `# ${preview.taskName}.timer`,
        preview.linuxSystemdTimer,
      ].join("\n");
    }
    if (tab === "crontab") return preview.crontabLine;
    return preview.githubActionsYaml;
  }, [preview, tab]);

  const handleCopy = () => {
    if (!activeSnippet) return;
    void copyTextToClipboard(activeSnippet).then(() => {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
      onNotify(dict.copied);
    }).catch((err) => onNotify(extractErrorMessage(err)));
  };

  const handleInstallAction = async (uninstall: boolean) => {
    if (busy) return;
    setBusy(uninstall ? "uninstall" : "install");
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const msg = await monitorDaemonInstall(buildRequest(), uninstall);
      setStatusMsg(msg);
      onNotify(msg || (uninstall ? tr(dict, "monitorDaemonUninstalled", "OS schedule removed") : tr(dict, "monitorDaemonInstalled", "OS schedule installed")));
      await loadPreview(false);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[85vh] text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarClock className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">
              {tr(dict, "monitorDaemonTitle", "Headless OS Monitor Daemon")}
            </h3>
            {preview?.installed && (
              <span className="px-2 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-950 text-emerald-300 font-mono text-[10px]">
                {tr(dict, "monitorDaemonActiveBadge", "Installed")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" disabled={busy !== null} onClick={() => void loadPreview(false)} aria-label={tr(dict, "gitRefresh", "Refresh")} className="p-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 ${busy === "load" ? "animate-spin" : ""}`} />
            </button>
            <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap font-mono text-[11px]">
            <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-200">{monitorName}</span>
            <span className="px-2 py-0.5 rounded bg-indigo-950/70 border border-indigo-500/30 text-indigo-300">every {intervalSec}s</span>
            <span className="text-slate-400 truncate max-w-60">{collectionFile}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-slate-400" />
            <input value={cliPath} onChange={(e) => setCliPath(e.target.value)} placeholder={tr(dict, "monitorDaemonCliPh", "Optional CLI binary path...")} aria-label={tr(dict, "monitorDaemonCliPh", "CLI binary path")} className="w-48 px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-100 font-mono text-[11px] outline-none focus:border-indigo-500" />
          </div>
        </div>

        {errMsg && <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}
        {statusMsg && <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-emerald-500/40 bg-emerald-950/50 text-emerald-300 font-mono text-[11px] break-all">{statusMsg}</div>}

        <div className="px-4 pt-3 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap" role="tablist">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${tab === t.id ? "bg-indigo-500 text-white border-indigo-500" : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/50"}`}>
                {t.label}
              </button>
            ))}
          </div>
          <button type="button" disabled={!activeSnippet} onClick={handleCopy} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? dict.copied : dict.copyCode}</span>
          </button>
        </div>

        <div className="flex-1 overflow-auto p-4">
          {!preview ? (
            <div className="py-12 flex items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              <span>{dict.loading}</span>
            </div>
          ) : (
            <pre className="p-3.5 rounded-xl border border-slate-800 bg-slate-950 font-mono text-[11px] text-emerald-300 leading-relaxed overflow-x-auto whitespace-pre">
              {activeSnippet}
            </pre>
          )}
        </div>

        <div className="px-4 py-3 border-t border-slate-800 bg-slate-900 flex items-center justify-between gap-2 flex-wrap">
          <span className="text-[11px] text-slate-400 font-mono">
            {preview ? `${preview.platform} · ${preview.taskName}` : ""}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy !== null} onClick={() => void handleInstallAction(true)} className="px-3 py-1.5 rounded-md border border-rose-500/40 bg-rose-950/60 text-rose-300 hover:bg-rose-600 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              {busy === "uninstall" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              <span>{tr(dict, "monitorDaemonUninstallBtn", "Uninstall")}</span>
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void handleInstallAction(false)} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              {busy === "install" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>{tr(dict, "monitorDaemonInstallBtn", "1-Click Install OS Schedule")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
