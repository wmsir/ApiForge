import { ArrowDown, ArrowUp } from "lucide-react";
import type { I18nDict } from "../../i18n";
import type { HttpRequestSpec } from "../../types/api";
import { methodBadgeClass } from "../../utils/format";

interface RunnerStepListProps {
  dict: I18nDict;
  requests: HttpRequestSpec[];
  checkedSet: Set<string>;
  running: boolean;
  onToggleReq: (id: string) => void;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onMoveStep: (idx: number, dir: -1 | 1) => void;
}

export function RunnerStepList({
  dict,
  requests,
  checkedSet,
  running,
  onToggleReq,
  onSelectAll,
  onSelectNone,
  onMoveStep,
}: RunnerStepListProps) {
  return (
    <div className="lg:col-span-4 flex flex-col min-h-0 bg-slate-900/40">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
        <span className="font-medium text-slate-300">
          {dict.runnerSteps} ({checkedSet.size}/{requests.length})
        </span>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onSelectAll} className="text-[11px] text-indigo-400 hover:underline cursor-pointer">
            {dict.runnerSelectAll}
          </button>
          <button type="button" onClick={onSelectNone} className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer">
            {dict.runnerSelectNone}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
        {requests.map((req, idx) => {
          const checked = checkedSet.has(req.id);
          const exCount = (req.extractors ?? []).filter((e) => e.enabled).length;
          const asCount = req.assertions.filter((a) => a.enabled).length;
          const hasScript = Boolean(req.preRequestScript?.trim() || req.postResponseScript?.trim());
          return (
            <div
              key={req.id}
              className={`p-2 rounded-lg border flex items-center gap-2 text-xs transition-colors ${
                checked ? "border-indigo-500/40 bg-slate-950/90" : "border-slate-800 bg-slate-950/40 opacity-60"
              }`}
            >
              <input
                type="checkbox"
                checked={checked}
                onChange={() => onToggleReq(req.id)}
                className="accent-indigo-500 cursor-pointer"
              />
              <span className="text-[10px] font-mono text-slate-500 w-4">{idx + 1}</span>
              <span className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(req.method)}`}>
                {req.method}
              </span>
              <div className="min-w-0 flex-1 cursor-pointer" onClick={() => onToggleReq(req.id)}>
                <div className="font-medium text-slate-200 truncate">{req.name}</div>
                <div className="text-[10px] font-mono text-slate-500 truncate">{req.url}</div>
              </div>
              <div className="flex items-center gap-0.5 shrink-0 text-[10px] font-mono">
                {hasScript && <span className="px-1 py-0.5 rounded bg-emerald-950 text-emerald-400">JS</span>}
                {asCount > 0 && <span className="px-1 py-0.5 rounded bg-slate-800 text-slate-300">A:{asCount}</span>}
                {exCount > 0 && <span className="px-1 py-0.5 rounded bg-indigo-950 text-indigo-400">E:{exCount}</span>}
                <button type="button" disabled={running || idx === 0} onClick={() => onMoveStep(idx, -1)} title={dict.moveStepUp} aria-label={dict.moveStepUp} className="p-0.5 text-slate-500 hover:text-indigo-400 disabled:opacity-30 cursor-pointer">
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button type="button" disabled={running || idx === requests.length - 1} onClick={() => onMoveStep(idx, 1)} title={dict.moveStepDown} aria-label={dict.moveStepDown} className="p-0.5 text-slate-500 hover:text-indigo-400 disabled:opacity-30 cursor-pointer">
                  <ArrowDown className="w-3 h-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
