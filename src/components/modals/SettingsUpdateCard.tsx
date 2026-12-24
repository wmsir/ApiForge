import { Download, ExternalLink, FileDown, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fmt, type I18nDict } from "../../i18n";
import { extractErrorMessage, openExternalUrl, saveTextWithDialog } from "../../services/tauriBridge";
import type { AppInfo } from "../../types/api";
import {
  checkForAppUpdate,
  closeUpdateHandle,
  installAppUpdate,
  updaterSupported,
  type AppUpdateHandle,
} from "../../utils/updater";

type UpdatePhase = "idle" | "checking" | "up_to_date" | "available" | "downloading" | "error";

interface SettingsUpdateCardProps {
  dict: I18nDict;
  appInfo: AppInfo | null;
  onBuildDiagnostics?: () => Promise<string>;
  onNotify?: (msg: string) => void;
}

export function SettingsUpdateCard({
  dict,
  appInfo,
  onBuildDiagnostics,
  onNotify,
}: SettingsUpdateCardProps) {
  const canUpdate = updaterSupported();
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>("idle");
  const [pendingUpdate, setPendingUpdate] = useState<AppUpdateHandle | null>(null);
  const [downloadPercent, setDownloadPercent] = useState<number | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const pendingRef = useRef<AppUpdateHandle | null>(null);

  useEffect(() => {
    return () => {
      const handle = pendingRef.current;
      pendingRef.current = null;
      void closeUpdateHandle(handle);
    };
  }, []);

  const replacePendingUpdate = (next: AppUpdateHandle | null) => {
    const prev = pendingRef.current;
    pendingRef.current = next;
    setPendingUpdate(next);
    if (prev && prev !== next) void closeUpdateHandle(prev);
  };

  const handleCheckUpdate = async () => {
    if (!canUpdate || updatePhase === "checking" || updatePhase === "downloading") return;
    setUpdatePhase("checking");
    setUpdateError(null);
    try {
      const update = await checkForAppUpdate();
      replacePendingUpdate(update);
      setUpdatePhase(update ? "available" : "up_to_date");
    } catch (err: unknown) {
      setUpdateError(extractErrorMessage(err));
      setUpdatePhase("error");
    }
  };

  const handleInstallUpdate = async () => {
    if (!pendingUpdate || updatePhase === "downloading") return;
    setUpdatePhase("downloading");
    setDownloadPercent(0);
    setUpdateError(null);
    try {
      await installAppUpdate(pendingUpdate, (progress) => setDownloadPercent(progress.percent));
    } catch (err: unknown) {
      setUpdateError(extractErrorMessage(err));
      setUpdatePhase("error");
    }
  };

  const handleDiagnostics = async () => {
    if (!onBuildDiagnostics) return;
    try {
      const json = await onBuildDiagnostics();
      const saved = await saveTextWithDialog("apiforge-diagnostics.json", json);
      if (saved) onNotify?.(fmt(dict.toastSavedFile, { file: saved }));
    } catch (err: unknown) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const fallbackVersion = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.4";
  const busyUpdate = updatePhase === "checking" || updatePhase === "downloading";

  return (
    <div className="p-3 rounded-lg border border-slate-800 bg-slate-950 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="font-mono text-[11px] text-slate-400 space-y-0.5 min-w-0">
          <div className="text-slate-200 font-semibold truncate">
            {appInfo?.name ?? "ApiForge"} v{appInfo?.version ?? fallbackVersion} (
            {appInfo?.identifier ?? "cn.fwpt.apiforge"})
          </div>
          <div>{dict.aboutTagline}</div>
        </div>
        <button
          type="button"
          disabled={!canUpdate || busyUpdate}
          onClick={() => void handleCheckUpdate()}
          className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 hover:border-indigo-500/60 text-slate-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busyUpdate ? "animate-spin" : ""}`} />
          <span>{updatePhase === "checking" ? dict.checkingUpdates : dict.checkForUpdates}</span>
        </button>
      </div>

      {!canUpdate && <div className="text-[11px] text-slate-500">{dict.updateDesktopOnly}</div>}
      {updatePhase === "up_to_date" && <div className="text-[11px] text-emerald-400">{dict.updateUpToDate}</div>}
      {updatePhase === "available" && pendingUpdate && (
        <div className="pt-1 border-t border-slate-800 flex items-center justify-between gap-2">
          <div className="text-[11px] text-indigo-300 truncate">
            {dict.updateAvailable}: v{pendingUpdate.version}
          </div>
          <button
            type="button"
            onClick={() => void handleInstallUpdate()}
            className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>{dict.updateInstall}</span>
          </button>
        </div>
      )}
      {updatePhase === "downloading" && (
        <div className="space-y-1">
          <div className="flex justify-between text-[11px] text-indigo-300">
            <span>{dict.updateDownloading}...</span>
            <span className="font-mono">{downloadPercent !== null ? `${downloadPercent}%` : "..."}</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
            <div className="h-full bg-indigo-500 transition-all" style={{ width: `${downloadPercent ?? 35}%` }} />
          </div>
        </div>
      )}
      {updatePhase === "error" && updateError && (
        <div className="text-[11px] text-rose-400 break-all">
          {dict.updateFailed}: {updateError}
        </div>
      )}

      <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-[11px] text-slate-400">
          <button
            type="button"
            onClick={() => void openExternalUrl("https://fwpt.cn/apiforge-privacy.html")}
            className="hover:text-indigo-400 inline-flex items-center gap-0.5 cursor-pointer"
          >
            <span>{dict.legalPrivacy}</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </button>
          <span>·</span>
          <button
            type="button"
            onClick={() => void openExternalUrl("https://fwpt.cn/apiforge-terms.html")}
            className="hover:text-indigo-400 inline-flex items-center gap-0.5 cursor-pointer"
          >
            <span>{dict.legalTerms}</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </button>
        </div>
        {onBuildDiagnostics && (
          <button
            type="button"
            title={dict.diagnosticsHint}
            onClick={() => void handleDiagnostics()}
            className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-indigo-500/60 text-[11px] text-slate-300 inline-flex items-center gap-1 cursor-pointer"
          >
            <FileDown className="w-3 h-3 text-indigo-400" />
            <span>{dict.diagnosticsExport}</span>
          </button>
        )}
      </div>
    </div>
  );
}
