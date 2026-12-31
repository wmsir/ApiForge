import {
  ChevronRight, FlaskConical, FolderTree, Layers, Plus, Save, ShieldAlert, Sparkles, Trash2, X,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { KeyValueItem } from "../../types/api";

export type ApiCaseCategory = "normal" | "edge" | "security" | "custom";

export interface ApiEndpointCaseItem {
  id: string;
  endpointId: string;
  name: string;
  category: ApiCaseCategory;
  description?: string;
  method?: string;
  url?: string;
  headers?: KeyValueItem[];
  queryParams?: KeyValueItem[];
  body?: string;
  expectedStatus?: number;
  updatedAtMs?: number;
}

export interface InheritanceChainLayer {
  scope: "collection" | "folder" | "request";
  name: string;
  authSummary: string;
  headersCount: number;
  hasPreScript: boolean;
  hasTestScript: boolean;
}

export interface ApiCasesBarProps {
  dict: I18nDict;
  endpointId: string;
  cases: ApiEndpointCaseItem[];
  activeCaseId?: string | null;
  inheritanceLayers?: InheritanceChainLayer[];
  onSelectCase: (item: ApiEndpointCaseItem) => void;
  onSaveNewCase: (draft: { name: string; category: ApiCaseCategory }) => void;
  onUpdateCase?: (id: string) => void;
  onDeleteCase: (id: string) => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

const CATEGORY_STYLE: Record<ApiCaseCategory, string> = {
  normal: "bg-emerald-400",
  edge: "bg-amber-400",
  security: "bg-rose-400",
  custom: "bg-sky-400",
};

export function ApiCasesBar({
  dict, endpointId, cases, activeCaseId, inheritanceLayers = [],
  onSelectCase, onSaveNewCase, onUpdateCase, onDeleteCase,
}: ApiCasesBarProps) {
  const [filter, setFilter] = useState<"all" | ApiCaseCategory>("all");
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCat, setNewCat] = useState<ApiCaseCategory>("normal");
  const [showChain, setShowChain] = useState(false);

  const endpointCases = useMemo(
    () => cases.filter((c) => c.endpointId === endpointId),
    [cases, endpointId],
  );
  const visibleCases = useMemo(
    () => (filter === "all" ? endpointCases : endpointCases.filter((c) => c.category === filter)),
    [endpointCases, filter],
  );

  const handleCreate = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    onSaveNewCase({ name: trimmed, category: newCat });
    setNewName("");
    setCreating(false);
  };

  const categoryPills: Array<{ id: "all" | ApiCaseCategory; label: string }> = [
    { id: "all", label: `${tr(dict, "casesAll", "All")} (${endpointCases.length})` },
    { id: "normal", label: tr(dict, "casesNormal", "Normal") },
    { id: "edge", label: tr(dict, "casesEdge", "Edge") },
    { id: "security", label: tr(dict, "casesSecurity", "Security") },
  ];

  const preOrder = inheritanceLayers.filter((l) => l.hasPreScript).map((l) => `${l.scope}:${l.name}`);
  const testOrder = inheritanceLayers.filter((l) => l.hasTestScript).map((l) => `${l.scope}:${l.name}`);

  return (
    <div className="relative px-3 py-1.5 border-b border-slate-800 bg-slate-950/70 flex items-center justify-between gap-2 flex-wrap text-xs">
      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 mr-1">
          <FlaskConical className="w-3.5 h-3.5 text-indigo-400" />
          <span>{tr(dict, "casesLabel", "Cases")}</span>
        </span>

        {categoryPills.map((pill) => (
          <button
            key={pill.id}
            type="button"
            onClick={() => setFilter(pill.id)}
            className={`px-2 py-0.5 rounded text-[11px] border cursor-pointer ${
              filter === pill.id
                ? "border-indigo-500/50 bg-indigo-950 text-indigo-300"
                : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
          >
            {pill.label}
          </button>
        ))}

        <span className="h-3.5 w-px bg-slate-800 mx-0.5" />

        {visibleCases.map((item) => {
          const active = item.id === activeCaseId;
          return (
            <div
              key={item.id}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] ${
                active
                  ? "border-indigo-500 bg-indigo-950/80 text-indigo-200"
                  : "border-slate-700/80 bg-slate-900 text-slate-300 hover:border-indigo-500/50"
              }`}
            >
              <button
                type="button"
                onClick={() => onSelectCase(item)}
                className="inline-flex items-center gap-1.5 cursor-pointer max-w-[140px] truncate"
                title={item.description || item.name}
              >
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${CATEGORY_STYLE[item.category]}`} />
                <span className="truncate">{item.name}</span>
              </button>
              {active && onUpdateCase && (
                <button
                  type="button"
                  onClick={() => onUpdateCase(item.id)}
                  title={tr(dict, "casesUpdateSnapshot", "Overwrite case with current request")}
                  className="text-slate-400 hover:text-emerald-400 cursor-pointer"
                >
                  <Save className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onDeleteCase(item.id)}
                title={tr(dict, "casesDelete", "Delete case")}
                className="text-slate-500 hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          );
        })}

        {creating ? (
          <div className="inline-flex items-center gap-1 bg-slate-900 border border-indigo-500/50 rounded-md px-1.5 py-0.5">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") { e.preventDefault(); handleCreate(); }
                if (e.key === "Escape") setCreating(false);
              }}
              placeholder={tr(dict, "casesNamePh", "Case name...")}
              autoFocus
              className="w-28 bg-transparent text-[11px] text-slate-100 outline-none"
            />
            <select
              value={newCat}
              onChange={(e) => setNewCat(e.target.value as ApiCaseCategory)}
              className="bg-slate-950 text-[11px] text-slate-200 rounded px-1 py-0.5 border border-slate-700 outline-none"
            >
              <option value="normal">Normal</option>
              <option value="edge">Edge</option>
              <option value="security">Security</option>
              <option value="custom">Custom</option>
            </select>
            <button type="button" onClick={handleCreate} className="px-1.5 py-0.5 rounded bg-indigo-500 hover:bg-indigo-600 text-white text-[11px] font-medium cursor-pointer">
              {tr(dict, "save", "Save")}
            </button>
            <button type="button" onClick={() => setCreating(false)} className="text-slate-400 hover:text-slate-200 cursor-pointer">
              <X className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="px-2 py-0.5 rounded-md border border-dashed border-slate-700 hover:border-indigo-500 text-slate-300 hover:text-indigo-300 inline-flex items-center gap-1 text-[11px] cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>{tr(dict, "casesNew", "New Case")}</span>
          </button>
        )}
      </div>

      <div className="relative">
        <button
          type="button"
          onClick={() => setShowChain((v) => !v)}
          className={`px-2 py-0.5 rounded-md border text-[11px] inline-flex items-center gap-1 cursor-pointer ${
            showChain
              ? "border-indigo-500 bg-indigo-950 text-indigo-300"
              : "border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60"
          }`}
        >
          <Layers className="w-3 h-3 text-indigo-400" />
          <span>{tr(dict, "inheritanceChainBtn", "Inheritance Chain")}</span>
          {inheritanceLayers.length > 0 && (
            <span className="font-mono text-[10px] text-slate-400">({inheritanceLayers.length})</span>
          )}
        </button>

        {showChain && (
          <div className="absolute right-0 top-full mt-1.5 z-40 w-96 max-w-[90vw] rounded-xl border border-slate-700 bg-slate-950 shadow-2xl p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5">
                <FolderTree className="w-3.5 h-3.5 text-indigo-400" />
                <span>{tr(dict, "inheritanceTitle", "Execution & Inheritance Order")}</span>
              </span>
              <button type="button" onClick={() => setShowChain(false)} className="text-slate-400 hover:text-slate-100 cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {inheritanceLayers.length === 0 ? (
              <div className="text-[11px] text-slate-400 py-2">
                {tr(dict, "inheritanceEmpty", "Standalone request with no parent folder or collection overrides.")}
              </div>
            ) : (
              <div className="space-y-1.5">
                {inheritanceLayers.map((layer, idx) => (
                  <div key={`${layer.scope}-${layer.name}-${idx}`} className="p-2 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-100 truncate inline-flex items-center gap-1">
                        {idx > 0 && <ChevronRight className="w-3 h-3 text-slate-500" />}
                        <span className="uppercase font-mono text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-indigo-300">{layer.scope}</span>
                        <span className="truncate">{layer.name}</span>
                      </span>
                      <span className="font-mono text-[10px] text-slate-400 shrink-0">{layer.headersCount} hdrs</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap text-[10px] font-mono">
                      <span className="text-emerald-300 inline-flex items-center gap-1"><ShieldAlert className="w-3 h-3" />Auth: {layer.authSummary}</span>
                      {layer.hasPreScript && <span className="px-1.5 py-0.2 rounded bg-amber-950 text-amber-300 border border-amber-500/30">Pre-req</span>}
                      {layer.hasTestScript && <span className="px-1.5 py-0.2 rounded bg-sky-950 text-sky-300 border border-sky-500/30">Tests</span>}
                    </div>
                  </div>
                ))}
                <div className="pt-1 border-t border-slate-800 space-y-1 text-[10px] font-mono text-slate-400">
                  <div className="inline-flex items-center gap-1 text-amber-300">
                    <Sparkles className="w-3 h-3" />
                    <span>Pre-request: {preOrder.length ? preOrder.join(" → ") : "None"}</span>
                  </div>
                  <div className="text-sky-300">Tests: {testOrder.length ? testOrder.join(" → ") : "None"}</div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
