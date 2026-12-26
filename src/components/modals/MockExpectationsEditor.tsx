import { ArrowDown, ArrowUp, Check, Loader2, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { MockExpectationRule } from "../../types/v050";
import { KeyValueEditor } from "../KeyValueEditor";

export interface MockExpectationsEditorProps {
  dict: I18nDict;
  expectations: MockExpectationRule[];
  onChange: (next: MockExpectationRule[]) => void;
  onSyncServer: (next: MockExpectationRule[]) => Promise<void>;
}

const METHODS = ["ANY", "GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const TEMPLATE_TOKENS = [
  "{{$uuid}}",
  "{{$timestamp}}",
  "{{req.method}}",
  "{{req.path}}",
  "{{req.query.id}}",
  "{{req.header.x-request-id}}",
  "{{req.body.name}}",
] as const;

const INP = "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function createRule(existing: MockExpectationRule[]): MockExpectationRule {
  const maxPrio = existing.reduce((acc, r) => Math.max(acc, r.priority), 0);
  return {
    id: `exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: `Expectation ${existing.length + 1}`,
    enabled: true,
    priority: maxPrio > 0 ? maxPrio + 10 : 100,
    method: "POST",
    path: "/api/items",
    matchPrefix: false,
    queryMatchers: [],
    headerMatchers: [],
    bodyJsonPath: "",
    bodyExpected: "",
    status: 200,
    delayMs: 0,
    headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
    responseTemplate: '{\n  "id": "{{$uuid}}",\n  "timestamp": "{{$timestamp}}",\n  "echoId": "{{req.query.id}}",\n  "name": "{{req.body.name}}"\n}',
  };
}

export function MockExpectationsEditor({
  dict, expectations, onChange, onSyncServer,
}: MockExpectationsEditorProps) {
  const sorted = useMemo(
    () => [...expectations].sort((a, b) => b.priority - a.priority),
    [expectations]
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => sorted[0]?.id ?? null);
  const [subTab, setSubTab] = useState<"matchers" | "response">("matchers");
  const [syncing, setSyncing] = useState(false);
  const [syncOk, setSyncOk] = useState(false);
  const [syncErr, setSyncErr] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  useEffect(() => {
    if (selectedId && expectations.some((e) => e.id === selectedId)) return;
    setSelectedId(sorted[0]?.id ?? null);
  }, [expectations, selectedId, sorted]);

  const selected = useMemo(
    () => expectations.find((e) => e.id === selectedId) ?? sorted[0] ?? null,
    [expectations, selectedId, sorted]
  );

  const patchSelected = (patch: Partial<MockExpectationRule>) => {
    if (!selected) return;
    onChange(expectations.map((r) => (r.id === selected.id ? { ...r, ...patch } : r)));
  };

  const handleAdd = () => {
    const rule = createRule(expectations);
    onChange([rule, ...expectations]);
    setSelectedId(rule.id);
  };

  const handleDelete = (id: string) => {
    const next = expectations.filter((r) => r.id !== id);
    onChange(next);
    if (selectedId === id) setSelectedId(next[0]?.id ?? null);
  };

  const handleMove = (id: string, dir: -1 | 1) => {
    const idx = sorted.findIndex((r) => r.id === id);
    const swapIdx = idx + dir;
    if (idx < 0 || swapIdx < 0 || swapIdx >= sorted.length) return;
    const reordered = [...sorted];
    const [moved] = reordered.splice(idx, 1);
    if (!moved) return;
    reordered.splice(swapIdx, 0, moved);
    const topPrio = reordered.length * 10;
    const withPriorities = reordered.map((r, i) => ({ ...r, priority: topPrio - i * 10 }));
    onChange(withPriorities);
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncErr(null);
    setSyncOk(false);
    try {
      await onSyncServer(sorted);
      setSyncOk(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setSyncOk(false), 2000);
    } catch (err) {
      setSyncErr(extractErrorMessage(err));
    } finally {
      setSyncing(false);
    }
  };

  const insertToken = (tok: string) => {
    if (!selected) return;
    patchSelected({ responseTemplate: `${selected.responseTemplate}${tok}` });
  };

  return (
    <div className="flex flex-col min-h-0 h-full text-xs bg-slate-900/40 rounded-xl border border-slate-800 overflow-hidden">
      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Sparkles className="w-4 h-4 text-indigo-400" />
          <span>{tr(dict, "mockExpTitle", "Advanced Mock Expectations")}</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-slate-300">{expectations.length}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={handleAdd} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
            <Plus className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "mockExpAdd", "New Expectation")}</span>
          </button>
          <button type="button" disabled={syncing} onClick={() => void handleSync()} className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            {syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : syncOk ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{tr(dict, "mockExpSyncBtn", "Sync to Mock Server")}</span>
          </button>
        </div>
      </div>

      {syncErr && <div className="mx-3 mt-2 px-2.5 py-1.5 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{syncErr}</div>}

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[260px_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="overflow-y-auto p-2 space-y-1 bg-slate-950/50">
          {sorted.length === 0 ? (
            <div className="p-4 text-center text-slate-500">{tr(dict, "mockExpEmpty", "No expectations yet. Add one to match query, headers, or JSON body fields.")}</div>
          ) : (
            sorted.map((r, idx) => (
              <div
                key={r.id}
                onClick={() => setSelectedId(r.id)}
                className={`p-2 rounded-lg border cursor-pointer space-y-1 ${selected?.id === r.id ? "bg-indigo-950/70 border-indigo-500/50 text-slate-100" : "bg-slate-900/50 border-slate-800 text-slate-300 hover:border-slate-700"}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <input type="checkbox" checked={r.enabled} onClick={(e) => e.stopPropagation()} onChange={(e) => onChange(expectations.map((x) => (x.id === r.id ? { ...x, enabled: e.target.checked } : x)))} className="accent-indigo-500" />
                    <span className="font-semibold truncate">{r.name || r.path}</span>
                  </div>
                  <span className="px-1.5 py-0.2 rounded bg-slate-950 border border-slate-700 font-mono text-[10px] text-indigo-300 shrink-0">P{r.priority}</span>
                </div>
                <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                  <div className="flex items-center gap-1 min-w-0">
                    <span className="px-1 rounded bg-indigo-950 text-indigo-300 border border-indigo-500/30">{r.method}</span>
                    <span className="text-slate-400 truncate">{r.path}</span>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button type="button" disabled={idx === 0} onClick={(e) => { e.stopPropagation(); handleMove(r.id, -1); }} aria-label="Move up" className="p-0.5 text-slate-400 hover:text-indigo-300 disabled:opacity-30 cursor-pointer"><ArrowUp className="w-3 h-3" /></button>
                    <button type="button" disabled={idx === sorted.length - 1} onClick={(e) => { e.stopPropagation(); handleMove(r.id, 1); }} aria-label="Move down" className="p-0.5 text-slate-400 hover:text-indigo-300 disabled:opacity-30 cursor-pointer"><ArrowDown className="w-3 h-3" /></button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); handleDelete(r.id); }} aria-label={dict.delete} className="p-0.5 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3 h-3" /></button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="overflow-y-auto p-3 space-y-3">
          {!selected ? (
            <div className="h-full flex items-center justify-center text-slate-500">{dict.mockEmptySelect}</div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <label className="sm:col-span-5 space-y-1"><span className="block text-[11px] text-slate-400">{dict.mockRuleName}</span><input value={selected.name} onChange={(e) => patchSelected({ name: e.target.value })} className={INP} /></label>
                <label className="sm:col-span-2 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "mockExpPriority", "Priority")}</span><input type="number" value={selected.priority} onChange={(e) => patchSelected({ priority: Number(e.target.value) || 0 })} className={INP} /></label>
                <label className="sm:col-span-2 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "mockExpStatus", "Status")}</span><input type="number" min={100} max={599} value={selected.status} onChange={(e) => patchSelected({ status: Number(e.target.value) || 200 })} className={`${INP} text-emerald-400`} /></label>
                <label className="sm:col-span-3 space-y-1"><span className="block text-[11px] text-slate-400">{dict.mockDelayMs}</span><input type="number" min={0} max={30000} value={selected.delayMs} onChange={(e) => patchSelected({ delayMs: Math.max(0, Number(e.target.value) || 0) })} className={INP} /></label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                <select value={selected.method} onChange={(e) => patchSelected({ method: e.target.value })} className="sm:col-span-3 px-2 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-indigo-300">
                  {METHODS.map((m) => <option key={m} value={m} className="bg-slate-900">{m}</option>)}
                </select>
                <input value={selected.path} onChange={(e) => patchSelected({ path: e.target.value })} placeholder="/api/orders/:id" className={`${INP} sm:col-span-6`} />
                <label className="sm:col-span-3 inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={selected.matchPrefix} onChange={(e) => patchSelected({ matchPrefix: e.target.checked })} className="accent-indigo-500" />
                  <span>{dict.mockPrefix}</span>
                </label>
              </div>

              <div className="flex items-center gap-1 border-b border-slate-800 pb-1.5">
                {([{ id: "matchers" as const, label: tr(dict, "mockExpMatchersTab", "Request Matchers") }, { id: "response" as const, label: tr(dict, "mockExpResponseTab", "Dynamic Response Template") }]).map((t) => (
                  <button key={t.id} type="button" onClick={() => setSubTab(t.id)} className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${subTab === t.id ? "bg-indigo-950 text-indigo-300 border border-indigo-500/40" : "text-slate-400 hover:text-slate-100"}`}>{t.label}</button>
                ))}
              </div>

              {subTab === "matchers" ? (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-slate-400">{tr(dict, "mockExpQueryMatchers", "Query Parameter Matchers")}</div>
                    <KeyValueEditor items={selected.queryMatchers} onChange={(queryMatchers) => patchSelected({ queryMatchers })} keyPlaceholder="status" valuePlaceholder="active" addLabel={tr(dict, "mockExpAddQuery", "Add Query Matcher")} allowBulkEdit={false} />
                  </div>
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-slate-400">{tr(dict, "mockExpHeaderMatchers", "Header Matchers")}</div>
                    <KeyValueEditor items={selected.headerMatchers} onChange={(headerMatchers) => patchSelected({ headerMatchers })} keyPlaceholder="X-Tenant" valuePlaceholder="acme" addLabel={tr(dict, "mockExpAddHeader", "Add Header Matcher")} allowBulkEdit={false} />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "mockExpBodyJsonPath", "JSON Body JSONPath")}</span><input value={selected.bodyJsonPath} onChange={(e) => patchSelected({ bodyJsonPath: e.target.value })} placeholder="$.user.role" className={INP} /></label>
                    <label className="space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "mockExpBodyExpected", "Expected Value")}</span><input value={selected.bodyExpected} onChange={(e) => patchSelected({ bodyExpected: e.target.value })} placeholder="admin" className={INP} /></label>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="space-y-1">
                    <div className="text-[11px] font-semibold text-slate-400">{tr(dict, "mockExpRespHeaders", "Response Headers")}</div>
                    <KeyValueEditor items={selected.headers} onChange={(headers) => patchSelected({ headers })} keyPlaceholder="Content-Type" valuePlaceholder="application/json" addLabel={tr(dict, "mockExpAddRespHeader", "Add Header")} allowBulkEdit={false} />
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] font-semibold text-slate-400">{tr(dict, "mockExpTemplate", "Response Template")}</span>
                      <div className="flex items-center gap-1 flex-wrap">
                        {TEMPLATE_TOKENS.map((tok) => (
                          <button key={tok} type="button" onClick={() => insertToken(tok)} className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 hover:border-indigo-500/60 font-mono text-[10px] text-indigo-300 cursor-pointer">{tok}</button>
                        ))}
                      </div>
                    </div>
                    <textarea rows={8} value={selected.responseTemplate} onChange={(e) => patchSelected({ responseTemplate: e.target.value })} className={`${INP} resize-y`} />
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
