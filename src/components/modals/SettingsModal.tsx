import { X } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import type { AppInfo, AppSettings } from "../../types/api";

interface SettingsModalProps {
  dict: I18nDict;
  settings: AppSettings;
  appInfo: AppInfo | null;
  onSave: (next: AppSettings) => Promise<void>;
  onClose: () => void;
}

export function SettingsModal({
  dict,
  settings,
  appInfo,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>({ ...settings });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
    >
      <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-100">{dict.settingsTitle}</h3>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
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

          <div className="p-3 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] text-slate-400 space-y-0.5">
            <div>
              {appInfo?.name ?? "ApiForge"} v{appInfo?.version ?? "0.1.0"} ({appInfo?.identifier ?? "cn.fwpt.apiforge"})
            </div>
            <div>Pure Rustls · Local-First Git YAML · Offline Ed25519</div>
          </div>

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
              onClick={async () => {
                await onSave(draft);
                onClose();
              }}
              className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold cursor-pointer"
            >
              {dict.saveChanges}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
