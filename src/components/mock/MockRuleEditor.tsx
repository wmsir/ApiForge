import type { I18nDict } from "../../i18n";
import type { MockRule } from "../../types/api";

const MOCK_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "ANY"];

interface MockRuleEditorProps {
  dict: I18nDict;
  selected: MockRule | null;
  onUpdate: (patch: Partial<MockRule>) => void;
}

export function MockRuleEditor({ dict, selected, onUpdate }: MockRuleEditorProps) {
  if (!selected) {
    return (
      <div className="overflow-y-auto p-4 bg-slate-900/40">
        <div className="text-xs text-slate-500">{dict.mockEmptySelect}</div>
      </div>
    );
  }

  return (
    <div className="overflow-y-auto p-4 bg-slate-900/40">
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2.5">
          <input
            value={selected.name}
            onChange={(e) => onUpdate({ name: e.target.value })}
            placeholder={dict.mockRuleName}
            className="px-2.5 py-1.5 text-xs rounded border border-slate-700 bg-slate-950 text-slate-100"
          />
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selected.enabled}
                onChange={(e) => onUpdate({ enabled: e.target.checked })}
                className="accent-indigo-500"
              />
              <span>{dict.enabled}</span>
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={selected.matchPrefix}
                onChange={(e) => onUpdate({ matchPrefix: e.target.checked })}
                className="accent-indigo-500"
              />
              <span>{dict.mockPrefix}</span>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-[100px_1fr_90px_110px] gap-2">
          <select
            value={selected.method}
            onChange={(e) => onUpdate({ method: e.target.value })}
            className="px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-indigo-400"
          >
            {MOCK_METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <input
            value={selected.path}
            onChange={(e) => onUpdate({ path: e.target.value })}
            placeholder="/api/users/:id"
            className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
          />
          <input
            type="number"
            value={selected.status}
            onChange={(e) => onUpdate({ status: Number(e.target.value) || 200 })}
            className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-emerald-400"
          />
          <input
            type="number"
            min={0}
            max={30000}
            value={selected.delayMs}
            onChange={(e) => onUpdate({ delayMs: Number(e.target.value) || 0 })}
            title={dict.mockDelayMs}
            className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
          />
        </div>

        <div className="space-y-1">
          <div className="text-[11px] font-medium text-slate-400">{dict.mockResponseBody}</div>
          <textarea
            value={selected.body}
            onChange={(e) => onUpdate({ body: e.target.value })}
            rows={12}
            className="w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
        </div>
      </div>
    </div>
  );
}
