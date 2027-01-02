import { AlertCircle, Code2, FolderCog, ListFilter, Shield, X } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { AuthConfig, CollectionFile, KeyValueItem } from "../../types/api";
import type { FolderConfig } from "../../types/v100";
import { COMMON_HEADER_NAMES, COMMON_HEADER_VALUES } from "../../utils/httpHeadersCatalog";
import { CodeEditorPro } from "../http/CodeEditorPro";
import { KeyValueEditor } from "../KeyValueEditor";

export interface FolderSettingsModalProps {
  dict: I18nDict;
  collection: CollectionFile;
  folderPath: string;
  initialConfig?: FolderConfig | null;
  onSave: (folderPath: string, config: FolderConfig) => Promise<void>;
  onClose: () => void;
}

type FolderTab = "auth" | "headers" | "scripts";
type FolderAuthKind = "inherit" | "none" | "bearer" | "basic" | "api_key";

const TAB_ORDER: readonly FolderTab[] = ["auth", "headers", "scripts"];
const INPUT_CLS = "w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function FolderSettingsModal({
  dict, collection, folderPath, initialConfig, onSave, onClose,
}: FolderSettingsModalProps) {
  const titleId = useId();
  const tabIdPrefix = useId();
  const backdropDownRef = useRef(false);
  const [tab, setTab] = useState<FolderTab>("auth");
  const [description, setDescription] = useState(() => initialConfig?.description ?? "");
  const [auth, setAuth] = useState<AuthConfig>(() => initialConfig?.auth ? structuredClone(initialConfig.auth) : { type: "inherit" });
  const [headers, setHeaders] = useState<KeyValueItem[]>(() => structuredClone(initialConfig?.headers ?? []));
  const [preRequestScript, setPreRequestScript] = useState(() => initialConfig?.preRequestScript ?? "");
  const [postResponseScript, setPostResponseScript] = useState(() => initialConfig?.postResponseScript ?? "");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !saving) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saving, onClose]);

  const setAuthKind = (kind: FolderAuthKind) => {
    if (auth.type === kind) return;
    if (kind === "inherit") setAuth({ type: "inherit" });
    else if (kind === "none") setAuth({ type: "none" });
    else if (kind === "bearer") setAuth({ type: "bearer", token: "" });
    else if (kind === "basic") setAuth({ type: "basic", username: "", password: "" });
    else setAuth({ type: "api_key", key: "X-API-Key", value: "", in_location: "header" });
  };

  const handleTabKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, current: FolderTab) => {
    const idx = TAB_ORDER.indexOf(current);
    const nextIdx =
      e.key === "ArrowRight" ? (idx + 1) % TAB_ORDER.length :
      e.key === "ArrowLeft" ? (idx - 1 + TAB_ORDER.length) % TAB_ORDER.length :
      e.key === "Home" ? 0 : e.key === "End" ? TAB_ORDER.length - 1 : -1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const nextTab = TAB_ORDER[nextIdx];
      if (nextTab) { setTab(nextTab); document.getElementById(`${tabIdPrefix}-tab-${nextTab}`)?.focus(); }
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const cleanedHeaders = headers.filter((h) => h.key.trim().length > 0 || h.value.trim().length > 0);
      await onSave(folderPath, {
        folderPath, auth, headers: cleanedHeaders,
        preRequestScript: preRequestScript.trim() ? preRequestScript : undefined,
        postResponseScript: postResponseScript.trim() ? postResponseScript : undefined,
        description: description.trim() || undefined,
      });
      onClose();
    } catch (err) {
      setSaveError(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const authOptions: readonly { kind: FolderAuthKind; label: string }[] = [
    { kind: "inherit", label: tr(dict, "folderSettingsAuthInherit", "Inherit from Parent") },
    { kind: "none", label: tr(dict, "authNone", "No Auth") },
    { kind: "bearer", label: tr(dict, "authBearer", "Bearer Token") },
    { kind: "basic", label: tr(dict, "authBasic", "Basic Auth") },
    { kind: "api_key", label: tr(dict, "authApiKey", "API Key") },
  ];
  const enabledHeaderCount = headers.filter((h) => h.enabled && h.key.trim()).length;
  const hasScripts = Boolean(preRequestScript.trim() || postResponseScript.trim());
  const tabs = [
    { id: "auth" as const, label: tr(dict, "folderSettingsTabAuth", "Auth"), icon: Shield, badge: auth.type !== "inherit" ? auth.type : null },
    { id: "headers" as const, label: tr(dict, "folderSettingsTabHeaders", "Headers"), icon: ListFilter, badge: enabledHeaderCount > 0 ? String(enabledHeaderCount) : null },
    { id: "scripts" as const, label: tr(dict, "folderSettingsTabScripts", "Scripts"), icon: Code2, badge: hasScripts ? "●" : null },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onPointerDown={(e) => { backdropDownRef.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (backdropDownRef.current && e.target === e.currentTarget && !saving) onClose(); backdropDownRef.current = false; }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[86vh] text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <FolderCog className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100 shrink-0">{tr(dict, "folderSettingsTitle", "Folder Settings")}</h3>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 truncate max-w-80">{collection.name} / {folderPath}</span>
          </div>
          <button type="button" onClick={onClose} aria-label={tr(dict, "close", "Close")} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/60 space-y-2">
          <div className="text-[11px] text-slate-400 flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-indigo-300">{tr(dict, "folderSettingsInheritanceLabel", "Inheritance")}:</span>
            <span className="font-mono text-slate-300">{tr(dict, "folderSettingsInheritanceChain", "Collection → Parent Folder → Child Folder → Request")}</span>
          </div>
          <input
            value={description} onChange={(e) => setDescription(e.target.value)}
            placeholder={tr(dict, "folderSettingsDescPh", "Optional folder description or usage notes...")}
            aria-label={tr(dict, "folderSettingsDescLabel", "Folder description")}
            className="w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-800 bg-slate-950 text-slate-100 placeholder:text-slate-500 outline-none focus:border-indigo-500"
          />
        </div>

        <div role="tablist" aria-label={tr(dict, "folderSettingsTabsLabel", "Folder configuration sections")} className="px-4 border-b border-slate-800 bg-slate-900/90 flex items-center gap-1">
          {tabs.map(({ id, label, icon: Icon, badge }) => {
            const selected = tab === id;
            return (
              <button
                key={id} id={`${tabIdPrefix}-tab-${id}`} type="button" role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1}
                onClick={() => setTab(id)} onKeyDown={(e) => handleTabKeyDown(e, id)}
                className={`px-3 py-2.5 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer border-b-2 transition-colors ${selected ? "border-indigo-400 text-indigo-300" : "border-transparent text-slate-400 hover:text-slate-200"}`}
              >
                <Icon className="w-3.5 h-3.5" /><span>{label}</span>
                {badge && <span className="px-1.5 py-0.2 rounded bg-slate-800 font-mono text-[10px] text-emerald-300">{badge}</span>}
              </button>
            );
          })}
        </div>

        <div role="tabpanel" aria-labelledby={`${tabIdPrefix}-tab-${tab}`} className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-4">
          {tab === "auth" && (
            <div className="space-y-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                {authOptions.map(({ kind, label }) => (
                  <button key={kind} type="button" aria-pressed={auth.type === kind} onClick={() => setAuthKind(kind)} className={`px-2.5 py-1 rounded-md text-xs border cursor-pointer ${auth.type === kind ? "bg-indigo-500 text-white border-indigo-500 font-medium" : "bg-slate-950 text-slate-300 border-slate-700 hover:border-slate-500"}`}>
                    {label}
                  </button>
                ))}
              </div>
              {auth.type === "inherit" && (
                <p className="text-[11px] text-slate-400 rounded-lg border border-slate-800 bg-slate-950/60 p-3">{tr(dict, "folderSettingsAuthInheritHint", "Endpoints in this folder inherit authentication from the nearest parent folder or collection.")}</p>
              )}
              {auth.type === "none" && (
                <p className="text-[11px] text-slate-400 rounded-lg border border-slate-800 bg-slate-950/60 p-3">{tr(dict, "folderSettingsAuthNoneHint", "Inherited collection or parent-folder authentication will be disabled for endpoints under this folder.")}</p>
              )}
              {auth.type === "bearer" && (
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-300 font-medium">{tr(dict, "authBearer", "Bearer Token")}</span>
                  <input value={auth.token} onChange={(e) => setAuth({ type: "bearer", token: e.target.value })} placeholder="{{apiToken}}" className={INPUT_CLS} />
                </label>
              )}
              {auth.type === "basic" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-300 font-medium">{tr(dict, "authUsername", "Username")}</span>
                    <input value={auth.username} onChange={(e) => setAuth({ ...auth, username: e.target.value })} placeholder={tr(dict, "authUsername", "Username")} className={INPUT_CLS} />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[11px] text-slate-300 font-medium">{tr(dict, "authPassword", "Password")}</span>
                    <input type="password" value={auth.password} onChange={(e) => setAuth({ ...auth, password: e.target.value })} placeholder={tr(dict, "authPassword", "Password")} className={INPUT_CLS} />
                  </label>
                </div>
              )}
              {auth.type === "api_key" && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <input value={auth.key} onChange={(e) => setAuth({ ...auth, key: e.target.value })} placeholder="X-API-Key" aria-label={tr(dict, "keyLabel", "Key")} className={INPUT_CLS} />
                  <input value={auth.value} onChange={(e) => setAuth({ ...auth, value: e.target.value })} placeholder="{{apiKey}}" aria-label={tr(dict, "valueLabel", "Value")} className={INPUT_CLS} />
                  <select value={auth.in_location} onChange={(e) => setAuth({ ...auth, in_location: e.target.value === "query" ? "query" : "header" })} aria-label={tr(dict, "folderSettingsApiKeyLoc", "Add to")} className="px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 cursor-pointer">
                    <option value="header">{tr(dict, "locationHeader", "Header")}</option>
                    <option value="query">{tr(dict, "locationQuery", "Query")}</option>
                  </select>
                </div>
              )}
            </div>
          )}

          {tab === "headers" && (
            <div className="space-y-2.5">
              <p className="text-[11px] text-slate-400">{tr(dict, "folderSettingsHeadersHint", "Shared headers automatically apply to every request in this folder. Child folder or request headers with the same name override these values.")}</p>
              <KeyValueEditor
                items={headers} onChange={setHeaders}
                keyPlaceholder={tr(dict, "headerNamePlaceholder", "Header")} valuePlaceholder={tr(dict, "valueLabel", "Value")}
                addLabel={tr(dict, "addRow", "Add Row")} removeLabel={tr(dict, "removeRow", "Remove row")}
                bulkEditLabel={tr(dict, "bulkEdit", "Bulk Edit")} keyValueLabel={tr(dict, "keyValueEdit", "Key-Value")}
                bulkPlaceholder={tr(dict, "bulkEditPlaceholder", "One per line: key: value")}
                keySuggestions={COMMON_HEADER_NAMES} valueSuggestions={COMMON_HEADER_VALUES}
              />
            </div>
          )}

          {tab === "scripts" && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
                    <span>{tr(dict, "folderSettingsPreScript", "Pre-Request Script")}</span>
                    {preRequestScript.trim() && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                  </span>
                  <span className="text-[11px] text-slate-500">{tr(dict, "folderSettingsPreScriptHint", "Runs before child folders & requests")}</span>
                </div>
                <CodeEditorPro dict={dict} value={preRequestScript} onChange={setPreRequestScript} language="javascript" minRows={6} placeholder={tr(dict, "folderSettingsPreScriptPh", "// pm.environment.set('folderToken', '...')")} />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
                    <span>{tr(dict, "folderSettingsPostScript", "Post-Response Script")}</span>
                    {postResponseScript.trim() && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                  </span>
                  <span className="text-[11px] text-slate-500">{tr(dict, "folderSettingsPostScriptHint", "Runs after responses for requests in this folder")}</span>
                </div>
                <CodeEditorPro dict={dict} value={postResponseScript} onChange={setPostResponseScript} language="javascript" minRows={6} placeholder={tr(dict, "folderSettingsPostScriptPh", "// pm.test('status 200', () => pm.expect(pm.response.code).to.eql(200))")} />
              </div>
            </div>
          )}
        </div>

        {saveError && (
          <div role="alert" className="mx-4 mb-2 p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/70 text-rose-300 text-xs font-mono flex items-center gap-2 break-all">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" /><span>{saveError}</span>
          </div>
        )}

        <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-end gap-2">
          <button type="button" disabled={saving} onClick={onClose} className="px-3 py-1.5 rounded-md border border-slate-700 text-slate-300 hover:border-slate-500 disabled:opacity-40 cursor-pointer">{tr(dict, "cancel", "Cancel")}</button>
          <button type="button" disabled={saving} onClick={() => void handleSave()} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">
            {saving ? tr(dict, "folderSettingsSaving", "Saving...") : tr(dict, "saveChanges", "Save Changes")}
          </button>
        </div>
      </div>
    </div>
  );
}
