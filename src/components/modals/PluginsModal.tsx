import { Blocks, Download, Globe, Loader2, Plus, Save, ShieldAlert, ShieldCheck, Sparkles, Trash2, Upload, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { fmt, type I18nDict } from "../../i18n";
import { extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import { pluginFetchCatalog } from "../../services/v060Bridge";
import type { PluginHookPhase, WorkspacePlugin } from "../../types/v030";
import type { PluginRegistryCategory } from "../../types/v040";
import type { RemotePluginCatalogResult, RemotePluginItem } from "../../types/v060";
import { PLUGIN_REGISTRY_CATALOG, toWorkspacePlugin } from "../../utils/pluginRegistry";

const INPUT_CLS = "w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fallback: string): string => (dict as Record<string, string>)[key] || fallback;

function phaseMeta(phase: PluginHookPhase): { label: string; cls: string } {
  if (phase === "after_response") return { label: "After", cls: "bg-emerald-950 text-emerald-300 border-emerald-500/30" };
  if (phase === "both") return { label: "Both", cls: "bg-amber-950 text-amber-300 border-amber-500/30" };
  return { label: "Before", cls: "bg-indigo-950 text-indigo-300 border-indigo-500/30" };
}

function normalizePhase(raw: unknown): PluginHookPhase {
  return raw === "after_response" || raw === "post_response" ? "after_response" : raw === "both" ? "both" : "before_request";
}

function parseImportedPlugin(raw: string): WorkspacePlugin {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Plugin JSON must be an object");
  const rec = parsed as Record<string, unknown>;
  return {
    id: `plg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : "Imported Plugin",
    version: typeof rec.version === "string" && rec.version.trim() ? rec.version.trim() : "1.0.0",
    description: typeof rec.description === "string" ? rec.description : "",
    author: typeof rec.author === "string" ? rec.author : "Local",
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : true,
    phase: normalizePhase(rec.phase),
    code: typeof rec.code === "string" ? rec.code : "",
    updatedAt: Date.now(),
  };
}

export interface PluginsModalProps {
  dict: I18nDict;
  plugins: WorkspacePlugin[];
  onSavePlugin: (plugin: WorkspacePlugin) => Promise<void>;
  onDeletePlugin: (id: string) => Promise<void>;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export function PluginsModal({ dict, plugins, onSavePlugin, onDeletePlugin, onNotify, onClose }: PluginsModalProps) {
  const titleId = useId();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [selectedId, setSelectedId] = useState<string>(() => plugins[0]?.id ?? "");
  const [draft, setDraft] = useState<WorkspacePlugin | null>(() => (plugins[0] ? { ...plugins[0] } : null));
  const [drawer, setDrawer] = useState<"none" | "templates" | "remote" | "import">("none");
  const [registryCat, setRegistryCat] = useState<"all" | PluginRegistryCategory>("all");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteResult, setRemoteResult] = useState<RemotePluginCatalogResult | null>(null);
  const [importText, setImportText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!selectedId && plugins[0]) { setSelectedId(plugins[0].id); setDraft({ ...plugins[0] }); }
  }, [plugins, selectedId]);

  const selectPlugin = (plugin: WorkspacePlugin) => { setSelectedId(plugin.id); setDraft({ ...plugin }); };

  const persist = async (plugin: WorkspacePlugin, toast: string) => {
    setSaving(true);
    try {
      const next = { ...plugin, updatedAt: Date.now() };
      await onSavePlugin(next);
      setSelectedId(next.id);
      setDraft(next);
      onNotify(toast);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleNewPlugin = () => {
    const fresh: WorkspacePlugin = {
      id: `plg-${Date.now().toString(36)}`, name: `Custom Plugin ${plugins.length + 1}`, version: "1.0.0",
      description: "", author: "Local", enabled: true, phase: "before_request",
      code: '// ctx.setHeader("X-Custom", "1");\n// ctx.log("Running plugin", ctx.request.url);', updatedAt: Date.now(),
    };
    setSelectedId(fresh.id);
    setDraft(fresh);
  };

  const handleInstallCatalog = async (slug: string) => {
    const item = PLUGIN_REGISTRY_CATALOG.find((x) => x.slug === slug);
    if (!item) return;
    setDrawer("none");
    await persist(toWorkspacePlugin(item), tr(dict, "pluginsTemplateInstalled", "Plugin installed from catalog"));
  };

  const handleFetchRemote = async () => {
    if (!remoteUrl.trim() || remoteLoading) return;
    setRemoteLoading(true);
    try {
      const res = await pluginFetchCatalog(remoteUrl.trim());
      setRemoteResult(res);
      if (!res.ok && res.error) onNotify(res.error);
    } catch (err) { onNotify(extractErrorMessage(err)); } finally { setRemoteLoading(false); }
  };

  const handleInstallRemote = async (item: RemotePluginItem) => {
    const existing = plugins.find((p) => p.id === `remote-${item.slug}` || p.name === item.name);
    const plugin: WorkspacePlugin = {
      id: existing?.id ?? `remote-${item.slug}`, name: item.name, version: item.version || "1.0.0",
      description: item.slot ? `[${item.slot}] ${item.description}` : item.description,
      author: item.author || "Marketplace", enabled: existing?.enabled ?? true,
      phase: normalizePhase(item.phase), code: item.code, updatedAt: Date.now(),
    };
    await persist(plugin, existing ? tr(dict, "pluginsRemoteUpdated", "Plugin updated") : tr(dict, "pluginsRemoteInstalled", "Plugin installed"));
  };

  const handleImportJson = async (raw: string) => {
    if (!raw.trim()) return;
    try {
      const imported = parseImportedPlugin(raw);
      setImportText("");
      setDrawer("none");
      await persist(imported, tr(dict, "pluginsImportedToast", "Plugin imported"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleDelete = async (id: string) => {
    try {
      await onDeletePlugin(id);
      if (selectedId === id) {
        const next = plugins.find((p) => p.id !== id) ?? null;
        setSelectedId(next?.id ?? "");
        setDraft(next ? { ...next } : null);
      }
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleExport = async () => {
    if (!draft) return;
    const slug = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "plugin";
    try {
      const saved = await saveTextWithDialog(`${slug}.apiforge-plugin.json`, JSON.stringify(draft, null, 2));
      if (saved) onNotify(fmt(dict.toastSavedFile, { file: saved }));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const toggleDrawer = (next: "templates" | "remote" | "import") => setDrawer((cur) => (cur === next ? "none" : next));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-5xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col h-[84vh] text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Blocks className="w-4 h-4 text-indigo-400" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">{tr(dict, "pluginsModalTitle", "Local Plugins & Extensions")}</h3>
            <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[11px] text-slate-300">{plugins.length}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button type="button" onClick={handleNewPlugin} className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"><Plus className="w-3.5 h-3.5" /><span>{tr(dict, "pluginsNewBtn", "New Plugin")}</span></button>
            <button type="button" aria-expanded={drawer === "templates"} onClick={() => toggleDrawer("templates")} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"><Sparkles className="w-3.5 h-3.5 text-amber-400" /><span>{tr(dict, "pluginsTemplatesBtn", "Templates")}</span></button>
            <button type="button" aria-expanded={drawer === "remote"} onClick={() => toggleDrawer("remote")} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"><Globe className="w-3.5 h-3.5 text-emerald-400" /><span>{tr(dict, "pluginsRemoteCatalogBtn", "Remote Catalog")}</span></button>
            <button type="button" aria-expanded={drawer === "import"} onClick={() => toggleDrawer("import")} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"><Upload className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "pluginsImportJson", "Import JSON")}</span></button>
            <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
        </div>

        {drawer === "templates" && (
          <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/75 space-y-2 max-h-56 overflow-y-auto">
            <div className="flex items-center gap-1.5 flex-wrap">
              {(["all", "auth", "security", "performance", "data", "inspector"] as const).map((cat) => (
                <button key={cat} type="button" onClick={() => setRegistryCat(cat)} className={`px-2 py-0.5 rounded text-[11px] uppercase cursor-pointer border ${registryCat === cat ? "bg-indigo-500 text-white border-indigo-500 font-semibold" : "border-slate-700 bg-slate-900 text-slate-300"}`}>{cat}</button>
              ))}
              <span className="text-[10px] text-slate-400 ms-auto">{PLUGIN_REGISTRY_CATALOG.length} {tr(dict, "pluginsRegistryCount", "curated plugins")}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {PLUGIN_REGISTRY_CATALOG.filter((i) => registryCat === "all" || i.category === registryCat).map((item) => (
                <button key={item.slug} type="button" disabled={saving} onClick={() => void handleInstallCatalog(item.slug)} className="p-2 rounded-lg border border-slate-700 bg-slate-900 hover:border-indigo-500/60 text-left cursor-pointer space-y-0.5">
                  <div className="flex items-center justify-between gap-1"><span className="font-semibold text-slate-100 truncate">{item.name}</span><span className="px-1 py-0.2 rounded bg-slate-800 text-[9px] uppercase text-indigo-300 font-mono shrink-0">{item.category}</span></div>
                  <div className="text-[10px] text-slate-400 line-clamp-2">{item.description}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {drawer === "remote" && (
          <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/80 space-y-2 max-h-64 overflow-y-auto">
            <div className="flex items-center gap-2">
              <input value={remoteUrl} onChange={(e) => setRemoteUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void handleFetchRemote(); }} placeholder={tr(dict, "pluginsRemoteUrlPlaceholder", "https://plugins.example.com/catalog.json or inline JSON")} className={`${INPUT_CLS} font-mono`} />
              <button type="button" disabled={remoteLoading || !remoteUrl.trim()} onClick={() => void handleFetchRemote()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer">
                {remoteLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}<span>{tr(dict, "pluginsRemoteFetchBtn", "Fetch")}</span>
              </button>
            </div>
            {remoteResult && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
                  <span>{remoteResult.summary}</span>
                  <span className="text-emerald-300">{remoteResult.verifiedCount}/{remoteResult.plugins.length} {tr(dict, "pluginsVerifiedLabel", "Verified")}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {remoteResult.plugins.map((item) => {
                    const installed = plugins.some((p) => p.id === `remote-${item.slug}` || p.name === item.name);
                    return (
                      <div key={item.slug} className="p-2 rounded-lg border border-slate-700 bg-slate-900 space-y-1.5">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-semibold text-slate-100 truncate">{item.name} <span className="text-[10px] font-mono text-slate-400">v{item.version}</span></span>
                          <span className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold inline-flex items-center gap-0.5 shrink-0 ${item.verified ? "bg-emerald-950 border-emerald-500/40 text-emerald-300" : "bg-amber-950 border-amber-500/40 text-amber-300"}`}>
                            {item.verified ? <ShieldCheck className="w-2.5 h-2.5" /> : <ShieldAlert className="w-2.5 h-2.5" />}
                            <span>{item.verified ? tr(dict, "pluginsVerifiedLabel", "Verified") : tr(dict, "pluginsUnverifiedLabel", "Unverified")}</span>
                          </span>
                        </div>
                        <div className="flex items-center gap-1 flex-wrap font-mono text-[9px]">
                          <span className="px-1 py-0.2 rounded bg-slate-800 text-indigo-300 uppercase">{item.category || "hook"}</span>
                          {item.slot && <span className="px-1 py-0.2 rounded bg-violet-950 border border-violet-500/40 text-violet-300">{item.slot}</span>}
                        </div>
                        <div className="text-[10px] text-slate-400 line-clamp-2">{item.description}</div>
                        <button type="button" disabled={saving} onClick={() => void handleInstallRemote(item)} className="w-full py-1 rounded border border-indigo-500/50 bg-indigo-950/60 hover:bg-indigo-500 text-indigo-200 hover:text-white font-semibold cursor-pointer">
                          {installed ? tr(dict, "pluginsUpdateBtn", "Update") : tr(dict, "pluginsInstallBtn", "Install")}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {drawer === "import" && (
          <div className="px-4 py-2.5 border-b border-slate-800 bg-indigo-950/20 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-300">{tr(dict, "pluginsImportHint", "Paste plugin JSON or load a .json file:")}</span>
              <div className="flex items-center gap-1.5">
                <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then((t) => handleImportJson(t)); e.target.value = ""; }} />
                <button type="button" onClick={() => fileRef.current?.click()} className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 cursor-pointer">{dict.importFromFile}</button>
                <button type="button" disabled={!importText.trim() || saving} onClick={() => void handleImportJson(importText)} className="px-2.5 py-1 rounded bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">{dict.apply}</button>
              </div>
            </div>
            <textarea rows={3} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder='{"name":"My Plugin","phase":"before_request","code":"ctx.setHeader(\"X-Demo\",\"1\");"}' className={`${INPUT_CLS} font-mono`} />
          </div>
        )}

        <div className="flex-1 grid grid-cols-1 md:grid-cols-[260px_1fr] min-h-0 divide-y md:divide-y-0 md:divide-x divide-slate-800">
          <div className="overflow-y-auto p-3 space-y-1.5 bg-slate-950/50">
            {plugins.length === 0 ? (
              <div className="py-10 text-center text-slate-500">{tr(dict, "pluginsEmptyList", "No plugins installed. Create one or pick a built-in template.")}</div>
            ) : plugins.map((p) => {
              const pm = phaseMeta(p.phase);
              return (
                <div key={p.id} onClick={() => selectPlugin(p)} className={`p-2 rounded-lg border cursor-pointer space-y-1.5 ${selectedId === p.id ? "border-indigo-500/60 bg-indigo-950/50 text-slate-100" : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"}`}>
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-semibold truncate">{p.name}</span>
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button type="button" role="switch" aria-checked={p.enabled} aria-label={p.name} onClick={() => void onSavePlugin({ ...p, enabled: !p.enabled, updatedAt: Date.now() })} className={`w-7 h-4 rounded-full p-0.5 transition-colors cursor-pointer ${p.enabled ? "bg-indigo-500" : "bg-slate-700"}`}>
                        <span className={`block w-3 h-3 rounded-full bg-white transition-transform ${p.enabled ? "translate-x-3" : ""}`} />
                      </button>
                      <button type="button" onClick={() => void handleDelete(p.id)} aria-label={dict.removeRow} className="p-0.5 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] font-mono"><span className={`px-1.5 py-0.5 rounded border ${pm.cls}`}>{pm.label}</span><span className="text-slate-400">v{p.version}</span></div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-col min-h-0 p-3 gap-2.5 overflow-y-auto">
            {!draft ? (
              <div className="flex-1 flex items-center justify-center text-slate-500">{tr(dict, "pluginsSelectHint", "Select a plugin or click New Plugin to author a local hook.")}</div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <label className="sm:col-span-5 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "pluginsName", "Name")}</span><input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={INPUT_CLS} /></label>
                  <label className="sm:col-span-3 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "pluginsVersion", "Version")}</span><input value={draft.version} onChange={(e) => setDraft({ ...draft, version: e.target.value })} className={`${INPUT_CLS} font-mono`} /></label>
                  <label className="sm:col-span-4 space-y-1">
                    <span className="block text-[11px] text-slate-400">{tr(dict, "pluginsPhase", "Hook Phase")}</span>
                    <select value={draft.phase} onChange={(e) => setDraft({ ...draft, phase: e.target.value as PluginHookPhase })} className={INPUT_CLS}>
                      <option value="before_request" className="bg-slate-900">Before Request</option>
                      <option value="after_response" className="bg-slate-900">After Response</option>
                      <option value="both" className="bg-slate-900">Both</option>
                    </select>
                  </label>
                </div>
                <label className="space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "pluginsDescription", "Description")}</span><input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder={tr(dict, "schemaDescPlaceholder", "Short description...")} className={INPUT_CLS} /></label>
                <div className="px-2.5 py-1.5 rounded-md border border-slate-800 bg-slate-950/70 font-mono text-[10px] text-slate-400">
                  API: <span className="text-indigo-300">ctx.setHeader(k, v)</span> · <span className="text-indigo-300">ctx.setQueryParam(k, v)</span> · <span className="text-violet-300">ctx.renderWidget({"{ title, badges, metrics, rows }"})</span> · <span className="text-emerald-300">ctx.request/response</span> · <span className="text-amber-300">ctx.env</span>
                </div>
                <textarea value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} spellCheck={false} aria-label={tr(dict, "pluginsCodeEditor", "Hook Script")} className="flex-1 min-h-48 w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-none" />
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button type="button" onClick={() => void handleExport()} className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1.5 cursor-pointer"><Download className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "pluginsExportJson", "Export JSON")}</span></button>
                  <button type="button" disabled={saving || !draft.name.trim()} onClick={() => void persist(draft, tr(dict, "pluginsSavedToast", "Plugin saved"))} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"><Save className="w-3.5 h-3.5" /><span>{dict.save}</span></button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
