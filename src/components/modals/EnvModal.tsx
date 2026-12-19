import { Download, Eye, EyeOff, Plus, Trash2, Upload, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { fmt, type I18nDict } from "../../i18n";
import { extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import type { EnvVariable, EnvironmentsFile, Locale } from "../../types/api";
import { exportDotEnv, mergeEnvVariables, parseEnvOrPostman } from "../../utils/envPortability";
import { DynamicVarPopover } from "../http/DynamicVarPopover";

interface EnvModalProps {
  dict: I18nDict;
  locale: Locale;
  environments: EnvironmentsFile;
  onSave: (next: EnvironmentsFile) => Promise<void>;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

export function EnvModal({ dict, locale, environments, onSave, onNotify, onClose }: EnvModalProps) {
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<EnvironmentsFile>(() => structuredClone(environments));
  const [tabId, setTabId] = useState<string>(
    environments.activeId || environments.profiles[0]?.id || "dev"
  );
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [addingProfile, setAddingProfile] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");

  const activeProfile =
    draft.profiles.find((p) => p.id === tabId) ?? draft.profiles[0] ?? null;

  const updateVars = (nextVars: EnvVariable[]) => {
    if (!activeProfile) return;
    setDraft((prev) => ({
      ...prev,
      profiles: prev.profiles.map((p) =>
        p.id === activeProfile.id ? { ...p, variables: nextVars } : p
      ),
    }));
  };

  const commitNewProfile = () => {
    const name = newProfileName.trim();
    if (!name) return;
    const id = `env-${Date.now().toString(36)}`;
    setDraft((prev) => ({
      ...prev,
      profiles: [...prev.profiles, { id, name, variables: [] }],
    }));
    setTabId(id);
    setNewProfileName("");
    setAddingProfile(false);
  };

  const deleteActiveProfile = () => {
    if (!activeProfile || draft.profiles.length <= 1) return;
    const remaining = draft.profiles.filter((p) => p.id !== activeProfile.id);
    const fallbackId = remaining[0]?.id ?? "";
    setDraft((prev) => ({
      activeId: prev.activeId === activeProfile.id ? fallbackId : prev.activeId,
      profiles: remaining,
    }));
    setTabId(fallbackId);
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file || !activeProfile) return;
    try {
      const imported = parseEnvOrPostman(await file.text());
      updateVars(mergeEnvVariables(activeProfile.variables, imported));
      onNotify?.(fmt(dict.envImportedToast, { count: imported.length }));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const handleExportDotEnv = async () => {
    if (!activeProfile) return;
    try {
      const slug = activeProfile.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "env";
      const content = exportDotEnv(activeProfile.variables, true);
      const saved = await saveTextWithDialog(`${slug}.env`, content);
      if (saved) onNotify?.(fmt(dict.toastSavedFile, { file: saved }));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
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
        className="w-full max-w-2xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <h3 id={titleId} className="text-sm font-semibold text-slate-100">
            {dict.envTitle}
          </h3>
          <div className="flex items-center gap-2">
            <DynamicVarPopover dict={dict} locale={locale} />
            <button
              type="button"
              onClick={onClose}
              aria-label={dict.close}
              className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-4 pt-3 pb-2 border-b border-slate-800 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              {draft.profiles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setTabId(p.id)}
                  className={`px-3 py-1 rounded-md text-xs font-medium cursor-pointer ${
                    activeProfile?.id === p.id
                      ? "bg-indigo-500 text-white"
                      : "bg-slate-950 text-slate-400 hover:text-slate-100 border border-slate-800"
                  }`}
                >
                  {p.name}
                </button>
              ))}
              {addingProfile ? (
                <div className="flex items-center gap-1">
                  <input
                    value={newProfileName}
                    onChange={(e) => setNewProfileName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitNewProfile();
                      else if (e.key === "Escape") {
                        setAddingProfile(false);
                        setNewProfileName("");
                      }
                    }}
                    placeholder="staging"
                    aria-label={dict.envAddProfile}
                    className="w-28 px-2 py-1 text-xs rounded border border-indigo-500/60 bg-slate-950 text-slate-100 outline-none"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={commitNewProfile}
                    className="px-2 py-1 text-xs rounded bg-indigo-500 text-white cursor-pointer"
                  >
                    {dict.confirm}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingProfile(true)}
                  className="px-2.5 py-1 rounded-md text-xs border border-dashed border-indigo-500/50 text-indigo-400 hover:bg-indigo-950 cursor-pointer"
                >
                  {dict.envAddProfile}
                </button>
              )}
            </div>

            {draft.profiles.length > 1 && activeProfile && (
              <button
                type="button"
                onClick={deleteActiveProfile}
                title={dict.envDeleteProfile}
                aria-label={dict.envDeleteProfile}
                className="px-2 py-1 rounded-md text-[11px] border border-slate-800 bg-slate-950 text-slate-400 hover:text-rose-400 hover:border-rose-500/40 inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>{dict.envDeleteProfile}</span>
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {activeProfile?.variables.map((v, idx) => {
            const rowKey = `${activeProfile.id}-${idx}`;
            const isRevealed = Boolean(revealed[rowKey]);
            return (
              <div key={rowKey} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={v.enabled}
                  onChange={(e) =>
                    updateVars(
                      activeProfile.variables.map((x, i) =>
                        i === idx ? { ...x, enabled: e.target.checked } : x
                      )
                    )
                  }
                  className="accent-indigo-500"
                />
                <input
                  value={v.key}
                  onChange={(e) =>
                    updateVars(
                      activeProfile.variables.map((x, i) =>
                        i === idx ? { ...x, key: e.target.value } : x
                      )
                    )
                  }
                  placeholder="baseUrl"
                  className="w-40 px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
                />
                <div className="flex-1 flex items-center rounded border border-slate-700 bg-slate-950 overflow-hidden">
                  <input
                    type={v.secret && !isRevealed ? "password" : "text"}
                    value={v.value}
                    onChange={(e) =>
                      updateVars(
                        activeProfile.variables.map((x, i) =>
                          i === idx ? { ...x, value: e.target.value } : x
                        )
                      )
                    }
                    placeholder={dict.valueLabel}
                    className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-transparent text-slate-100 outline-none"
                  />
                  {v.secret && (
                    <button
                      type="button"
                      onClick={() => setRevealed((prev) => ({ ...prev, [rowKey]: !isRevealed }))}
                      aria-label={dict.revealSecret}
                      className="px-2 text-slate-400 hover:text-indigo-400 cursor-pointer"
                    >
                      {isRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  )}
                </div>
                <label className="text-[11px] text-slate-400 flex items-center gap-1 shrink-0 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={v.secret}
                    onChange={(e) =>
                      updateVars(
                        activeProfile.variables.map((x, i) =>
                          i === idx ? { ...x, secret: e.target.checked } : x
                        )
                      )
                    }
                    className="accent-amber-500"
                  />
                  <span>{dict.envSecret}</span>
                </label>
                <button
                  type="button"
                  onClick={() =>
                    updateVars(activeProfile.variables.filter((_, i) => i !== idx))
                  }
                  aria-label={dict.removeRow}
                  className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}

          {activeProfile && (
            <button
              type="button"
              onClick={() =>
                updateVars([
                  ...activeProfile.variables,
                  { key: "", value: "", secret: false, enabled: true },
                ])
              }
              className="px-2.5 py-1 text-xs text-indigo-400 hover:bg-indigo-950 rounded border border-dashed border-indigo-500/40 inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{dict.addRow}</span>
            </button>
          )}
        </div>

        <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".env,.json,.txt"
              onChange={(e) => {
                void handleImportFile(e.target.files?.[0]);
                e.target.value = "";
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 hover:text-indigo-400 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-indigo-400" />
              <span>{dict.envImportBtn}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportDotEnv()}
              className="px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 hover:text-indigo-400 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-indigo-400" />
              <span>{dict.envExportBtn}</span>
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 cursor-pointer"
            >
              {dict.cancel}
            </button>
            <button
              type="button"
              onClick={async () => {
                await onSave(draft);
                onClose();
              }}
              className="px-3.5 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold cursor-pointer"
            >
              {dict.saveChanges}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
