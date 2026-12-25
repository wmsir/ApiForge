import { X } from "lucide-react";
import { useId, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { AppInfo, AppSettings } from "../../types/api";
import { ClientCertsSection } from "./ClientCertsSection";
import { SettingsUpdateCard } from "./SettingsUpdateCard";

interface SettingsModalProps {
  dict: I18nDict;
  settings: AppSettings;
  appInfo: AppInfo | null;
  onSave: (next: AppSettings) => Promise<void>;
  onBuildDiagnostics?: () => Promise<string>;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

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
  onBuildDiagnostics,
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
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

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
        className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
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

          <ClientCertsSection dict={dict} onNotify={(m) => onNotify?.(m)} />

          <SettingsUpdateCard
            dict={dict}
            appInfo={appInfo}
            onBuildDiagnostics={onBuildDiagnostics}
            onNotify={onNotify}
          />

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
