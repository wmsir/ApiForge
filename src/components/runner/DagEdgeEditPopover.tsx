import { Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import type { DagBranchKind } from "../../types/v050";

export interface DagEdgeEditPopoverProps {
  dict: I18nDict;
  fromLabel: string;
  toLabel: string;
  branch: DagBranchKind;
  varMapping: Record<string, string>;
  onSave: (branch: DagBranchKind, varMapping: Record<string, string>) => void;
  onDelete: () => void;
  onClose: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const BRANCHES: readonly { id: DagBranchKind; label: string; active: string }[] = [
  { id: "next", label: "next", active: "bg-indigo-500 text-white border-indigo-500" },
  { id: "true", label: "true", active: "bg-emerald-600 text-white border-emerald-500" },
  { id: "false", label: "false", active: "bg-amber-600 text-white border-amber-500" },
];
const ROW_INP = "px-1.5 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100 font-mono text-[11px] outline-none focus:border-indigo-500";

export function DagEdgeEditPopover({
  dict, fromLabel, toLabel, branch, varMapping, onSave, onDelete, onClose,
}: DagEdgeEditPopoverProps) {
  const [draftBranch, setDraftBranch] = useState<DagBranchKind>(branch);
  const [rows, setRows] = useState<{ target: string; source: string }[]>(() =>
    Object.entries(varMapping).map(([target, source]) => ({ target, source }))
  );

  const handleSave = () => {
    const nextMap: Record<string, string> = {};
    for (const r of rows) {
      const k = r.target.trim(), v = r.source.trim();
      if (k && v) nextMap[k] = v;
    }
    onSave(draftBranch, nextMap);
  };

  return (
    <div
      data-edge-popover="true"
      onPointerDown={(e) => e.stopPropagation()}
      className="absolute top-12 right-3 z-20 w-80 max-w-[calc(100%-1.5rem)] rounded-xl border border-slate-700 bg-slate-900/95 shadow-2xl p-3 space-y-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div className="min-w-0">
          <div className="font-semibold text-slate-100">{tr(dict, "dagEdgeEditTitle", "Edit Edge")}</div>
          <div className="text-[10px] font-mono text-slate-400 truncate">{fromLabel} → {toLabel}</div>
        </div>
        <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-3.5 h-3.5" /></button>
      </div>

      <div className="space-y-1">
        <span className="block text-[10px] font-semibold uppercase tracking-wide text-slate-400">{tr(dict, "dagEdgeBranchLabel", "Branch")}</span>
        <div className="grid grid-cols-3 gap-1.5">
          {BRANCHES.map((b) => (
            <button key={b.id} type="button" onClick={() => setDraftBranch(b.id)} className={`py-1 rounded-md border font-mono text-[11px] font-semibold cursor-pointer ${draftBranch === b.id ? b.active : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/50"}`}>{b.label}</button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{tr(dict, "dagEdgeVarMapping", "Variable Mapping")}</span>
          <button type="button" onClick={() => setRows((prev) => [...prev, { target: "", source: "" }])} className="px-1.5 py-0.5 rounded border border-slate-700 bg-slate-950 text-indigo-300 hover:border-indigo-500/60 inline-flex items-center gap-0.5 text-[10px] cursor-pointer">
            <Plus className="w-3 h-3" /><span>{tr(dict, "dagEdgeAddMapping", "Add")}</span>
          </button>
        </div>
        {rows.length === 0 ? (
          <div className="text-[10px] text-slate-500 italic py-1">{tr(dict, "dagEdgeNoMapping", "No variable mappings. Map targetVar <- sourceVar or {{expr}}.")}</div>
        ) : (
          <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
            {rows.map((row, idx) => (
              <div key={idx} className="flex items-center gap-1">
                <input value={row.target} onChange={(e) => setRows((p) => p.map((r, i) => (i === idx ? { ...r, target: e.target.value } : r)))} placeholder="targetVar" className={`w-28 ${ROW_INP}`} />
                <span className="text-slate-500 font-mono text-[10px] shrink-0">←</span>
                <input value={row.source} onChange={(e) => setRows((p) => p.map((r, i) => (i === idx ? { ...r, source: e.target.value } : r)))} placeholder="sourceVar / {{expr}}" className={`flex-1 min-w-0 ${ROW_INP}`} />
                <button type="button" onClick={() => setRows((p) => p.filter((_, i) => i !== idx))} aria-label={dict.removeRow} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer shrink-0"><Trash2 className="w-3 h-3" /></button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-800">
        <button type="button" onClick={onDelete} className="px-2 py-1 rounded-md border border-rose-500/40 bg-rose-950/60 text-rose-300 hover:bg-rose-900/60 inline-flex items-center gap-1 cursor-pointer">
          <Trash2 className="w-3 h-3" /><span>{tr(dict, "dagEdgeDeleteBtn", "Delete Edge")}</span>
        </button>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={onClose} className="px-2 py-1 rounded-md border border-slate-700 text-slate-300 hover:border-slate-500 cursor-pointer">{dict.cancel}</button>
          <button type="button" onClick={handleSave} className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold cursor-pointer">{dict.save}</button>
        </div>
      </div>
    </div>
  );
}
