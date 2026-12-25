import {
  Check, Copy, Database, FileJson, Link2, Plus, Search, Sparkles, Trash2, Wand2, X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { deleteWorkspaceAsset, listWorkspaceAssets, saveWorkspaceAsset } from "../../services/v028Bridge";
import type { JsonSchemaModel } from "../../types/protocols";
import { generateMockFromSchema, inferSchemaFromJson } from "../../utils/schemaValidator";

export const SCHEMA_STORAGE_KEY = "apiforge.schemas.v1";

const USER_PROFILE_SCHEMA = JSON.stringify({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  required: ["id", "name", "email", "active"],
  properties: {
    id: { type: "string", format: "uuid" },
    name: { type: "string", minLength: 1 },
    email: { type: "string", format: "email" },
    role: { type: "string", enum: ["admin", "member", "viewer"] },
    active: { type: "boolean" },
    createdAt: { type: "string", format: "date-time" },
  },
}, null, 2);

const PAGINATED_SCHEMA = JSON.stringify({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  required: ["code", "data"],
  properties: {
    code: { type: "integer", minimum: 0 },
    message: { type: "string" },
    data: {
      type: "object",
      required: ["total", "items"],
      properties: {
        total: { type: "integer", minimum: 0 },
        items: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "title"],
            properties: { id: { type: "integer", minimum: 1 }, title: { type: "string" }, price: { type: "number", minimum: 0 } },
          },
        },
      },
    },
  },
}, null, 2);

export const DEFAULT_SCHEMA_MODELS: JsonSchemaModel[] = [
  { id: "schema-user-profile", name: "UserProfile", description: "Standard user account profile model", updatedAt: 1700000000000, schema: USER_PROFILE_SCHEMA },
  { id: "schema-api-envelope", name: "PaginatedResponse", description: "Common list response envelope with items and pagination", updatedAt: 1700000000001, schema: PAGINATED_SCHEMA },
];

export function loadSavedSchemas(): JsonSchemaModel[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(SCHEMA_STORAGE_KEY) : null;
    if (!raw) return DEFAULT_SCHEMA_MODELS.map((m) => ({ ...m }));
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_SCHEMA_MODELS.map((m) => ({ ...m }));
    const valid = parsed.filter(
      (x): x is JsonSchemaModel =>
        Boolean(x) && typeof x === "object" &&
        typeof (x as JsonSchemaModel).id === "string" &&
        typeof (x as JsonSchemaModel).name === "string" &&
        typeof (x as JsonSchemaModel).schema === "string"
    );
    return valid.length > 0 ? valid : DEFAULT_SCHEMA_MODELS.map((m) => ({ ...m }));
  } catch {
    return DEFAULT_SCHEMA_MODELS.map((m) => ({ ...m }));
  }
}

export function saveSavedSchemas(models: JsonSchemaModel[]): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(SCHEMA_STORAGE_KEY, JSON.stringify(models));
  } catch { /* ignore storage failures */ }
}

function tr(dict: I18nDict, key: string, fallback: string): string {
  const val = (dict as Record<string, string>)[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

export interface SchemaLibraryModalProps {
  dict: I18nDict;
  schemas?: JsonSchemaModel[];
  activeSchemaId?: string | null;
  onSchemasChange?: (next: JsonSchemaModel[]) => void;
  onBindToRequest?: (model: JsonSchemaModel) => void;
  onApplyMockJson?: (mockJson: string) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export function SchemaLibraryModal({
  dict, schemas: externalSchemas, activeSchemaId, onSchemasChange,
  onBindToRequest, onApplyMockJson, onNotify, onClose,
}: SchemaLibraryModalProps) {
  const titleId = useId();
  const [models, setModels] = useState<JsonSchemaModel[]>(() =>
    externalSchemas && externalSchemas.length > 0 ? externalSchemas : loadSavedSchemas()
  );
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string>(() => activeSchemaId ?? models[0]?.id ?? "");
  const [importOpen, setImportOpen] = useState(false);
  const [sampleJson, setSampleJson] = useState('{\n  "id": 101,\n  "email": "dev@example.test"\n}');
  const [mockPreview, setMockPreview] = useState<string | null>(null);

  useEffect(() => { if (externalSchemas) setModels(externalSchemas); }, [externalSchemas]);

  useEffect(() => {
    if (externalSchemas) return;
    let alive = true;
    void listWorkspaceAssets<JsonSchemaModel>("schemas")
      .then((ws) => {
        if (!alive || !Array.isArray(ws) || ws.length === 0) return;
        setModels(ws);
        saveSavedSchemas(ws);
        setSelectedId((prev) => (ws.some((m) => m.id === prev) ? prev : ws[0]?.id ?? ""));
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [externalSchemas]);

  const commitModels = (next: JsonSchemaModel[], changed?: JsonSchemaModel, deletedId?: string) => {
    setModels(next);
    saveSavedSchemas(next);
    onSchemasChange?.(next);
    if (changed) void saveWorkspaceAsset("schemas", changed.id, changed).catch(() => undefined);
    if (deletedId) void deleteWorkspaceAsset("schemas", deletedId).catch(() => undefined);
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? models.filter((m) => m.name.toLowerCase().includes(q) || m.description.toLowerCase().includes(q)) : models;
  }, [models, search]);

  const selected = useMemo(
    () => models.find((m) => m.id === selectedId) ?? models[0] ?? null,
    [models, selectedId]
  );

  const schemaValid = useMemo(() => {
    if (!selected) return true;
    try {
      const p: unknown = JSON.parse(selected.schema);
      return Boolean(p) && typeof p === "object" && !Array.isArray(p);
    } catch { return false; }
  }, [selected]);

  const updateSelected = (patch: Partial<JsonSchemaModel>) => {
    if (!selected) return;
    const updated = { ...selected, ...patch, updatedAt: Date.now() };
    commitModels(models.map((m) => (m.id === selected.id ? updated : m)), updated);
  };

  const handleCreate = () => {
    const item: JsonSchemaModel = {
      id: `schema-${Date.now().toString(36)}`,
      name: `Model${models.length + 1}`,
      description: "",
      schema: JSON.stringify({ type: "object", properties: { id: { type: "string" } } }, null, 2),
      updatedAt: Date.now(),
    };
    commitModels([item, ...models], item);
    setSelectedId(item.id);
    setMockPreview(null);
  };

  const handleDelete = (id: string) => {
    const next = models.filter((m) => m.id !== id);
    commitModels(next, undefined, id);
    if (selectedId === id) setSelectedId(next[0]?.id ?? "");
  };

  const handleInfer = () => {
    if (!selected) return;
    try { updateSelected({ schema: inferSchemaFromJson(sampleJson) }); setImportOpen(false); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleGenerateMock = () => {
    if (!selected) return;
    try { setMockPreview(generateMockFromSchema(selected.schema)); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleBeautify = () => {
    if (!selected) return;
    try { updateSelected({ schema: JSON.stringify(JSON.parse(selected.schema), null, 2) }); }
    catch { onNotify(dict.jsonInvalid); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-5xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col h-[84vh]">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-indigo-400" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">{tr(dict, "schemaLibraryTitle", "Data Model & JSON Schema Library")}</h3>
            <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">{models.length}</span>
          </div>
          <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 grid grid-cols-1 md:grid-cols-[260px_1fr] min-h-0 divide-y md:divide-y-0 md:divide-x divide-slate-800">
          <div className="flex flex-col min-h-0 p-3 gap-2 bg-slate-950/50">
            <div className="flex items-center gap-1.5">
              <div className="flex-1 flex items-center gap-1.5 px-2 py-1 rounded border border-slate-700 bg-slate-950">
                <Search className="w-3.5 h-3.5 text-slate-500" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tr(dict, "schemaSearchPlaceholder", "Filter schemas...")} className="bg-transparent text-xs text-slate-200 outline-none w-full" />
              </div>
              <button type="button" onClick={handleCreate} className="px-2 py-1.5 rounded bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer shrink-0">
                <Plus className="w-3.5 h-3.5" /><span>{tr(dict, "schemaNew", "New")}</span>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-1">
              {filtered.map((m) => (
                <div
                  key={m.id} onClick={() => { setSelectedId(m.id); setMockPreview(null); }}
                  className={`p-2 rounded-lg border text-xs cursor-pointer flex items-start justify-between gap-2 ${selected?.id === m.id ? "border-indigo-500/60 bg-indigo-950/50 text-slate-100" : "border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-700"}`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium truncate">
                      <FileJson className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span className="truncate">{m.name}</span>
                      {activeSchemaId === m.id && <span className="text-[10px] px-1.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30">{tr(dict, "schemaBoundBadge", "Bound")}</span>}
                    </div>
                    {m.description && <div className="text-[11px] text-slate-500 truncate mt-0.5">{m.description}</div>}
                  </div>
                  <button type="button" onClick={(e) => { e.stopPropagation(); handleDelete(m.id); }} aria-label={dict.removeRow} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer shrink-0"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-col min-h-0 p-3 gap-2.5 overflow-y-auto">
            {!selected ? (
              <div className="flex-1 flex items-center justify-center text-xs text-slate-500">{tr(dict, "schemaEmptyHint", "Select or create a JSON Schema model.")}</div>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input value={selected.name} onChange={(e) => updateSelected({ name: e.target.value })} placeholder={tr(dict, "schemaNamePlaceholder", "Model name")} className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
                  <input value={selected.description} onChange={(e) => updateSelected({ description: e.target.value })} placeholder={tr(dict, "schemaDescPlaceholder", "Short description...")} className="px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 outline-none focus:border-indigo-500" />
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button type="button" onClick={() => setImportOpen((v) => !v)} className="px-2.5 py-1 text-xs rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
                      <Wand2 className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "schemaImportJson", "Import from JSON")}</span>
                    </button>
                    <button type="button" onClick={handleBeautify} className="px-2.5 py-1 text-xs rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-slate-100 cursor-pointer">{dict.beautifyJson}</button>
                    <button type="button" disabled={!schemaValid} onClick={handleGenerateMock} className="px-2.5 py-1 text-xs rounded border border-emerald-500/40 bg-emerald-950/40 text-emerald-300 hover:bg-emerald-950 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                      <Sparkles className="w-3.5 h-3.5" /><span>{tr(dict, "schemaGenerateMock", "Generate Mock")}</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`text-[11px] font-mono ${schemaValid ? "text-emerald-400" : "text-rose-400"}`}>{schemaValid ? dict.jsonValid : dict.jsonInvalid}</span>
                    {onBindToRequest && (
                      <button type="button" disabled={!schemaValid} onClick={() => { onBindToRequest(selected); onClose(); }} className="px-3 py-1 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                        <Link2 className="w-3.5 h-3.5" /><span>{tr(dict, "schemaBindRequest", "Bind to Request")}</span>
                      </button>
                    )}
                  </div>
                </div>

                {importOpen && (
                  <div className="p-2.5 rounded-lg border border-indigo-500/40 bg-indigo-950/20 space-y-2">
                    <div className="text-[11px] text-slate-300">{tr(dict, "schemaImportPrompt", "Paste a sample JSON payload to infer its JSON Schema:")}</div>
                    <textarea value={sampleJson} onChange={(e) => setSampleJson(e.target.value)} rows={4} className="w-full p-2 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
                    <div className="flex justify-end gap-1.5">
                      <button type="button" onClick={() => setImportOpen(false)} className="px-2.5 py-1 text-xs rounded border border-slate-700 text-slate-300 cursor-pointer">{dict.cancel}</button>
                      <button type="button" onClick={handleInfer} className="px-2.5 py-1 text-xs rounded bg-indigo-500 hover:bg-indigo-600 text-white font-medium cursor-pointer">{tr(dict, "schemaInferApply", "Infer Schema")}</button>
                    </div>
                  </div>
                )}

                <textarea value={selected.schema} onChange={(e) => updateSelected({ schema: e.target.value })} spellCheck={false} className="flex-1 min-h-48 w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-none" />

                {mockPreview !== null && (
                  <div className="rounded-lg border border-emerald-500/30 bg-slate-950/90 p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-emerald-400">{tr(dict, "schemaMockPreview", "Generated Mock JSON")}</span>
                      <div className="flex items-center gap-1.5">
                        <button type="button" onClick={() => void copyTextToClipboard(mockPreview).then(() => onNotify(dict.copied))} className="px-2 py-0.5 text-[11px] rounded border border-slate-700 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
                          <Copy className="w-3 h-3" /><span>{tr(dict, "schemaCopyMock", "Copy Mock")}</span>
                        </button>
                        {onApplyMockJson && (
                          <button type="button" onClick={() => { onApplyMockJson(mockPreview); onClose(); }} className="px-2 py-0.5 text-[11px] rounded bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1 cursor-pointer">
                            <Check className="w-3 h-3" /><span>{tr(dict, "schemaApplyMock", "Apply to Request")}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <pre className="text-xs font-mono text-slate-200 overflow-x-auto max-h-36 whitespace-pre-wrap">{mockPreview}</pre>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
