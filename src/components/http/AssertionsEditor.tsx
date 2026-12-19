import { Plus, Trash2 } from "lucide-react";
import type { I18nDict } from "../../i18n";
import type { AssertionKind, AssertionRule, HttpRequestSpec } from "../../types/api";

const ASSERTION_KINDS: AssertionKind[] = [
  "status_equals",
  "status_in",
  "duration_lt",
  "body_contains",
  "body_matches_regex",
  "header_exists",
  "header_equals",
  "json_field_equals",
  "json_field_not_equals",
  "json_field_exists",
  "json_array_length",
];

const NO_TARGET_KINDS = new Set<AssertionKind>([
  "status_equals",
  "status_in",
  "duration_lt",
  "body_contains",
  "body_matches_regex",
]);

const NO_EXPECTED_KINDS = new Set<AssertionKind>(["header_exists", "json_field_exists"]);

function targetHint(kind: AssertionKind, fallback: string): string {
  switch (kind) {
    case "header_exists":
    case "header_equals":
      return "content-type";
    case "json_field_equals":
    case "json_field_not_equals":
    case "json_field_exists":
      return "$.data.id";
    case "json_array_length":
      return "$.items";
    default:
      return fallback;
  }
}

function expectedHint(kind: AssertionKind, fallback: string, existsLabel: string): string {
  switch (kind) {
    case "status_equals":
      return "200";
    case "status_in":
      return "200,201 / 2xx";
    case "duration_lt":
      return "500";
    case "body_matches_regex":
      return "^\\{\"ok\":true";
    case "json_array_length":
      return ">=1";
    case "header_exists":
    case "json_field_exists":
      return existsLabel;
    default:
      return fallback;
  }
}

interface AssertionsEditorProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  onChange: (next: HttpRequestSpec) => void;
}

export function AssertionsEditor({ dict, request, onChange }: AssertionsEditorProps) {
  const pushRule = (kind: AssertionKind, target: string, expected: string) => {
    const rule: AssertionRule = {
      id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      kind,
      target,
      expected,
      enabled: true,
    };
    onChange({ ...request, assertions: [...request.assertions, rule] });
  };

  const updateRule = (idx: number, patch: Partial<AssertionRule>) => {
    onChange({
      ...request,
      assertions: request.assertions.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    });
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          type="button"
          onClick={() => pushRule("status_equals", "", "200")}
          className="px-2 py-1 text-[11px] rounded-md border border-emerald-500/40 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-950 cursor-pointer"
        >
          {dict.assertionPresetStatus200}
        </button>
        <button
          type="button"
          onClick={() => pushRule("duration_lt", "", "500")}
          className="px-2 py-1 text-[11px] rounded-md border border-sky-500/40 bg-slate-900 text-sky-300 hover:border-sky-400 cursor-pointer"
        >
          {dict.assertionPresetFast}
        </button>
        <button
          type="button"
          onClick={() => pushRule("json_field_exists", "$.data", "")}
          className="px-2 py-1 text-[11px] rounded-md border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-950 cursor-pointer"
        >
          {dict.assertionPresetJsonOk}
        </button>
      </div>

      <div className="space-y-1.5">
        {request.assertions.map((rule, idx) => {
          const hideTarget = NO_TARGET_KINDS.has(rule.kind);
          const hideExpected = NO_EXPECTED_KINDS.has(rule.kind);
          return (
            <div key={rule.id} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={rule.enabled}
                onChange={(e) => updateRule(idx, { enabled: e.target.checked })}
                className="accent-indigo-500 cursor-pointer"
              />
              <select
                value={rule.kind}
                onChange={(e) => updateRule(idx, { kind: e.target.value as AssertionKind })}
                className="px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              >
                {ASSERTION_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <input
                value={rule.target}
                disabled={hideTarget}
                onChange={(e) => updateRule(idx, { target: e.target.value })}
                placeholder={hideTarget ? "-" : targetHint(rule.kind, dict.assertionTargetPlaceholder)}
                className="flex-1 min-w-0 px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 disabled:opacity-40 outline-none focus:border-indigo-500"
              />
              <input
                value={rule.expected}
                disabled={hideExpected}
                onChange={(e) => updateRule(idx, { expected: e.target.value })}
                placeholder={expectedHint(
                  rule.kind,
                  dict.assertionExpectedPlaceholder,
                  dict.assertionExists
                )}
                className="flex-1 min-w-0 px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 disabled:opacity-40 outline-none focus:border-indigo-500"
              />
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...request,
                    assertions: request.assertions.filter((_, i) => i !== idx),
                  })
                }
                aria-label={dict.removeRow}
                className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => pushRule("status_equals", "", "200")}
        className="px-2.5 py-1 text-xs text-indigo-400 hover:bg-indigo-950 rounded-md border border-dashed border-indigo-500/40 inline-flex items-center gap-1 cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" />
        <span>{dict.addRow}</span>
      </button>
    </div>
  );
}
