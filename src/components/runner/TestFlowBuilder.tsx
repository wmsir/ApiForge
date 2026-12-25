import {
  ArrowDown, ArrowUp, CheckCircle2, Clock, Code2, Copy, Database, GitBranch, Layers,
  MinusCircle, Play, Plus, Repeat, Save, Send, Square, Trash2, Workflow, XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { deleteWorkspaceAsset, listWorkspaceAssets, saveWorkspaceAsset } from "../../services/v028Bridge";
import type { CollectionFile, EnvVariable } from "../../types/api";
import type { FlowNode, FlowNodeType, FlowRunReport, FlowStepOutcome, SavedTestFlow } from "../../types/v028";
import { executeTestFlow, formatFlowReportJunit, formatFlowReportMarkdown } from "../../utils/flowEngine";
import { formatMs, statusBadgeClass } from "../../utils/format";
import { FlowCanvasView } from "./FlowCanvasView";
import { FreeDagCanvasView } from "./FreeDagCanvasView";

export interface TestFlowBuilderProps {
  dict: I18nDict;
  locale: Locale;
  collection: CollectionFile | null;
  envVariables: EnvVariable[];
  globalVars?: EnvVariable[];
  onNotify: (msg: string) => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

const NODE_META: readonly { type: FlowNodeType; key: string; fb: string; border: string; accent: string; icon: typeof Send }[] = [
  { type: "request", key: "flowNodeRequest", fb: "Request", border: "border-l-indigo-500", accent: "text-indigo-300", icon: Send },
  { type: "condition", key: "flowNodeCondition", fb: "IF / ELSE", border: "border-l-amber-500", accent: "text-amber-300", icon: GitBranch },
  { type: "loop", key: "flowNodeLoop", fb: "Loop", border: "border-l-sky-500", accent: "text-sky-300", icon: Repeat },
  { type: "delay", key: "flowNodeDelay", fb: "Delay", border: "border-l-slate-500", accent: "text-slate-300", icon: Clock },
  { type: "db_query", key: "flowNodeDb", fb: "DB Query", border: "border-l-emerald-500", accent: "text-emerald-300", icon: Database },
  { type: "script", key: "flowNodeScript", fb: "Script", border: "border-l-violet-500", accent: "text-violet-300", icon: Code2 },
  { type: "parallel", key: "flowNodeParallel", fb: "Parallel", border: "border-l-rose-500", accent: "text-rose-300", icon: Layers },
];
const DB_PORTS: Record<string, number> = { redis: 6379, mysql: 3306, postgres: 5432 };

function makeNode(type: FlowNodeType, col: CollectionFile | null): FlowNode {
  const id = `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const req = col?.requests[0];
  if (type === "request") return { id, type, name: req?.name ?? "Request", enabled: true, requestId: req?.id ?? "" };
  if (type === "condition") return { id, type, name: "IF Condition", enabled: true, expression: "status === 200", children: [], elseChildren: [] };
  if (type === "loop") return { id, type, name: "Loop", enabled: true, loopCount: 3, loopVar: "loopIndex", children: [] };
  if (type === "delay") return { id, type, name: "Delay", enabled: true, delayMs: 500 };
  if (type === "db_query") return { id, type, name: "DB Query", enabled: true, dbConfig: { engine: "redis", host: "127.0.0.1", port: 6379, command: "PING" } };
  if (type === "script") return { id, type, name: "Script", enabled: true, scriptCode: "// pm.environment.set('key', 'value');" };
  return { id, type, name: "Parallel Group", enabled: true, children: [] };
}

const makeFlow = (collectionId: string, count: number): SavedTestFlow => ({
  id: `flow-${Date.now().toString(36)}`, name: `Test Flow #${count + 1}`, description: "", collectionId, nodes: [], updatedAt: Date.now(),
});

function walkNodes(nodes: FlowNode[], visit: (list: FlowNode[]) => FlowNode[]): FlowNode[] {
  return visit(nodes).map((n) => ({
    ...n,
    children: n.children ? walkNodes(n.children, visit) : n.children,
    elseChildren: n.elseChildren ? walkNodes(n.elseChildren, visit) : n.elseChildren,
  }));
}

function moveSibling(list: FlowNode[], id: string, dir: -1 | 1): FlowNode[] {
  const i = list.findIndex((n) => n.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

function BranchAdder({ dict, label, onAdd }: { dict: I18nDict; label: string; onAdd: (t: FlowNodeType) => void }) {
  const [pick, setPick] = useState<FlowNodeType>("request");
  return (
    <div className="flex items-center justify-between gap-2 text-[11px] pt-1">
      <span className="font-semibold text-slate-400 uppercase tracking-wide">{label}</span>
      <div className="flex items-center gap-1">
        <select value={pick} onChange={(e) => setPick(e.target.value as FlowNodeType)} aria-label={label} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-950 text-slate-200 text-[11px]">
          {NODE_META.map((m) => <option key={m.type} value={m.type}>{tr(dict, m.key, m.fb)}</option>)}
        </select>
        <button type="button" onClick={() => onAdd(pick)} className="h-6 px-2 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-0.5 cursor-pointer">
          <Plus className="w-3 h-3" /><span>{tr(dict, "flowAddStep", "Add Step")}</span>
        </button>
      </div>
    </div>
  );
}

export function TestFlowBuilder({ dict, locale, collection, envVariables, globalVars = [], onNotify }: TestFlowBuilderProps) {
  const [savedFlows, setSavedFlows] = useState<SavedTestFlow[]>([]);
  const [flow, setFlow] = useState<SavedTestFlow>(() => makeFlow(collection?.id ?? "", 0));
  const [running, setRunning] = useState(false);
  const [liveSteps, setLiveSteps] = useState<FlowStepOutcome[]>([]);
  const [report, setReport] = useState<FlowRunReport | null>(null);
  const [viewMode, setViewMode] = useState<"tree" | "canvas" | "free">("tree");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const cancelRef = useRef(false);

  const loadFlows = useCallback(async () => {
    try {
      const sorted = [...(await listWorkspaceAssets<SavedTestFlow>("flows"))].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      setSavedFlows(sorted);
      return sorted;
    } catch { return []; }
  }, []);

  useEffect(() => {
    void loadFlows().then((list) => {
      const match = list.find((f) => f.collectionId === collection?.id) ?? list[0];
      if (match) setFlow(match);
    });
  }, [loadFlows, collection?.id]);

  const mutateNodes = (visit: (list: FlowNode[]) => FlowNode[]) => setFlow((f) => ({ ...f, nodes: walkNodes(f.nodes, visit) }));
  const patchNode = (id: string, patch: Partial<FlowNode>) => mutateNodes((l) => l.map((n) => (n.id === id ? { ...n, ...patch } : n)));
  const appendChild = (parentId: string, branch: "children" | "elseChildren", type: FlowNodeType) =>
    mutateNodes((l) => l.map((n) => (n.id === parentId ? { ...n, [branch]: [...(n[branch] ?? []), makeNode(type, collection)] } : n)));

  const handleSave = async () => {
    try {
      const payload: SavedTestFlow = { ...flow, name: flow.name.trim() || "Untitled Flow", collectionId: collection?.id ?? flow.collectionId, updatedAt: Date.now() };
      await saveWorkspaceAsset<SavedTestFlow>("flows", payload.id, payload);
      setFlow(payload);
      await loadFlows();
      onNotify(`${tr(dict, "flowSaved", "Test flow saved")}: ${payload.name}`);
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleDelete = async () => {
    try {
      await deleteWorkspaceAsset("flows", flow.id);
      const rest = await loadFlows();
      setFlow(rest[0] ?? makeFlow(collection?.id ?? "", 0));
      setReport(null);
      setLiveSteps([]);
      onNotify(tr(dict, "flowDeleted", "Test flow deleted"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleRun = async () => {
    if (!collection || running || flow.nodes.length === 0) return;
    cancelRef.current = false;
    setRunning(true);
    setLiveSteps([]);
    setReport(null);
    try {
      setReport(await executeTestFlow(flow, collection, envVariables, globalVars, {
        isCancelled: () => cancelRef.current,
        onStep: (step) => setLiveSteps((prev) => [...prev, step]),
      }));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setRunning(false); }
  };

  const handleCopy = async (kind: "md" | "junit") => {
    if (!report) return;
    try {
      await copyTextToClipboard(kind === "md" ? formatFlowReportMarkdown(report) : formatFlowReportJunit(report));
      onNotify(dict.copied);
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const renderNodes = (nodes: FlowNode[]) => nodes.map((node, idx) => {
    const meta = NODE_META.find((m) => m.type === node.type) ?? NODE_META[0]!;
    const Icon = meta.icon;
    const db = node.dbConfig ?? { engine: "redis", host: "127.0.0.1", port: 6379, command: "PING" };
    return (
      <div key={node.id} className={`rounded-lg border border-slate-800 border-l-2 bg-slate-900/70 p-2.5 space-y-2 ${meta.border} ${node.enabled ? "" : "opacity-55"}`}>
        <div className="flex items-center gap-1.5 flex-wrap">
          <input type="checkbox" checked={node.enabled} aria-label={node.name} onChange={(e) => patchNode(node.id, { enabled: e.target.checked })} className="accent-indigo-500 cursor-pointer" />
          <span className={`inline-flex items-center gap-1 text-[10px] font-mono font-semibold uppercase ${meta.accent}`}><Icon className="w-3 h-3" />{tr(dict, meta.key, meta.fb)}</span>
          <input value={node.name} onChange={(e) => patchNode(node.id, { name: e.target.value })} aria-label={tr(dict, "flowNamePlaceholder", "Flow name")} className="flex-1 min-w-28 h-6 px-2 rounded border border-slate-700 bg-slate-950 text-slate-100 text-xs outline-none focus:border-indigo-500" />
          <button type="button" disabled={idx === 0} aria-label={dict.moveStepUp} onClick={() => mutateNodes((l) => moveSibling(l, node.id, -1))} className="p-0.5 text-slate-500 hover:text-indigo-400 disabled:opacity-30 cursor-pointer"><ArrowUp className="w-3.5 h-3.5" /></button>
          <button type="button" disabled={idx === nodes.length - 1} aria-label={dict.moveStepDown} onClick={() => mutateNodes((l) => moveSibling(l, node.id, 1))} className="p-0.5 text-slate-500 hover:text-indigo-400 disabled:opacity-30 cursor-pointer"><ArrowDown className="w-3.5 h-3.5" /></button>
          <button type="button" aria-label={dict.removeRow} onClick={() => mutateNodes((l) => l.filter((x) => x.id !== node.id))} className="p-0.5 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
        </div>

        {node.type === "request" && (
          <select value={node.requestId ?? ""} aria-label={tr(dict, "flowSelectRequest", "Select request")} onChange={(e) => { const r = collection?.requests.find((x) => x.id === e.target.value); patchNode(node.id, { requestId: e.target.value, name: r?.name ?? node.name }); }} className="w-full h-7 px-2 rounded border border-slate-700 bg-slate-950 text-slate-100 font-mono text-[11px]">
            <option value="">{tr(dict, "flowSelectRequest", "Select request...")}</option>
            {(collection?.requests ?? []).map((r) => <option key={r.id} value={r.id}>[{r.method}] {r.name}</option>)}
          </select>
        )}
        {node.type === "condition" && (
          <div className="space-y-2">
            <input value={node.expression ?? ""} onChange={(e) => patchNode(node.id, { expression: e.target.value })} placeholder={tr(dict, "flowConditionPlaceholder", "e.g. status === 200 && vars.token")} aria-label={tr(dict, "flowNodeCondition", "IF / ELSE")} className="w-full h-7 px-2 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-amber-300 outline-none focus:border-indigo-500" />
            <div className="pl-3 border-l border-emerald-500/40 space-y-1.5"><BranchAdder dict={dict} label={tr(dict, "flowThenBranch", "Then")} onAdd={(t) => appendChild(node.id, "children", t)} />{renderNodes(node.children ?? [])}</div>
            <div className="pl-3 border-l border-rose-500/40 space-y-1.5"><BranchAdder dict={dict} label={tr(dict, "flowElseBranch", "Else")} onAdd={(t) => appendChild(node.id, "elseChildren", t)} />{renderNodes(node.elseChildren ?? [])}</div>
          </div>
        )}
        {node.type === "loop" && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap text-[11px]">
              <label className="inline-flex items-center gap-1 text-slate-400"><span>{tr(dict, "flowLoopCount", "Iterations")}</span><input type="number" min={1} max={100} value={node.loopCount ?? 1} onChange={(e) => patchNode(node.id, { loopCount: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} className="w-16 h-6 px-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" /></label>
              <label className="inline-flex items-center gap-1 text-slate-400"><span>{tr(dict, "flowLoopVar", "Index Var")}</span><input value={node.loopVar ?? "loopIndex"} onChange={(e) => patchNode(node.id, { loopVar: e.target.value })} className="w-24 h-6 px-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-sky-300" /></label>
            </div>
            <div className="pl-3 border-l border-sky-500/40 space-y-1.5"><BranchAdder dict={dict} label={tr(dict, "flowLoopBody", "Loop Steps")} onAdd={(t) => appendChild(node.id, "children", t)} />{renderNodes(node.children ?? [])}</div>
          </div>
        )}
        {node.type === "delay" && (
          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400"><span>{tr(dict, "flowDelayMs", "Delay (ms)")}</span><input type="number" min={0} max={60000} value={node.delayMs ?? 500} onChange={(e) => patchNode(node.id, { delayMs: Math.max(0, Number(e.target.value) || 0) })} className="w-24 h-7 px-2 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" /></label>
        )}
        {node.type === "db_query" && (
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 text-[11px]">
            <select value={db.engine} aria-label={tr(dict, "flowNodeDb", "DB Query")} onChange={(e) => patchNode(node.id, { dbConfig: { ...db, engine: e.target.value, port: DB_PORTS[e.target.value] ?? db.port } })} className="sm:col-span-3 h-7 px-1.5 rounded border border-slate-700 bg-slate-950 text-slate-100">
              <option value="redis">Redis</option><option value="mysql">MySQL</option><option value="postgres">PostgreSQL</option>
            </select>
            <input value={db.host} onChange={(e) => patchNode(node.id, { dbConfig: { ...db, host: e.target.value } })} placeholder="127.0.0.1" aria-label={tr(dict, "dbHostLabel", "Host")} className="sm:col-span-6 h-7 px-2 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
            <input type="number" value={db.port} onChange={(e) => patchNode(node.id, { dbConfig: { ...db, port: Number(e.target.value) || 6379 } })} aria-label={tr(dict, "dbPortLabel", "Port")} className="sm:col-span-3 h-7 px-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
            <input value={db.command} onChange={(e) => patchNode(node.id, { dbConfig: { ...db, command: e.target.value } })} placeholder={tr(dict, "flowDbCommand", "Command / SQL")} aria-label={tr(dict, "flowDbCommand", "Command / SQL")} className="sm:col-span-12 h-7 px-2 font-mono rounded border border-slate-700 bg-slate-950 text-emerald-300" />
          </div>
        )}
        {node.type === "script" && (
          <textarea rows={3} value={node.scriptCode ?? ""} onChange={(e) => patchNode(node.id, { scriptCode: e.target.value })} placeholder={tr(dict, "flowScriptPlaceholder", "// pm.environment.set('key', 'val')")} aria-label={tr(dict, "flowNodeScript", "Script")} className="w-full p-2 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-y" />
        )}
        {node.type === "parallel" && (
          <div className="pl-3 border-l border-rose-500/40 space-y-1.5"><BranchAdder dict={dict} label={tr(dict, "flowParallelBranches", "Parallel Branches")} onAdd={(t) => appendChild(node.id, "children", t)} />{renderNodes(node.children ?? [])}</div>
        )}
      </div>
    );
  });

  const displaySteps = running ? liveSteps : (report?.steps ?? liveSteps);
  const isSaved = savedFlows.some((f) => f.id === flow.id);

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 text-xs">
      <div className="p-2.5 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <Workflow className="w-4 h-4 text-indigo-400" />
          <span className="font-semibold text-slate-100">{tr(dict, "flowTitle", "Visual Test Flow")}</span>
          <select value={isSaved ? flow.id : ""} aria-label={tr(dict, "flowSelectSaved", "Select saved flow")} onChange={(e) => { const found = savedFlows.find((f) => f.id === e.target.value); if (found) { setFlow(found); setReport(null); setLiveSteps([]); } }} className="h-7 px-2 rounded border border-slate-700 bg-slate-950 text-slate-100">
            <option value="">{tr(dict, "flowSelectSaved", "Select saved flow")}</option>
            {savedFlows.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <button type="button" onClick={() => { setFlow(makeFlow(collection?.id ?? "", savedFlows.length)); setReport(null); setLiveSteps([]); }} className="h-7 px-2 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
            <Plus className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "flowNew", "New Flow")}</span>
          </button>
          <input value={flow.name} onChange={(e) => setFlow((f) => ({ ...f, name: e.target.value }))} placeholder={tr(dict, "flowNamePlaceholder", "Flow name...")} aria-label={tr(dict, "flowNamePlaceholder", "Flow name")} className="w-40 h-7 px-2 rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
        </div>
        <div className="flex items-center gap-1.5 flex-wrap">
          <button type="button" onClick={() => void handleSave()} className="h-7 px-2.5 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
            <Save className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "flowSave", "Save Flow")}</span>
          </button>
          {isSaved && (
            <button type="button" aria-label={tr(dict, "flowDelete", "Delete flow")} onClick={() => void handleDelete()} className="h-7 px-2 rounded border border-slate-700 bg-slate-950 text-slate-400 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
          )}
          {running ? (
            <button type="button" onClick={() => { cancelRef.current = true; }} className="h-7 px-3 rounded bg-rose-500 hover:bg-rose-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              <Square className="w-3.5 h-3.5" /><span>{tr(dict, "flowStop", "Stop")}</span>
            </button>
          ) : (
            <button type="button" disabled={!collection || flow.nodes.length === 0} onClick={() => void handleRun()} className="h-7 px-3 rounded bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              <Play className="w-3.5 h-3.5" /><span>{tr(dict, "flowRun", "Run Flow")}</span>
            </button>
          )}
        </div>
      </div>

      <div className="px-2.5 py-1.5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {NODE_META.map((m) => {
            const Icon = m.icon;
            return (
              <button key={m.type} type="button" onClick={() => setFlow((f) => ({ ...f, nodes: [...f.nodes, makeNode(m.type, collection)] }))} className="h-7 px-2 rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
                <Plus className="w-3 h-3 text-indigo-400" /><Icon className="w-3 h-3 opacity-80" /><span>{tr(dict, m.key, m.fb)}</span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-1 bg-slate-900 p-0.5 rounded-md border border-slate-800 text-[11px]">
          <button type="button" onClick={() => setViewMode("tree")} className={`px-2 py-0.5 rounded cursor-pointer ${viewMode === "tree" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>{tr(dict, "flowViewTree", "Tree")}</button>
          <button type="button" onClick={() => setViewMode("canvas")} className={`px-2 py-0.5 rounded cursor-pointer ${viewMode === "canvas" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>{tr(dict, "flowViewCanvas", "Canvas")}</button>
          <button type="button" onClick={() => setViewMode("free")} className={`px-2 py-0.5 rounded cursor-pointer ${viewMode === "free" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>{tr(dict, "flowViewFree", "Free DAG")}</button>
        </div>
      </div>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="lg:col-span-7 overflow-y-auto p-3 space-y-2 bg-slate-950/30 flex flex-col min-h-0">
          {viewMode === "free" ? (
            <FreeDagCanvasView
              dict={dict}
              nodes={flow.nodes}
              selectedNodeId={selectedNodeId}
              stepOutcomes={displaySteps}
              onSelectNode={(id) => setSelectedNodeId(id)}
              onNodesChange={(next) => setFlow((f) => ({ ...f, nodes: next }))}
            />
          ) : viewMode === "canvas" ? (
            <FlowCanvasView
              dict={dict}
              nodes={flow.nodes}
              selectedNodeId={selectedNodeId}
              stepOutcomes={displaySteps}
              onSelectNode={(id) => setSelectedNodeId(id)}
              onNodesChange={(next) => setFlow((f) => ({ ...f, nodes: next }))}
            />
          ) : flow.nodes.length === 0 ? (
            <div className="p-8 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
              {tr(dict, "flowEmptyHint", "Add nodes from the palette above to orchestrate requests, branches, loops, scripts, and database checks.")}
            </div>
          ) : renderNodes(flow.nodes)}
        </div>

        <div className="lg:col-span-5 flex flex-col min-h-0 bg-slate-950/50">
          <div className="p-2.5 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap font-mono text-[11px]">
              <span className="font-sans font-semibold text-slate-200">{tr(dict, "flowResultsTitle", "Execution Results")}</span>
              {report && (
                <>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-500/30">{dict.runnerPassed}: {report.passedSteps}</span>
                  <span className="px-1.5 py-0.5 rounded bg-rose-950 text-rose-400 border border-rose-500/30">{dict.runnerFailed}: {report.failedSteps}</span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">{formatMs(report.totalDurationMs, locale)}</span>
                </>
              )}
            </div>
            {report && (
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => void handleCopy("md")} className="h-6 px-2 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"><Copy className="w-3 h-3" /><span>{tr(dict, "flowCopyMd", "Copy Markdown")}</span></button>
                <button type="button" onClick={() => void handleCopy("junit")} className="h-6 px-2 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"><Copy className="w-3 h-3" /><span>{tr(dict, "flowCopyJunit", "Copy JUnit XML")}</span></button>
              </div>
            )}
          </div>
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {displaySteps.length === 0 ? (
              <div className="p-6 text-center text-slate-500">{tr(dict, "flowNoResults", "Click Run Flow to execute steps and inspect live results.")}</div>
            ) : displaySteps.map((s, i) => (
              <div key={`${s.nodeId}-${i}`} style={{ marginLeft: `${Math.min(s.depth, 4) * 14}px` }} className={`p-2 rounded-lg border space-y-1 ${s.skipped ? "border-slate-800 bg-slate-900/40 opacity-70" : s.passed ? "border-emerald-500/30 bg-emerald-950/20" : "border-rose-500/30 bg-rose-950/20"}`}>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {s.skipped ? <MinusCircle className="w-3.5 h-3.5 text-slate-400 shrink-0" /> : s.passed ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> : <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />}
                    <span className="px-1 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px] uppercase shrink-0">{s.nodeType}</span>
                    <span className="font-semibold text-slate-100 truncate">{s.nodeName}</span>
                  </div>
                  <div className="flex items-center gap-1 font-mono text-[10px] shrink-0">
                    {s.status !== undefined && <span className={`px-1 py-0.5 rounded border ${statusBadgeClass(s.status)}`}>{s.status}</span>}
                    <span className="text-slate-400">{formatMs(s.durationMs, locale)}</span>
                  </div>
                </div>
                <div className="text-[10px] font-mono text-slate-400 break-words">{s.detail}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
