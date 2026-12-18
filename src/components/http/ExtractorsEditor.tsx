import { Plus, Trash2 } from "lucide-react";
import type { I18nDict } from "../../i18n";
import type { ExtractorSource, HttpRequestSpec, ResponseExtractor } from "../../types/api";

interface ExtractorsEditorProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  onChange: (next: HttpRequestSpec) => void;
}

const SOURCES: { value: ExtractorSource; label: string; placeholder: string }[] = [
  { value: "json_path", label: "JSONPath", placeholder: "$.data.token" },
  { value: "header", label: "Header", placeholder: "x-auth-token" },
  { value: "regex", label: "Regex", placeholder: '"token":"([^"]+)"' },
];

export function ExtractorsEditor({ dict, request, onChange }: ExtractorsEditorProps) {
  const extractors = request.extractors ?? [];

  const updateList = (nextList: ResponseExtractor[]) => {
    onChange({ ...request, extractors: nextList });
  };

  const addRule = () => {
    const rule: ResponseExtractor = {
      id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      enabled: true,
      name: "",
      source: "json_path",
      expression: "$.data.token",
      targetVar: "auth_token",
      secret: false,
    };
    updateList([...extractors, rule]);
  };

  return (
    <div className="space-y-2.5">
      <div className="text-[11px] text-slate-400">{dict.extractEmptyHint}</div>

      {extractors.map((rule, idx) => {
        const meta = SOURCES.find((s) => s.value === rule.source) ?? SOURCES[0];
        return (
          <div key={rule.id} className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap">
            <input
              type="checkbox"
              checked={rule.enabled}
              onChange={(e) =>
                updateList(
                  extractors.map((r, i) => (i === idx ? { ...r, enabled: e.target.checked } : r))
                )
              }
              className="accent-indigo-500"
            />
            <select
              aria-label={dict.extractSource}
              value={rule.source}
              onChange={(e) =>
                updateList(
                  extractors.map((r, i) =>
                    i === idx ? { ...r, source: e.target.value as ExtractorSource } : r
                  )
                )
              }
              className="px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
            >
              {SOURCES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.value === "header"
                    ? dict.extractSourceHeader
                    : s.value === "regex"
                      ? dict.extractSourceRegex
                      : s.label}
                </option>
              ))}
            </select>
            <input
              value={rule.expression}
              onChange={(e) =>
                updateList(
                  extractors.map((r, i) => (i === idx ? { ...r, expression: e.target.value } : r))
                )
              }
              placeholder={meta?.placeholder ?? "$.data.id"}
              className="flex-1 min-w-32 px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
            <input
              value={rule.targetVar}
              onChange={(e) =>
                updateList(
                  extractors.map((r, i) =>
                    i === idx ? { ...r, targetVar: e.target.value, name: e.target.value } : r
                  )
                )
              }
              placeholder={dict.extractTargetVar}
              className="w-36 px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-indigo-300 outline-none focus:border-indigo-500"
            />
            <label className="text-[11px] text-slate-400 flex items-center gap-1 shrink-0 cursor-pointer">
              <input
                type="checkbox"
                checked={rule.secret}
                onChange={(e) =>
                  updateList(
                    extractors.map((r, i) => (i === idx ? { ...r, secret: e.target.checked } : r))
                  )
                }
                className="accent-amber-500"
              />
              <span>{dict.extractSecret}</span>
            </label>
            <button
              type="button"
              onClick={() => updateList(extractors.filter((_, i) => i !== idx))}
              aria-label={dict.removeRow}
              className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}

      <button
        type="button"
        onClick={addRule}
        className="px-2.5 py-1 text-xs text-indigo-400 hover:bg-indigo-950 rounded-md border border-dashed border-indigo-500/40 inline-flex items-center gap-1 cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" />
        <span>{dict.addRow}</span>
      </button>
    </div>
  );
}
