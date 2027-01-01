import { CheckCircle2, FileCode2, Minimize2, Sparkles, Wand2, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { listWorkspaceAssets } from "../../services/v028Bridge";
import type { BodyConfig, EnvVariable, HttpRequestSpec, JsonSchemaModel } from "../../types/api";
import { RAW_CONTENT_TYPES } from "../../utils/httpHeadersCatalog";
import { generateSmartMockJson } from "../../utils/jsonFaker";
import { generateMockFromSchema } from "../../utils/schemaValidator";
import { KeyValueEditor } from "../KeyValueEditor";
import { IntelliSenseOverlay } from "./IntelliSenseOverlay";
import { MultipartEditor } from "./MultipartEditor";
import { getEditorSuggestions, resolveHoverVarPreview } from "../../utils/editorIntelliSense";

interface BodyEditorProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  envVariables?: EnvVariable[];
  onChange: (next: HttpRequestSpec) => void;
  onNotify?: (msg: string) => void;
}

export function BodyEditor({ dict, request, envVariables = [], onChange, onNotify }: BodyEditorProps) {
  const [schemas, setSchemas] = useState<JsonSchemaModel[]>([]);
  useEffect(() => {
    void listWorkspaceAssets<JsonSchemaModel>("schemas").then(setSchemas).catch(() => undefined);
  }, []);

  const setBodyMode = (mode: BodyConfig["mode"]) => {
    if (mode === "none") onChange({ ...request, body: { mode: "none" } });
    else if (mode === "json") onChange({ ...request, body: { mode: "json", content: "{\n  \n}" } });
    else if (mode === "raw") onChange({ ...request, body: { mode: "raw", content: "", content_type: "text/plain" } });
    else if (mode === "form") onChange({ ...request, body: { mode: "form", fields: [] } });
    else if (mode === "multipart") onChange({ ...request, body: { mode: "multipart", fields: [] } });
  };

  const body = request.body;
  const [cursorPos, setCursorPos] = useState(-1);
  const envMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const v of envVariables) { if (v.enabled && v.key.trim()) out[v.key.trim()] = v.value; }
    return out;
  }, [envVariables]);
  const suggestions = useMemo(() => {
    if (body.mode !== "json" || cursorPos < 0) return [];
    const before = body.content.slice(0, cursorPos);
    if (!before.includes("{{")) return [];
    return getEditorSuggestions(body.content, cursorPos, { envVars: envMap, mode: "json" }).slice(0, 8);
  }, [body, cursorPos, envMap]);
  const hoverPreview = useMemo(() => {
    if (body.mode !== "json" || cursorPos < 0) return null;
    return resolveHoverVarPreview(body.content, cursorPos, envMap);
  }, [body, cursorPos, envMap]);

  const jsonValidation = useMemo(() => {
    if (body.mode !== "json") return null;
    const trimmed = body.content.trim();
    if (!trimmed) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return { valid: true as const, parsed };
    } catch {
      return { valid: false as const, parsed: null };
    }
  }, [body]);

  const formatJsonBody = (pretty: boolean) => {
    if (body.mode !== "json" || !jsonValidation?.valid) return;
    const formatted = pretty
      ? JSON.stringify(jsonValidation.parsed, null, 2)
      : JSON.stringify(jsonValidation.parsed);
    onChange({ ...request, body: { mode: "json", content: formatted } });
  };

  const handleSmartMockFill = () => {
    if (body.mode !== "json") return;
    try {
      const filled = generateSmartMockJson(body.content);
      onChange({ ...request, body: { mode: "json", content: filled } });
      onNotify?.(dict.toastMockJsonFilled);
    } catch {
      onNotify?.(dict.jsonInvalid);
    }
  };

  const handleApplySchema = (schemaId: string) => {
    if (body.mode !== "json" || !schemaId) return;
    const found = schemas.find((s) => s.id === schemaId);
    if (!found) return;
    try {
      const mock = generateMockFromSchema(found.schema);
      onChange({ ...request, body: { mode: "json", content: mock } });
      onNotify?.(`${(dict as Record<string, string>).bodySchemaApplied || "Filled from Schema"}: ${found.name}`);
    } catch {
      onNotify?.(dict.jsonInvalid);
    }
  };

  return (
    <div className="space-y-2.5 h-full flex flex-col">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex gap-1.5 flex-wrap">
          {(["none", "json", "form", "multipart", "raw"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setBodyMode(m)}
              className={`px-2.5 py-1 rounded-md text-xs border cursor-pointer ${
                body.mode === m
                  ? "bg-indigo-500 text-white border-indigo-500"
                  : "bg-slate-950 text-slate-300 border-slate-700"
              }`}
            >
              {m === "none" ? dict.bodyNone : m === "json" ? dict.bodyJson : m === "form" ? dict.bodyForm : m === "multipart" ? dict.bodyMultipart : dict.bodyRaw}
            </button>
          ))}
        </div>

        {body.mode === "json" && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {jsonValidation && (
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-medium inline-flex items-center gap-1 border ${
                  jsonValidation.valid
                    ? "bg-emerald-950/60 text-emerald-400 border-emerald-500/30"
                    : "bg-rose-950/60 text-rose-400 border-rose-500/30"
                }`}
              >
                {jsonValidation.valid ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                <span>{jsonValidation.valid ? dict.jsonValid : dict.jsonInvalid}</span>
              </span>
            )}
            {schemas.length > 0 && (
              <label className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-300">
                <FileCode2 className="w-3 h-3 text-indigo-400 shrink-0" />
                <select
                  aria-label={(dict as Record<string, string>).bodyPickSchema || "Fill from Schema ($ref)"}
                  value=""
                  onChange={(e) => handleApplySchema(e.target.value)}
                  className="bg-transparent text-[11px] text-indigo-300 outline-none cursor-pointer max-w-32"
                >
                  <option value="" className="bg-slate-900">
                    {(dict as Record<string, string>).bodyPickSchema || "$ref / Schema"}
                  </option>
                  {schemas.map((s) => (
                    <option key={s.id} value={s.id} className="bg-slate-900 text-slate-100">
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              onClick={handleSmartMockFill}
              title={dict.mockJsonFillHint}
              className="px-2 py-0.5 text-[11px] rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <Wand2 className="w-3 h-3" />
              <span>{dict.mockJsonFill}</span>
            </button>
            <button
              type="button"
              disabled={!jsonValidation?.valid}
              onClick={() => formatJsonBody(true)}
              className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3 h-3" />
              <span>{dict.beautifyJson}</span>
            </button>
            <button
              type="button"
              disabled={!jsonValidation?.valid}
              onClick={() => formatJsonBody(false)}
              className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
            >
              <Minimize2 className="w-3 h-3" />
              <span>{dict.minifyJson}</span>
            </button>
          </div>
        )}
      </div>

      {body.mode === "json" && (
        <div className="relative flex-1 flex flex-col">
          <textarea
            value={body.content}
            onChange={(e) => {
              const val = e.target.value;
              setCursorPos(e.target.selectionStart ?? val.length);
              onChange({ ...request, body: { mode: "json", content: val } });
            }}
            onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? 0)}
            onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? 0)}
            rows={10}
            spellCheck={false}
            className="w-full flex-1 p-2.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-none"
            placeholder='{"key": "value"}'
          />
          <IntelliSenseOverlay
            dict={dict}
            open={suggestions.length > 0 || Boolean(hoverPreview)}
            suggestions={suggestions}
            hoverPreview={hoverPreview}
            onSelect={(item) => {
              const insert = item.insertText || item.label;
              const before = body.content.slice(0, cursorPos).replace(/\{\{[^}]*$/, "");
              const after = body.content.slice(cursorPos);
              onChange({ ...request, body: { mode: "json", content: `${before}${insert}${after}` } });
            }}
            onClose={() => setCursorPos(-1)}
          />
        </div>
      )}

      {body.mode === "raw" && (
        <div className="space-y-2 flex-1 flex flex-col">
          <div className="flex items-center gap-2 flex-wrap">
            <select
              aria-label="Raw Content-Type preset"
              value={RAW_CONTENT_TYPES.some((t) => t.value === body.content_type) ? body.content_type : ""}
              onChange={(e) => {
                if (e.target.value) {
                  onChange({ ...request, body: { mode: "raw", content: body.content, content_type: e.target.value } });
                }
              }}
              className="px-2 py-1 text-xs rounded border border-slate-700 bg-slate-950 text-indigo-300 outline-none cursor-pointer"
            >
              <option value="">Custom MIME</option>
              {RAW_CONTENT_TYPES.map((t) => (
                <option key={t.value} value={t.value}>{t.label} ({t.value})</option>
              ))}
            </select>
            <input
              value={body.content_type}
              onChange={(e) => onChange({ ...request, body: { mode: "raw", content: body.content, content_type: e.target.value } })}
              className="w-56 px-2.5 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </div>
          <textarea
            value={body.content}
            onChange={(e) => onChange({ ...request, body: { mode: "raw", content: e.target.value, content_type: body.content_type } })}
            rows={9}
            spellCheck={false}
            className="w-full flex-1 p-2.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none resize-none"
          />
        </div>
      )}

      {body.mode === "form" && (
        <KeyValueEditor
          items={body.fields}
          onChange={(fields) => onChange({ ...request, body: { mode: "form", fields } })}
          keyPlaceholder={dict.keyLabel}
          valuePlaceholder={dict.valueLabel}
          addLabel={dict.addRow}
          removeLabel={dict.removeRow}
          bulkEditLabel={dict.bulkEdit}
          keyValueLabel={dict.keyValueEdit}
          bulkPlaceholder={dict.bulkEditPlaceholder}
        />
      )}

      {body.mode === "multipart" && (
        <MultipartEditor
          dict={dict}
          fields={body.fields}
          onChange={(fields) => onChange({ ...request, body: { mode: "multipart", fields } })}
        />
      )}
    </div>
  );
}
