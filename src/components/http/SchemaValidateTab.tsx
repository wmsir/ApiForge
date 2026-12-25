import { Check, CheckCircle2, Copy, FolderOpen, Sparkles, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import type { JsonSchemaModel, SchemaValidationIssue } from "../../types/protocols";
import { inferSchemaFromJson, validateJsonAgainstSchema } from "../../utils/schemaValidator";
import { loadSavedSchemas } from "../modals/SchemaLibraryModal";

const INLINE_SCHEMA_ID = "__inline__";

export interface SchemaValidateTabProps {
  dict: I18nDict;
  responseBody: string;
  schemas?: JsonSchemaModel[];
  selectedSchemaId?: string;
  onSelectSchemaId?: (id: string) => void;
  onOpenSchemaLibrary?: (draftSchema?: string) => void;
  onNotify?: (msg: string) => void;
}

function tr(dict: I18nDict, key: string, fallback: string): string {
  const val = (dict as Record<string, string>)[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

interface ValidationSummary {
  state: "not_json" | "empty_schema" | "invalid_schema" | "pass" | "fail";
  errorMessage?: string;
  issues: SchemaValidationIssue[];
}

export function SchemaValidateTab({
  dict,
  responseBody,
  schemas: propSchemas,
  selectedSchemaId,
  onSelectSchemaId,
  onOpenSchemaLibrary,
  onNotify,
}: SchemaValidateTabProps) {
  const [storedSchemas, setStoredSchemas] = useState<JsonSchemaModel[]>(() =>
    propSchemas ? [] : loadSavedSchemas()
  );
  const [localSelectedId, setLocalSelectedId] = useState<string>(
    selectedSchemaId || INLINE_SCHEMA_ID
  );
  const [inlineSchema, setInlineSchema] = useState<string>("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!propSchemas) setStoredSchemas(loadSavedSchemas());
  }, [propSchemas]);

  useEffect(() => {
    if (selectedSchemaId !== undefined) setLocalSelectedId(selectedSchemaId || INLINE_SCHEMA_ID);
  }, [selectedSchemaId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const availableSchemas = propSchemas ?? storedSchemas;
  const effectiveId = selectedSchemaId ?? localSelectedId;
  const activeModel = useMemo(
    () =>
      effectiveId && effectiveId !== INLINE_SCHEMA_ID
        ? availableSchemas.find((s) => s.id === effectiveId) ?? null
        : null,
    [availableSchemas, effectiveId]
  );

  const activeSchemaText = activeModel ? activeModel.schema : inlineSchema;
  const setSelected = (nextId: string) => {
    setLocalSelectedId(nextId);
    onSelectSchemaId?.(nextId === INLINE_SCHEMA_ID ? "" : nextId);
  };

  const parsedResponse = useMemo(() => {
    const trimmed = responseBody.trim();
    if (!trimmed) return { ok: false as const, value: null };
    try {
      return { ok: true as const, value: JSON.parse(trimmed) as unknown };
    } catch {
      return { ok: false as const, value: null };
    }
  }, [responseBody]);

  const invalidSchemaLabel = tr(dict, "schemaInvalidJson", "Invalid JSON Schema");

  const summary: ValidationSummary = useMemo(() => {
    if (!parsedResponse.ok) return { state: "not_json", issues: [] };
    const rawSchema = activeSchemaText.trim();
    if (!rawSchema) return { state: "empty_schema", issues: [] };
    try {
      const parsedSchema: unknown = JSON.parse(rawSchema);
      if (!isPlainRecord(parsedSchema)) {
        return { state: "invalid_schema", errorMessage: invalidSchemaLabel, issues: [] };
      }
      const issues = validateJsonAgainstSchema(parsedResponse.value, parsedSchema);
      return { state: issues.length === 0 ? "pass" : "fail", issues };
    } catch (err) {
      return { state: "invalid_schema", errorMessage: extractErrorMessage(err), issues: [] };
    }
  }, [parsedResponse, activeSchemaText, invalidSchemaLabel]);

  const handleInferSchema = () => {
    if (!parsedResponse.ok) return;
    try {
      setInlineSchema(inferSchemaFromJson(responseBody));
      setSelected(INLINE_SCHEMA_ID);
      onNotify?.(tr(dict, "schemaInferredToast", "Inferred JSON Schema from response body"));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const handleCopy = (key: string, text: string) => {
    if (!text) return;
    void copyTextToClipboard(text)
      .then(() => {
        setCopiedKey(key);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedKey(null), 1500);
      })
      .catch((err) => onNotify?.(extractErrorMessage(err)));
  };

  const inlineOptionLabel = tr(dict, "schemaInlineOption", "Inline JSON Schema");

  return (
    <div className="flex-1 flex flex-col min-h-0 text-xs">
      <div className="px-3 py-2 border-b border-slate-800/80 bg-slate-900/50 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <select
            aria-label={tr(dict, "schemaSelectLabel", "Select JSON Schema")}
            value={activeModel ? activeModel.id : INLINE_SCHEMA_ID}
            onChange={(e) => setSelected(e.target.value)}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 max-w-60"
          >
            <option value={INLINE_SCHEMA_ID} className="bg-slate-900">{inlineOptionLabel}</option>
            {availableSchemas.map((m) => (
              <option key={m.id} value={m.id} className="bg-slate-900">{m.name}</option>
            ))}
          </select>

          <button
            type="button"
            disabled={!parsedResponse.ok}
            onClick={handleInferSchema}
            className="px-2.5 py-1 rounded-md border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{tr(dict, "schemaInferFromResponse", "Infer Schema from Response")}</span>
          </button>

          {activeSchemaText.trim().length > 0 && (
            <button
              type="button"
              onClick={() => handleCopy("schema", activeSchemaText)}
              className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedKey === "schema" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedKey === "schema" ? dict.copied : dict.copyCode}</span>
            </button>
          )}
        </div>

        {onOpenSchemaLibrary && (
          <button
            type="button"
            onClick={() => onOpenSchemaLibrary(activeSchemaText.trim() || undefined)}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5 text-indigo-400" />
            <span>{tr(dict, "schemaManageBtn", "Manage Schemas")}</span>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3 grid grid-cols-1 lg:grid-cols-2 gap-3 min-h-0">
        <div className="flex flex-col gap-1.5 min-h-48">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span className="font-semibold text-slate-300">{activeModel ? activeModel.name : inlineOptionLabel}</span>
            {activeModel?.description && <span className="truncate max-w-60 text-slate-500">{activeModel.description}</span>}
          </div>
          <textarea
            rows={12}
            spellCheck={false}
            value={activeSchemaText}
            onChange={(e) => {
              setInlineSchema(e.target.value);
              if (activeModel) setSelected(INLINE_SCHEMA_ID);
            }}
            placeholder={tr(dict, "schemaEditorPlaceholder", 'Paste a JSON Schema or click "Infer Schema from Response"...')}
            className="flex-1 w-full p-2.5 font-mono text-[11px] leading-relaxed rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-none"
          />
        </div>

        <div className="flex flex-col gap-2 min-h-48">
          {summary.state === "not_json" && (
            <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/70 text-slate-400">
              {tr(dict, "schemaRespNotJson", "Response body is not valid JSON. Schema validation applies to JSON responses.")}
            </div>
          )}

          {summary.state === "empty_schema" && (
            <div className="p-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/50 text-slate-400">
              {tr(dict, "schemaValidateEmptyHint", "Choose a saved Data Model Schema, paste a JSON Schema, or infer one from the response.")}
            </div>
          )}

          {summary.state === "invalid_schema" && (
            <div className="p-3 rounded-xl border border-rose-500/40 bg-rose-950/60 text-rose-300 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <XCircle className="w-4 h-4 shrink-0" /><span>{invalidSchemaLabel}</span>
              </div>
              {summary.errorMessage && <div className="font-mono text-[11px] break-all">{summary.errorMessage}</div>}
            </div>
          )}

          {summary.state === "pass" && (
            <div className="p-4 rounded-xl border border-emerald-500/40 bg-emerald-950/50 text-emerald-300 flex items-center gap-2.5">
              <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-400" />
              <div className="space-y-0.5">
                <div className="font-semibold flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-emerald-500 text-slate-950 font-mono text-[11px] font-bold">{dict.passed}</span>
                  <span>{tr(dict, "schemaValidPass", "Response matches JSON Schema")}</span>
                </div>
                <div className="text-[11px] text-emerald-300/80">
                  {tr(dict, "schemaValidPassDetail", "All fields, types, and constraints passed validation.")}
                </div>
              </div>
            </div>
          )}

          {summary.state === "fail" && (
            <div className="flex-1 flex flex-col gap-2 min-h-0">
              <div className="px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold">
                  <XCircle className="w-4 h-4 shrink-0 text-rose-400" />
                  <span className="px-2 py-0.5 rounded bg-rose-500 text-white font-mono text-[11px] font-bold">{dict.failed}</span>
                  <span>{tr(dict, "schemaValidationErrors", "Schema validation errors")}</span>
                </div>
                <span className="font-mono text-[11px]">{summary.issues.length}</span>
              </div>

              <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
                {summary.issues.map((issue, idx) => {
                  const key = `issue-${idx}`;
                  const lineText = `${issue.path}: ${issue.message}`;
                  return (
                    <div key={`${issue.path}-${idx}`} className="px-2.5 py-2 rounded-lg border border-rose-500/30 bg-slate-950 flex items-start justify-between gap-2 font-mono text-[11px]">
                      <div className="break-all leading-relaxed">
                        <span className="text-rose-400 font-semibold">{issue.path}</span>
                        <span className="text-slate-500">: </span>
                        <span className="text-slate-200">{issue.message}</span>
                      </div>
                      <button type="button" onClick={() => handleCopy(key, lineText)} aria-label={dict.copyCode} className="p-0.5 text-slate-400 hover:text-indigo-300 shrink-0 cursor-pointer">
                        {copiedKey === key ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
