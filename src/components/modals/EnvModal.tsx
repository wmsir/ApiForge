import { Download, Globe2, Grid, List, Plus, Trash2, Upload, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { fmt, type I18nDict } from "../../i18n";
import { extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import type { EnvVariable, EnvironmentsFile, Locale } from "../../types/api";
import { exportDotEnv, mergeEnvVariables, parseEnvOrPostman } from "../../utils/envPortability";
import { DynamicVarPopover } from "../http/DynamicVarPopover";
import { ConfirmModal } from "./ConfirmModal";
import { EnvMatrixView } from "./EnvMatrixView";
import { EnvVarRow } from "./EnvVarRow";

interface EnvModalProps {
  dict: I18nDict;
  locale: Locale;
  environments: EnvironmentsFile;
  initialView?: "editor" | "matrix";
  onSave: (next: EnvironmentsFile) => Promise<void>;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

export function EnvModal({ dict, locale, environments, initialView = "editor", onSave, onNotify, onClose }: EnvModalProps) {
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<EnvironmentsFile>(() => structuredClone(environments));
  const [viewMode, setViewMode] = useState<"editor" | "matrix">(initialView);
  const [tabId, setTabId] = useState<string>(environments.activeId || environments.profiles[0]?.id || "dev");
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [addingProfile, setAddingProfile] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDeleteEnv, setConfirmDeleteEnv] = useState(false);
  const tr = (k: string, fb: string) => (dict as Record<string, string>)[k] || fb;

  const isGlobalsTab = tabId === "__globals__";
  const activeProfile = isGlobalsTab
    ? null
    : (draft.profiles.find((p) => p.id === tabId) ?? draft.profiles[0] ?? null);
  const currentVars = isGlobalsTab ? (draft.globals ?? []) : (activeProfile?.variables ?? []);

  const updateVars = (nextVars: EnvVariable[]) => {
    if (isGlobalsTab) {
      setDraft((prev) => ({ ...prev, globals: nextVars }));
      return;
    }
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
    if (!file || (!activeProfile && !isGlobalsTab)) return;
    try {
      const imported = parseEnvOrPostman(await file.text());
      updateVars(mergeEnvVariables(currentVars, imported));
      onNotify?.(fmt(dict.envImportedToast, { count: imported.length }));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const handleExportDotEnv = async () => {
    if (!activeProfile && !isGlobalsTab) return;
    try {
      const slug = isGlobalsTab
        ? "globals"
        : activeProfile!.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "env";
      const content = exportDotEnv(currentVars, true);
      const saved = await saveTextWithDialog(`${slug}.env`, content);
      if (saved) onNotify?.(fmt(dict.toastSavedFile, { file: saved }));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(draft);
      onClose();
    } catch (err) {
      const msg = extractErrorMessage(err);
      setSaveError(msg);
      onNotify?.(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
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
        className={`w-full ${viewMode === "matrix" ? "max-w-5xl" : "max-w-2xl"} rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]`}
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">{dict.envTitle}</h3>
            <div className="inline-flex rounded-md border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
              <button type="button" onClick={() => setViewMode("editor")} className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${viewMode === "editor" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                <List className="w-3 h-3" /><span>{tr("envEditorMode", "Editor")}</span>
              </button>
              <button type="button" onClick={() => setViewMode("matrix")} className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${viewMode === "matrix" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                <Grid className="w-3 h-3" /><span>{tr("envMatrixTitle", "Matrix")}</span>
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <DynamicVarPopover dict={dict} locale={locale} />
            <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {viewMode === "matrix" ? (
          <div className="flex-1 overflow-auto p-3">
            <EnvMatrixView
              dict={dict}
              environments={draft}
              onSaveEnvironments={(next) => { setDraft(next); void onSave(next).then(() => onNotify?.(dict.saveChanges)); }}
              onNotify={onNotify}
            />
          </div>
        ) : (
        <>

        <div className="px-4 pt-3 pb-2 border-b border-slate-800 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setTabId("__globals__")}
                className={`px-3 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                  isGlobalsTab
                    ? "bg-emerald-600 text-white"
                    : "bg-slate-950 text-emerald-400 hover:text-emerald-300 border border-slate-800"
                }`}
              >
                <Globe2 className="w-3 h-3" />
                <span>{dict.envGlobalsTab}</span>
              </button>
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
                onClick={() => setConfirmDeleteEnv(true)}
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
          {isGlobalsTab && (
            <div className="text-[11px] text-slate-400 pb-1">{dict.envGlobalsHint}</div>
          )}
          {currentVars.map((v, idx) => {
            const scopeKey = isGlobalsTab ? "globals" : (activeProfile?.id ?? "env");
            const rowKey = `${scopeKey}-${idx}`;
            const isRevealed = Boolean(revealed[rowKey]);
            return (
              <EnvVarRow
                key={rowKey}
                dict={dict}
                variable={v}
                revealed={isRevealed}
                onToggleReveal={() => setRevealed((prev) => ({ ...prev, [rowKey]: !isRevealed }))}
                onChange={(patch) =>
                  updateVars(currentVars.map((x, i) => (i === idx ? { ...x, ...patch } : x)))
                }
                onRemove={() => updateVars(currentVars.filter((_, i) => i !== idx))}
              />
            );
          })}

          {(activeProfile || isGlobalsTab) && (
            <button
              type="button"
              onClick={() =>
                updateVars([
                  ...currentVars,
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

        {saveError && (
          <div
            role="alert"
            className="mx-4 mb-2 p-2.5 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 text-xs font-mono break-all"
          >
            {saveError}
          </div>
        )}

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
            <button type="button" onClick={onClose} className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 cursor-pointer">{dict.cancel}</button>
            <button type="button" disabled={saving} onClick={() => void handleSave()} className="px-3.5 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white font-semibold cursor-pointer">{dict.saveChanges}</button>
          </div>
        </div>
        </>
        )}
      </div>
    </div>
    {confirmDeleteEnv && activeProfile && (
      <ConfirmModal dict={dict} title={dict.envDeleteProfile} message={dict.confirmDeleteEnv} detail={activeProfile.name} confirmLabel={dict.envDeleteProfile} onConfirm={() => { setConfirmDeleteEnv(false); deleteActiveProfile(); }} onCancel={() => setConfirmDeleteEnv(false)} />
    )}
    </>
  );
}
