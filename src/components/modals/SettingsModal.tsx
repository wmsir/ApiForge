import { Download, RefreshCw, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { AppInfo, AppSettings } from "../../types/api";
import {
  checkForAppUpdate,
  closeUpdateHandle,
  installAppUpdate,
  updaterSupported,
  type AppUpdateHandle,
} from "../../utils/updater";

interface SettingsModalProps {
  dict: I18nDict;
  settings: AppSettings;
  appInfo: AppInfo | null;
  onSave: (next: AppSettings) => Promise<void>;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

type UpdatePhase = "idle" | "checking" | "up_to_date" | "available" | "downloading" | "error";

function parseExcludeHosts(raw: string): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of raw.split(/[\r\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      list.push(trimmed);
    }
  }
  return list;
}

export function SettingsModal({
  dict,
  settings,
  appInfo,
  onSave,
  onNotify,
  onClose,
}: SettingsModalProps) {
  const titleId = useId();
  const initialHosts = settings.proxyExcludeHosts ?? ["fwpt.cn", "*.local"];
  const [draft, setDraft] = useState<AppSettings>({
    ...settings,
    proxyExcludeHosts: initialHosts,
    autoCheckUpdates: settings.autoCheckUpdates ?? true,
    telemetryEnabled: settings.telemetryEnabled ?? true,
  });
  const [excludeText, setExcludeText] = useState(initialHosts.join("\n"));

  const canUpdate = updaterSupported();
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>("idle");
  const [pendingUpdate, setPendingUpdate] = useState<AppUpdateHandle | null>(null);
  const [downloadPercent, setDownloadPercent] = useState<number | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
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
    if (prev && prev !== next) {
      void closeUpdateHandle(prev);
    }
  };

  const handleCheckUpdate = async () => {
    if (!canUpdate || updatePhase === "checking" || updatePhase === "downloading") return;
    setUpdatePhase("checking");
    setUpdateError(null);
    try {
      const update = await checkForAppUpdate();
      if (update) {
        replacePendingUpdate(update);
        setUpdatePhase("available");
      } else {
        replacePendingUpdate(null);
        setUpdatePhase("up_to_date");
      }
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
      await installAppUpdate(pendingUpdate, (progress) => {
        setDownloadPercent(progress.percent);
      });
    } catch (err: unknown) {
      setUpdateError(extractErrorMessage(err));
      setUpdatePhase("error");
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave({
        ...draft,
        proxyExcludeHosts: parseExcludeHosts(excludeText),
      });
      onClose();
    } catch (err: unknown) {
      const msg = extractErrorMessage(err);
      setSaveError(msg);
      onNotify?.(msg);
    } finally {
      setSaving(false);
    }
  };

  const fallbackVersion = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.1";
  const busyUpdate = updatePhase === "checking" || updatePhase === "downloading";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <h3 id={titleId} className="text-sm font-semibold text-slate-100">
            {dict.settingsTitle}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.close}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs max-h-[80vh] overflow-y-auto">
          <label className="block space-y-1">
            <span className="text-slate-400">{dict.defaultTimeout}</span>
            <input
              type="number"
              min={500}
              max={300000}
              value={draft.defaultTimeoutMs}
              onChange={(e) =>
                setDraft({ ...draft, defaultTimeoutMs: Number(e.target.value) || 15000 })
              }
              className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
            />
          </label>

          <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.followRedirects}
              onChange={(e) => setDraft({ ...draft, followRedirects: e.target.checked })}
              className="accent-indigo-500"
            />
            <span>{dict.followRedirects}</span>
          </label>

          <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.autoCheckUpdates}
              onChange={(e) => setDraft({ ...draft, autoCheckUpdates: e.target.checked })}
              className="accent-indigo-500"
            />
            <span>{dict.autoCheckUpdates}</span>
          </label>

          <div className="space-y-1">
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.telemetryEnabled}
                onChange={(e) => setDraft({ ...draft, telemetryEnabled: e.target.checked })}
                className="accent-indigo-500"
              />
              <span>{dict.telemetryToggle}</span>
            </label>
            <p className="text-[11px] text-slate-500 ps-5">{dict.telemetryHint}</p>
          </div>

          <label className="block space-y-1">
            <span className="text-slate-400">{dict.proxyExcludeHosts}</span>
            <textarea
              rows={3}
              value={excludeText}
              onChange={(e) => setExcludeText(e.target.value)}
              placeholder={"fwpt.cn\n*.local"}
              className="w-full px-2.5 py-1.5 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100 resize-y"
            />
            <span className="block text-[11px] text-slate-500">{dict.proxyExcludeHostsHint}</span>
          </label>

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
                <span>
                  {updatePhase === "checking" ? dict.checkingUpdates : dict.checkForUpdates}
                </span>
              </button>
            </div>

            {!canUpdate && (
              <div className="text-[11px] text-slate-500">{dict.updateDesktopOnly}</div>
            )}
            {updatePhase === "up_to_date" && (
              <div className="text-[11px] text-emerald-400">{dict.updateUpToDate}</div>
            )}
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
                  <span className="font-mono">
                    {downloadPercent !== null ? `${downloadPercent}%` : "..."}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-indigo-500 transition-all"
                    style={{ width: `${downloadPercent ?? 35}%` }}
                  />
                </div>
              </div>
            )}
            {updatePhase === "error" && updateError && (
              <div className="text-[11px] text-rose-400 break-all">
                {dict.updateFailed}: {updateError}
              </div>
            )}
          </div>

          {saveError && (
            <div
              role="alert"
              className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 text-xs font-mono break-all"
            >
              {saveError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-md border border-slate-700 text-slate-300 cursor-pointer"
            >
              {dict.cancel}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white font-semibold cursor-pointer"
            >
              {dict.saveChanges}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
