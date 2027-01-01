import {
  Boxes, Check, Code2, Copy, FileJson, Plus, RefreshCw, Save, Search, Sparkles, Trash2, X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { CollectionFile } from "../../types/api";
import type { SchemaFieldDef, SchemaFieldType, SchemaModelDef } from "../../types/v050";
import type { GeneratedAssertionRule } from "../../utils/schemaSyncEngine";
import {
  generateMockFromModel, generateServerScaffold, modelToJsonSchema, reverseModelFromJson,
} from "../../utils/schemaModels";
import { SchemaDesignerTab } from "./SchemaDesignerTab";
import { SpecAutoSyncCard } from "./SpecAutoSyncCard";

export interface SchemaModelsModalProps {
  dict: I18nDict; models: SchemaModelDef[]; onSaveModels: (next: SchemaModelDef[]) => void | Promise<void>;
  onClose: () => void; sampleJson?: string; activeCol?: CollectionFile | null; envsJson?: string;
  onSyncRequestBody?: (bodyJson: string) => void; onApplyAssertions?: (rules: GeneratedAssertionRule[]) => void;
}

type ScaffoldTarget = "ts-express" | "go-gin" | "python-fastapi" | "java-jaxrs";
type PreviewTab = "schema" | "mock" | "scaffold";

const INP = "w-full px-2 py-1 text-xs rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

const FIELD_TYPES: readonly SchemaFieldType[] = ["string", "number", "integer", "boolean", "object", "array", "ref"];
const SCAFFOLDS: readonly { id: ScaffoldTarget; label: string }[] = [
  { id: "ts-express", label: "TypeScript (Express)" },
  { id: "go-gin", label: "Go (Gin)" },
  { id: "python-fastapi", label: "Python (FastAPI)" },
  { id: "java-jaxrs", label: "Java (REST)" },
];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

function makeModel(index: number): SchemaModelDef {
  return {
    id: `model-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: `Model${index + 1}`,
    description: "",
    allOfIds: [],
    oneOfIds: [],
    fields: [{ name: "id", type: "string", required: true, example: "usr_001", mockRule: "{{$uuid}}" }],
    updatedAt: Date.now(),
  };
}

export function SchemaModelsModal({
  dict, models, onSaveModels, onClose, sampleJson, activeCol = null, envsJson = "[]", onSyncRequestBody, onApplyAssertions,
}: SchemaModelsModalProps) {
  const titleId = useId();
  const [drafts, setDrafts] = useState<SchemaModelDef[]>(() =>
    models.length > 0 ? structuredClone(models) : [makeModel(0)]
  );
  const [selectedId, setSelectedId] = useState<string>(() => models[0]?.id ?? "");
  const [search, setSearch] = useState("");
  const [previewTab, setPreviewTab] = useState<PreviewTab>("schema");
  const [scaffoldTarget, setScaffoldTarget] = useState<ScaffoldTarget>("ts-express");
  const [scaffoldMethod, setScaffoldMethod] = useState("POST");
  const [scaffoldPath, setScaffoldPath] = useState("/api/v1/resource");
  const [mockTick, setMockTick] = useState(0);
  const [showReverse, setShowReverse] = useState(false);
  const [modalTab, setModalTab] = useState<"models" | "designer" | "sync">("models");
  const [reverseName, setReverseName] = useState("GeneratedModel");
  const [reverseText, setReverseText] = useState(sampleJson ?? '{\n  "id": "ord_1001",\n  "amount": 99.5,\n  "paid": true\n}');
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [savedToast, setSavedToast] = useState(false);

  useEffect(() => {
    if (!selectedId && drafts[0]?.id) setSelectedId(drafts[0].id);
  }, [drafts, selectedId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? drafts.filter((m) => m.name.toLowerCase().includes(q) || m.description.toLowerCase().includes(q)) : drafts;
  }, [drafts, search]);

  const active = useMemo(() => drafts.find((m) => m.id === selectedId) ?? drafts[0] ?? null, [drafts, selectedId]);
  const otherModels = useMemo(() => drafts.filter((m) => m.id !== active?.id), [drafts, active?.id]);

  const patchActive = (fn: (m: SchemaModelDef) => SchemaModelDef) => {
    if (!active) return;
    setDrafts((prev) => prev.map((m) => (m.id === active.id ? { ...fn(m), updatedAt: Date.now() } : m)));
  };

  const toggleComposite = (key: "allOfIds" | "oneOfIds", id: string) => {
    patchActive((m) => {
      const cur = m[key] ?? [];
      const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
      return { ...m, [key]: next };
    });
  };

  const updateField = (idx: number, patch: Partial<SchemaFieldDef>) => {
    patchActive((m) => ({
      ...m,
      fields: m.fields.map((f, i) => (i === idx ? { ...f, ...patch } : f)),
    }));
  };

  const handleReverse = () => {
    setErrMsg(null);
    try {
      const parsed: unknown = JSON.parse(reverseText);
      const created = reverseModelFromJson(reverseName.trim() || "ReversedModel", parsed);
      setDrafts((prev) => [...prev, created]);
      setSelectedId(created.id);
      setShowReverse(false);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : tr(dict, "schemaInvalidJson", "Invalid JSON sample"));
    }
  };

  const handleSave = async () => {
    await onSaveModels(drafts);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 1400);
  };

  const previewText = useMemo(() => {
    if (!active) return "";
    void mockTick;
    try {
      if (previewTab === "schema") return JSON.stringify(modelToJsonSchema(active, drafts), null, 2);
      if (previewTab === "mock") return JSON.stringify(generateMockFromModel(active, drafts), null, 2);
      return generateServerScaffold(active, scaffoldTarget, scaffoldPath.trim() || "/api/v1/resource", scaffoldMethod, drafts);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, [active, drafts, previewTab, mockTick, scaffoldTarget, scaffoldPath, scaffoldMethod]);

  const handleCopyPreview = () => {
    void copyTextToClipboard(previewText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-6xl h-[88vh] rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Boxes className="w-4 h-4 text-emerald-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">{tr(dict, "schemaStudioTitle", "Schema Models Studio")}</h3>
            <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-slate-300">{drafts.length}</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setShowReverse((v) => !v)} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>{tr(dict, "schemaReverseBtn", "Reverse from Sample JSON")}</span>
            </button>
            <button type="button" onClick={() => void handleSave()} className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {savedToast ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
              <span>{savedToast ? tr(dict, "lifecycleSaved", "Saved") : dict.save}</span>
            </button>
            <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
        </div>

        {showReverse && (
          <div className="px-4 py-3 border-b border-slate-800 bg-slate-950/80 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <input value={reverseName} onChange={(e) => setReverseName(e.target.value)} placeholder={tr(dict, "schemaModelName", "Model Name")} className="w-48 px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-100 font-mono text-xs" />
              <button type="button" onClick={handleReverse} className="px-3 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer">{tr(dict, "schemaReverseApply", "Generate Model")}</button>
              <button type="button" onClick={() => setShowReverse(false)} className="px-2 py-1 rounded border border-slate-700 text-slate-300 cursor-pointer">{dict.cancel}</button>
              {errMsg && <span className="text-rose-400 font-mono text-[11px]">{errMsg}</span>}
            </div>
            <textarea rows={4} value={reverseText} onChange={(e) => setReverseText(e.target.value)} className={`${INP} font-mono resize-y`} />
          </div>
        )}

        <div className="px-4 py-1.5 border-b border-slate-800 bg-slate-950/60 flex items-center gap-1.5 text-[11px]">
          {(["models", "designer", "sync"] as const).map((t) => (
            <button key={t} type="button" onClick={() => setModalTab(t)} className={`px-2.5 py-1 rounded-md border font-semibold cursor-pointer ${modalTab === t ? "border-indigo-500 bg-indigo-950 text-indigo-200" : "border-transparent text-slate-400 hover:text-slate-200"}`}>
              {t === "models" ? tr(dict, "schemaModelsTab", "Data Models") : t === "designer" ? tr(dict, "schemaDesignerTab", "Schema-First, Docs & Git") : tr(dict, "specAutoSyncTab", "Remote Spec Sync")}
            </button>
          ))}
        </div>

        {modalTab === "designer" && (
          <div className="flex-1 overflow-y-auto p-4 min-h-0"><SchemaDesignerTab dict={dict} activeCol={activeCol} envsJson={envsJson} onSyncRequestBody={onSyncRequestBody} onApplyAssertions={onApplyAssertions} /></div>
        )}
        {modalTab === "sync" && (
          <div className="flex-1 overflow-y-auto p-4 min-h-0"><SpecAutoSyncCard dict={dict} activeCol={activeCol} /></div>
        )}
        {modalTab === "models" && (
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
          <div className="lg:col-span-3 flex flex-col min-h-0 bg-slate-950/50">
            <div className="p-2.5 border-b border-slate-800 space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr(dict, "schemaSearchPh", "Search models...")} className={`${INP} pl-7`} />
              </div>
              <button type="button" onClick={() => { const m = makeModel(drafts.length); setDrafts((p) => [...p, m]); setSelectedId(m.id); }} className="w-full py-1.5 rounded-md border border-indigo-500/40 bg-indigo-950/60 text-indigo-200 hover:bg-indigo-500 hover:text-white font-semibold inline-flex items-center justify-center gap-1 cursor-pointer">
                <Plus className="w-3.5 h-3.5" /><span>{tr(dict, "schemaNewModel", "New Model")}</span>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {filtered.map((m) => (
                <div key={m.id} onClick={() => setSelectedId(m.id)} className={`px-2.5 py-2 rounded-lg border cursor-pointer flex items-center justify-between gap-2 ${active?.id === m.id ? "border-indigo-500 bg-indigo-950/60" : "border-slate-800 bg-slate-900/60 hover:border-slate-700"}`}>
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-slate-100 truncate">{m.name}</div>
                    <div className="text-[10px] text-slate-400 truncate">{m.fields.length} {tr(dict, "schemaFieldsCount", "fields")}</div>
                  </div>
                  <button type="button" aria-label={tr(dict, "delete", "Delete")} onClick={(e) => { e.stopPropagation(); setDrafts((p) => p.filter((x) => x.id !== m.id)); }} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-9 flex flex-col min-h-0">
            {active ? (
              <>
                <div className="p-3 border-b border-slate-800 space-y-2.5 bg-slate-950/30">
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input value={active.name} onChange={(e) => patchActive((m) => ({ ...m, name: e.target.value }))} placeholder={tr(dict, "schemaModelName", "Model Name")} className="sm:col-span-4 px-2.5 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100 font-mono font-semibold outline-none focus:border-indigo-500" />
                    <input value={active.description} onChange={(e) => patchActive((m) => ({ ...m, description: e.target.value }))} placeholder={tr(dict, "schemaModelDesc", "Description...")} className="sm:col-span-8 px-2.5 py-1 rounded border border-slate-700 bg-slate-950 text-slate-200 outline-none focus:border-indigo-500" />
                  </div>
                  {otherModels.length > 0 && (
                    <div className="flex items-center gap-4 flex-wrap text-[11px]">
                      {(["allOfIds", "oneOfIds"] as const).map((k) => (
                        <div key={k} className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-semibold text-slate-400">{k === "allOfIds" ? "allOf:" : "oneOf:"}</span>
                          {otherModels.map((om) => {
                            const checked = (active[k] ?? []).includes(om.id);
                            return (
                              <label key={om.id} className={`px-1.5 py-0.5 rounded border inline-flex items-center gap-1 cursor-pointer ${checked ? "border-indigo-500 bg-indigo-950 text-indigo-200" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                                <input type="checkbox" checked={checked} onChange={() => toggleComposite(k, om.id)} className="accent-indigo-500" />
                                <span className="font-mono">{om.name}</span>
                              </label>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-0">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-200">{tr(dict, "schemaFieldsTitle", "Fields")} ({active.fields.length})</span>
                    <button type="button" onClick={() => patchActive((m) => ({ ...m, fields: [...m.fields, { name: `field${m.fields.length + 1}`, type: "string", required: false }] }))} className="px-2 py-1 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-1 cursor-pointer">
                      <Plus className="w-3 h-3" /><span>{tr(dict, "schemaAddField", "Add Field")}</span>
                    </button>
                  </div>
                  <div className="rounded-lg border border-slate-800 overflow-x-auto">
                    <table className="w-full text-[11px] border-collapse">
                      <thead><tr className="bg-slate-950 text-slate-400 border-b border-slate-800 text-left">
                        <th className="px-2 py-1.5">Name</th><th className="px-2 py-1.5">Type</th><th className="px-1.5 py-1.5 text-center">Req</th><th className="px-2 py-1.5">Ref / Example</th><th className="px-2 py-1.5">Mock Rule</th><th className="px-2 py-1.5">Description</th><th className="px-1.5 py-1.5" />
                      </tr></thead>
                      <tbody>
                        {active.fields.map((f, idx) => (
                          <tr key={idx} className="border-b last:border-b-0 border-slate-800/70 bg-slate-900/50">
                            <td className="p-1"><input value={f.name} onChange={(e) => updateField(idx, { name: e.target.value })} className={`${INP} font-mono`} /></td>
                            <td className="p-1">
                              <select value={f.type} onChange={(e) => updateField(idx, { type: e.target.value as SchemaFieldType })} className={INP}>
                                {FIELD_TYPES.map((t) => <option key={t} value={t} className="bg-slate-900">{t}</option>)}
                              </select>
                            </td>
                            <td className="p-1 text-center"><input type="checkbox" checked={Boolean(f.required)} onChange={(e) => updateField(idx, { required: e.target.checked })} className="accent-indigo-500 cursor-pointer" /></td>
                            <td className="p-1">
                              {f.type === "ref" ? (
                                <select value={f.refId ?? ""} onChange={(e) => updateField(idx, { refId: e.target.value })} className={`${INP} font-mono`}>
                                  <option value="" className="bg-slate-900">-- select ref --</option>
                                  {otherModels.map((om) => <option key={om.id} value={om.id} className="bg-slate-900">{om.name}</option>)}
                                </select>
                              ) : (
                                <input value={f.example ?? ""} onChange={(e) => updateField(idx, { example: e.target.value })} placeholder="example" className={`${INP} font-mono`} />
                              )}
                            </td>
                            <td className="p-1"><input value={f.mockRule ?? ""} onChange={(e) => updateField(idx, { mockRule: e.target.value })} placeholder="{{$uuid}}" className={`${INP} font-mono`} /></td>
                            <td className="p-1"><input value={f.description ?? ""} onChange={(e) => updateField(idx, { description: e.target.value })} placeholder="desc" className={INP} /></td>
                            <td className="p-1"><button type="button" onClick={() => patchActive((m) => ({ ...m, fields: m.fields.filter((_, i) => i !== idx) }))} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="h-60 border-t border-slate-800 flex flex-col bg-slate-950/70">
                  <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1">
                      {([
                        { id: "schema" as const, label: tr(dict, "schemaTabJson", "JSON Schema"), icon: FileJson },
                        { id: "mock" as const, label: tr(dict, "schemaTabMock", "Mock Data"), icon: Sparkles },
                        { id: "scaffold" as const, label: tr(dict, "schemaTabScaffold", "Server Scaffold"), icon: Code2 },
                      ]).map((t) => {
                        const Icon = t.icon;
                        return (
                          <button key={t.id} type="button" onClick={() => setPreviewTab(t.id)} className={`px-2.5 py-1 rounded inline-flex items-center gap-1 font-semibold cursor-pointer ${previewTab === t.id ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                            <Icon className="w-3 h-3" /><span>{t.label}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {previewTab === "scaffold" && (
                        <>
                          <select value={scaffoldTarget} onChange={(e) => setScaffoldTarget(e.target.value as ScaffoldTarget)} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-900 text-slate-100 text-[11px]">
                            {SCAFFOLDS.map((s) => <option key={s.id} value={s.id} className="bg-slate-900">{s.label}</option>)}
                          </select>
                          <select value={scaffoldMethod} onChange={(e) => setScaffoldMethod(e.target.value)} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-900 text-indigo-300 font-mono text-[11px]">
                            {METHODS.map((m) => <option key={m} value={m} className="bg-slate-900">{m}</option>)}
                          </select>
                          <input value={scaffoldPath} onChange={(e) => setScaffoldPath(e.target.value)} className="h-6 w-36 px-2 rounded border border-slate-700 bg-slate-900 text-slate-100 font-mono text-[11px]" />
                        </>
                      )}
                      {previewTab === "mock" && (
                        <button type="button" onClick={() => setMockTick((n) => n + 1)} className="h-6 px-2 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
                          <RefreshCw className="w-3 h-3" /><span>{tr(dict, "schemaRegenMock", "Regenerate")}</span>
                        </button>
                      )}
                      <button type="button" onClick={handleCopyPreview} className="h-6 px-2 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
                        {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        <span>{copied ? dict.copied : dict.copyCode}</span>
                      </button>
                    </div>
                  </div>
                  <pre className="flex-1 overflow-auto p-3 font-mono text-[11px] text-emerald-300 whitespace-pre">{previewText}</pre>
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-slate-500">{tr(dict, "schemaEmptyHint", "Create a schema model or reverse-engineer one from sample JSON.")}</div>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
