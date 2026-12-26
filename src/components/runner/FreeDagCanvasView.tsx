import { Copy, LayoutGrid, Minus, Plus, Redo2, RotateCcw, Trash2, Undo2, Workflow } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { I18nDict } from "../../i18n";
import type { FlowNode, FlowNodeType, FlowStepOutcome } from "../../types/v028";
import type { DagBranchKind } from "../../types/v050";
import { duplicateFlowNode, removeFlowNode } from "../../utils/flowDragOps";
import {
  autoArrangeFreePositions, connectDagBranchEdge, disconnectDagBranchEdge, updateNodeCanvasPos,
  type FreeFlowNode,
} from "../../utils/freeDagEngine";
import { DagEdgeEditPopover } from "./DagEdgeEditPopover";

export interface FreeDagCanvasViewProps {
  dict: I18nDict;
  nodes: FlowNode[];
  selectedNodeId: string | null;
  stepOutcomes: FlowStepOutcome[];
  onSelectNode: (id: string) => void;
  onNodesChange: (next: FlowNode[]) => void;
}

interface EditingEdgeState { fromId: string; toId: string; branch: DagBranchKind; varMapping: Record<string, string>; }

const NODE_W = 196, NODE_H = 68, MAX_HIST = 40, MINI_W = 176, MINI_H = 104;
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const TYPE_COLOR: Record<FlowNodeType, string> = {
  request: "var(--color-indigo-500)", condition: "var(--color-amber-500)", loop: "var(--color-sky-500)",
  delay: "var(--color-slate-500)", db_query: "var(--color-emerald-500)", script: "var(--color-violet-400)", parallel: "var(--color-rose-500)",
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const portOutY = (t: FlowNodeType, b: DagBranchKind) => (t === "condition" && b === "true" ? NODE_H * 0.3 : t === "condition" && b === "false" ? NODE_H * 0.72 : NODE_H / 2);
const edgeColor = (b: DagBranchKind, custom: boolean) => (b === "true" ? "var(--color-emerald-400)" : b === "false" ? "var(--color-amber-400)" : custom ? "var(--color-indigo-400)" : "var(--color-slate-500)");
const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
};

export function FreeDagCanvasView({ dict, nodes, selectedNodeId, stepOutcomes, onSelectNode, onNodesChange }: FreeDagCanvasViewProps) {
  const uid = useId().replace(/:/g, "");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [viewSize, setViewSize] = useState({ w: 720, h: 420 });
  const [multiIds, setMultiIds] = useState<string[]>(() => (selectedNodeId ? [selectedNodeId] : []));
  const [history, setHistory] = useState<{ past: FlowNode[][]; future: FlowNode[][] }>({ past: [], future: [] });
  const [wireLine, setWireLine] = useState<{ fromId: string; branch: DagBranchKind; x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [editingEdge, setEditingEdge] = useState<EditingEdgeState | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef({ active: false, sx: 0, sy: 0, bx: 0, by: 0 });
  const moveRef = useRef<{ sx: number; sy: number; origins: Map<string, { x: number; y: number }>; snap: FlowNode[]; moved: boolean } | null>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r && r.width > 0 && r.height > 0) setViewSize({ w: r.width, h: r.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const positioned = useMemo<FreeFlowNode[]>(() => (nodes.some((n) => !(n as FreeFlowNode).canvasPos) ? autoArrangeFreePositions(nodes as FreeFlowNode[]) : (nodes as FreeFlowNode[])), [nodes]);
  const activeSet = useMemo(() => {
    const valid = new Set(positioned.map((n) => n.id));
    const s = new Set<string>(multiIds.filter((id) => valid.has(id)));
    if (s.size === 0 && selectedNodeId && valid.has(selectedNodeId)) s.add(selectedNodeId);
    return s;
  }, [multiIds, selectedNodeId, positioned]);
  const nodeMap = useMemo(() => new Map(positioned.map((n) => [n.id, n])), [positioned]);
  const posById = useMemo(() => {
    const m = new Map<string, { x: number; y: number }>();
    positioned.forEach((n, idx) => m.set(n.id, n.canvasPos ?? { x: 40 + (idx % 3) * 240, y: 40 + Math.floor(idx / 3) * 120 }));
    return m;
  }, [positioned]);
  const statusById = useMemo(() => {
    const m = new Map<string, "passed" | "failed">();
    for (const s of stepOutcomes) {
      if (!s.passed) m.set(s.nodeId, "failed");
      else if (m.get(s.nodeId) !== "failed") m.set(s.nodeId, "passed");
    }
    return m;
  }, [stepOutcomes]);

  const edges = useMemo(() => {
    const list: { fromId: string; toId: string; branch: DagBranchKind; custom: boolean; varMapping: Record<string, string> }[] = [];
    const hasCustom = positioned.some((n) => (n.branchEdges?.length ?? 0) > 0 || (n.nextNodeIds?.length ?? 0) > 0);
    if (!hasCustom) {
      for (let i = 0; i + 1 < positioned.length; i += 1) list.push({ fromId: positioned[i]!.id, toId: positioned[i + 1]!.id, branch: "next", custom: false, varMapping: {} });
      return list;
    }
    for (const n of positioned) {
      const seen = new Set<string>();
      for (const e of n.branchEdges ?? []) {
        if (!posById.has(e.toId) || seen.has(`${e.toId}:${e.branch}`)) continue;
        seen.add(`${e.toId}:${e.branch}`);
        list.push({ fromId: n.id, toId: e.toId, branch: e.branch, custom: true, varMapping: e.varMapping ?? {} });
      }
      for (const toId of n.nextNodeIds ?? []) {
        if (posById.has(toId) && !(n.branchEdges ?? []).some((e) => e.toId === toId)) list.push({ fromId: n.id, toId, branch: "next", custom: true, varMapping: {} });
      }
    }
    return list;
  }, [positioned, posById]);

  const commitNodes = (next: FlowNode[]) => {
    setHistory((h) => ({ past: [...h.past.slice(-(MAX_HIST - 1)), structuredClone(positioned)], future: [] }));
    onNodesChange(next);
  };
  const handleUndo = () => {
    if (history.past.length === 0) return;
    const prev = history.past[history.past.length - 1]!;
    setHistory((h) => ({ past: h.past.slice(0, -1), future: [structuredClone(positioned), ...h.future.slice(0, MAX_HIST - 1)] }));
    onNodesChange(prev);
  };
  const handleRedo = () => {
    if (history.future.length === 0) return;
    const next = history.future[0]!;
    setHistory((h) => ({ past: [...h.past.slice(-(MAX_HIST - 1)), structuredClone(positioned)], future: h.future.slice(1) }));
    onNodesChange(next);
  };
  const handleDeleteSelected = () => {
    if (activeSet.size === 0) return;
    let next: FlowNode[] = positioned;
    for (const id of activeSet) next = removeFlowNode(next, id).next;
    setMultiIds([]);
    commitNodes(next);
  };

  const toSvg = (cx: number, cy: number) => {
    const r = canvasRef.current?.getBoundingClientRect();
    return r ? { x: (cx - r.left - pan.x) / zoom, y: (cy - r.top - pan.y) / zoom } : { x: 0, y: 0 };
  };

  const onCanvasDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("[data-free-node],[data-minimap],[data-edge-popover],[data-dag-edge]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setEditingEdge(null);
    if (e.shiftKey) {
      const pt = toSvg(e.clientX, e.clientY);
      setMarquee({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
      return;
    }
    setMultiIds([]);
    panRef.current = { active: true, sx: e.clientX, sy: e.clientY, bx: pan.x, by: pan.y };
  };

  const onCanvasMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (wireLine) { const pt = toSvg(e.clientX, e.clientY); setWireLine({ ...wireLine, x2: pt.x, y2: pt.y }); return; }
    if (marquee) { const pt = toSvg(e.clientX, e.clientY); setMarquee((m) => (m ? { ...m, x2: pt.x, y2: pt.y } : null)); return; }
    if (moveRef.current) {
      const mv = moveRef.current;
      const dx = (e.clientX - mv.sx) / zoom, dy = (e.clientY - mv.sy) / zoom;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) mv.moved = true;
      let next = positioned;
      for (const [id, o] of mv.origins.entries()) next = updateNodeCanvasPos(next, id, { x: o.x + dx, y: o.y + dy });
      onNodesChange(next);
      return;
    }
    if (panRef.current.active) setPan({ x: panRef.current.bx + (e.clientX - panRef.current.sx), y: panRef.current.by + (e.clientY - panRef.current.sy) });
  };

  const onCanvasUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (marquee) {
      const minX = Math.min(marquee.x1, marquee.x2), maxX = Math.max(marquee.x1, marquee.x2);
      const minY = Math.min(marquee.y1, marquee.y2), maxY = Math.max(marquee.y1, marquee.y2);
      const hits = positioned.filter((n) => {
        const p = posById.get(n.id);
        return Boolean(p && p.x <= maxX && p.x + NODE_W >= minX && p.y <= maxY && p.y + NODE_H >= minY);
      }).map((n) => n.id);
      if (hits.length > 0) { setMultiIds(hits); onSelectNode(hits[0]!); }
      setMarquee(null);
    }
    if (wireLine) {
      const pt = toSvg(e.clientX, e.clientY);
      const target = positioned.find((n) => {
        if (n.id === wireLine.fromId) return false;
        const p = posById.get(n.id);
        return Boolean(p && pt.x >= p.x - 16 && pt.x <= p.x + NODE_W + 16 && pt.y >= p.y - 12 && pt.y <= p.y + NODE_H + 12);
      });
      if (target) commitNodes(connectDagBranchEdge(positioned, wireLine.fromId, target.id, wireLine.branch));
      setWireLine(null);
    }
    if (moveRef.current?.moved) {
      const snap = moveRef.current.snap;
      setHistory((h) => ({ past: [...h.past.slice(-(MAX_HIST - 1)), snap], future: [] }));
    }
    moveRef.current = null;
    panRef.current.active = false;
  };

  const mini = useMemo(() => {
    let minX = -pan.x / zoom, minY = -pan.y / zoom, maxX = minX + viewSize.w / zoom, maxY = minY + viewSize.h / zoom;
    for (const p of posById.values()) {
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + NODE_W); maxY = Math.max(maxY, p.y + NODE_H);
    }
    const pad = 40;
    return { ox: minX - pad, oy: minY - pad, scale: Math.min(MINI_W / Math.max(240, maxX - minX + pad * 2), MINI_H / Math.max(160, maxY - minY + pad * 2)) };
  }, [posById, pan, zoom, viewSize]);

  if (nodes.length === 0) {
    return (
      <div className="h-full min-h-64 flex flex-col items-center justify-center gap-2 p-8 text-center rounded-xl border border-dashed border-slate-800 bg-slate-950/40 text-slate-500 text-xs">
        <Workflow className="w-6 h-6 text-indigo-400/70" /><span>{tr(dict, "flowCanvasEmpty", "Add steps to visualize the execution flow graph.")}</span>
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-72 h-full flex flex-col rounded-xl border border-slate-800 bg-slate-950 overflow-hidden select-none">
      <div className="px-2.5 py-1.5 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap text-[11px]">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5"><Workflow className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "flowFreeCanvasTitle", "Branching DAG Canvas")}</span></span>
          {activeSet.size > 1 && <span className="px-1.5 py-0.5 rounded bg-indigo-950 border border-indigo-500/40 text-indigo-300 font-mono text-[10px]">{activeSet.size} {tr(dict, "flowSelectedCount", "selected")}</span>}
        </div>
        <div className="flex items-center gap-1 flex-wrap">
          <button type="button" disabled={history.past.length === 0} onClick={handleUndo} title={tr(dict, "undo", "Undo")} aria-label={tr(dict, "undo", "Undo")} className="h-6 w-6 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 disabled:opacity-35 inline-flex items-center justify-center cursor-pointer"><Undo2 className="w-3 h-3" /></button>
          <button type="button" disabled={history.future.length === 0} onClick={handleRedo} title={tr(dict, "redo", "Redo")} aria-label={tr(dict, "redo", "Redo")} className="h-6 w-6 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 disabled:opacity-35 inline-flex items-center justify-center cursor-pointer"><Redo2 className="w-3 h-3" /></button>
          <button type="button" onClick={() => commitNodes(autoArrangeFreePositions(positioned))} className="h-6 px-2 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer"><LayoutGrid className="w-3 h-3 text-indigo-400" /><span>{tr(dict, "flowAutoArrange", "Auto Arrange")}</span></button>
          {activeSet.size > 0 && (
            <>
              {selectedNodeId && <button type="button" onClick={() => commitNodes(duplicateFlowNode(positioned, selectedNodeId))} title={tr(dict, "duplicate", "Duplicate")} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500 cursor-pointer"><Copy className="w-3 h-3" /></button>}
              <button type="button" onClick={handleDeleteSelected} title={tr(dict, "delete", "Delete")} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3 h-3" /></button>
            </>
          )}
          <button type="button" onClick={() => setZoom((z) => Math.max(0.45, Math.round((z - 0.15) * 100) / 100))} className="h-6 w-6 rounded border border-slate-700 bg-slate-950 text-slate-200 inline-flex items-center justify-center cursor-pointer"><Minus className="w-3 h-3" /></button>
          <button type="button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} className="h-6 px-2 rounded border border-slate-700 bg-slate-950 text-slate-200 font-mono inline-flex items-center gap-1 cursor-pointer"><RotateCcw className="w-3 h-3 text-slate-400" />{Math.round(zoom * 100)}%</button>
          <button type="button" onClick={() => setZoom((z) => Math.min(1.8, Math.round((z + 0.15) * 100) / 100))} className="h-6 w-6 rounded border border-slate-700 bg-slate-950 text-slate-200 inline-flex items-center justify-center cursor-pointer"><Plus className="w-3 h-3" /></button>
        </div>
      </div>

      <div ref={canvasRef} onPointerDown={onCanvasDown} onPointerMove={onCanvasMove} onPointerUp={onCanvasUp} onPointerCancel={onCanvasUp} className="flex-1 relative overflow-hidden cursor-grab" style={{ backgroundImage: "radial-gradient(var(--color-slate-800) 1px, transparent 1px)", backgroundSize: "20px 20px" }}>
        <svg width="100%" height="100%" className="block w-full h-full">
          <defs>
            {(["next", "true", "false"] as const).map((b) => (
              <marker key={b} id={`${uid}-${b}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={edgeColor(b, true)} />
              </marker>
            ))}
          </defs>
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {edges.map((ed) => {
              const p1 = posById.get(ed.fromId), p2 = posById.get(ed.toId), src = nodeMap.get(ed.fromId);
              if (!p1 || !p2 || !src) return null;
              const x1 = p1.x + NODE_W, y1 = p1.y + portOutY(src.type, ed.branch), x2 = p2.x, y2 = p2.y + NODE_H / 2;
              const col = edgeColor(ed.branch, ed.custom), mapCount = Object.keys(ed.varMapping).length, pathD = curve(x1, y1, x2, y2);
              return (
                <g key={`${ed.fromId}->${ed.toId}:${ed.branch}`} data-dag-edge={ed.custom ? "true" : undefined} className={ed.custom ? "cursor-pointer" : ""} onClick={(e) => { if (!ed.custom) return; e.stopPropagation(); setEditingEdge({ fromId: ed.fromId, toId: ed.toId, branch: ed.branch, varMapping: ed.varMapping }); }}>
                  {ed.custom && <path d={pathD} fill="none" stroke="transparent" strokeWidth={12} />}
                  <path d={pathD} fill="none" stroke={col} strokeWidth={ed.custom ? 2.2 : 1.5} strokeDasharray={ed.custom ? undefined : "5 3"} markerEnd={`url(#${uid}-${ed.branch})`}>
                    {ed.custom && <title>{tr(dict, "flowClickEdgeEdit", "Click edge to edit branch & variable mapping")}</title>}
                  </path>
                  {(ed.branch === "true" || ed.branch === "false" || mapCount > 0) && (
                    <g transform={`translate(${(x1 + x2) / 2}, ${(y1 + y2) / 2})`}>
                      <rect x={mapCount > 0 ? -24 : -10} y={-9} width={mapCount > 0 ? 48 : 20} height={18} rx={9} fill="var(--color-slate-950)" stroke={col} strokeWidth={1.4} />
                      <text textAnchor="middle" dy={3.5} fontSize={9} fontWeight={800} fill={col}>{ed.branch === "true" ? (mapCount > 0 ? `T·${mapCount}` : "T") : ed.branch === "false" ? (mapCount > 0 ? `F·${mapCount}` : "F") : `${mapCount}v`}</text>
                    </g>
                  )}
                </g>
              );
            })}
            {wireLine && <path d={curve(wireLine.x1, wireLine.y1, wireLine.x2, wireLine.y2)} fill="none" stroke={edgeColor(wireLine.branch, true)} strokeWidth={2} strokeDasharray="6 3" />}
            {marquee && <rect x={Math.min(marquee.x1, marquee.x2)} y={Math.min(marquee.y1, marquee.y2)} width={Math.abs(marquee.x2 - marquee.x1)} height={Math.abs(marquee.y2 - marquee.y1)} fill="var(--color-indigo-500)" fillOpacity={0.14} stroke="var(--color-indigo-400)" strokeWidth={1.5} strokeDasharray="5 3" />}
            {positioned.map((node) => {
              const p = posById.get(node.id) ?? { x: 40, y: 40 }, sel = activeSet.has(node.id), st = statusById.get(node.id);
              const stroke = st === "failed" ? "var(--color-rose-400)" : st === "passed" ? "var(--color-emerald-400)" : sel ? "var(--color-indigo-500)" : "var(--color-slate-700)";
              const wire = (branch: DagBranchKind) => (e: ReactPointerEvent<SVGCircleElement>) => {
                e.stopPropagation();
                const py = p.y + portOutY(node.type, branch);
                setWireLine({ fromId: node.id, branch, x1: p.x + NODE_W, y1: py, x2: p.x + NODE_W, y2: py });
              };
              return (
                <g key={node.id} data-free-node="true" transform={`translate(${p.x}, ${p.y})`} className="cursor-move" onPointerDown={(e) => {
                  if (e.button !== 0 || (e.target as Element).closest("[data-out-port]")) return;
                  e.stopPropagation();
                  const nextSel = e.shiftKey ? new Set(activeSet) : activeSet.has(node.id) && activeSet.size > 1 ? new Set(activeSet) : new Set([node.id]);
                  if (e.shiftKey) { if (nextSel.has(node.id) && nextSel.size > 1) nextSel.delete(node.id); else nextSel.add(node.id); }
                  setMultiIds(Array.from(nextSel));
                  onSelectNode(node.id);
                  const origins = new Map<string, { x: number; y: number }>();
                  for (const id of nextSel) { const op = posById.get(id); if (op) origins.set(id, { ...op }); }
                  moveRef.current = { sx: e.clientX, sy: e.clientY, origins, snap: structuredClone(positioned), moved: false };
                }}>
                  <rect x={0} y={0} width={NODE_W} height={NODE_H} rx={9} fill="var(--color-slate-900)" stroke={stroke} strokeWidth={sel || st ? 2.2 : 1.25} />
                  <rect x={0} y={0} width={5} height={NODE_H} rx={2.5} fill={TYPE_COLOR[node.type]} />
                  <circle cx={0} cy={NODE_H / 2} r={5} fill="var(--color-slate-700)" stroke="var(--color-slate-400)" strokeWidth={1.5} />
                  {node.type === "condition" ? (
                    <>
                      <text x={NODE_W - 15} y={NODE_H * 0.3 + 3} fontSize={9} fontWeight={800} fill="var(--color-emerald-400)">T</text>
                      <circle data-out-port="true" cx={NODE_W} cy={NODE_H * 0.3} r={6} fill="var(--color-emerald-500)" stroke="var(--color-slate-950)" strokeWidth={1.5} className="cursor-crosshair" onPointerDown={wire("true")} />
                      <text x={NODE_W - 15} y={NODE_H * 0.72 + 3} fontSize={9} fontWeight={800} fill="var(--color-amber-400)">F</text>
                      <circle data-out-port="true" cx={NODE_W} cy={NODE_H * 0.72} r={6} fill="var(--color-amber-500)" stroke="var(--color-slate-950)" strokeWidth={1.5} className="cursor-crosshair" onPointerDown={wire("false")} />
                    </>
                  ) : (
                    <circle data-out-port="true" cx={NODE_W} cy={NODE_H / 2} r={6} fill="var(--color-indigo-500)" stroke="var(--color-slate-950)" strokeWidth={1.5} className="cursor-crosshair" onPointerDown={wire("next")} />
                  )}
                  <text x={14} y={22} fontSize={10} fontWeight={700} fill={TYPE_COLOR[node.type]}>{node.type.toUpperCase()}</text>
                  <text x={14} y={42} fontSize={12} fontWeight={600} fill="var(--color-slate-100)">{clip(node.name || node.type, 20)}</text>
                  <text x={14} y={58} fontSize={9} fontFamily="monospace" fill="var(--color-slate-500)">({Math.round(p.x)}, {Math.round(p.y)})</text>
                </g>
              );
            })}
          </g>
        </svg>

        {editingEdge && (
          <DagEdgeEditPopover
            key={`${editingEdge.fromId}->${editingEdge.toId}:${editingEdge.branch}`}
            dict={dict}
            fromLabel={nodeMap.get(editingEdge.fromId)?.name || editingEdge.fromId}
            toLabel={nodeMap.get(editingEdge.toId)?.name || editingEdge.toId}
            branch={editingEdge.branch}
            varMapping={editingEdge.varMapping}
            onSave={(nextBranch, nextVarMapping) => { commitNodes(connectDagBranchEdge(positioned, editingEdge.fromId, editingEdge.toId, nextBranch, nextVarMapping)); setEditingEdge(null); }}
            onDelete={() => { commitNodes(disconnectDagBranchEdge(positioned, editingEdge.fromId, editingEdge.toId, editingEdge.branch)); setEditingEdge(null); }}
            onClose={() => setEditingEdge(null)}
          />
        )}

        <div data-minimap="true" className="absolute bottom-2.5 left-2.5 rounded-lg border border-slate-700/80 bg-slate-900/90 shadow-lg overflow-hidden">
          <svg width={MINI_W} height={MINI_H} className="block cursor-pointer" onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setPan({ x: viewSize.w / 2 - ((e.clientX - r.left) / mini.scale + mini.ox) * zoom, y: viewSize.h / 2 - ((e.clientY - r.top) / mini.scale + mini.oy) * zoom });
          }}>
            {positioned.map((n) => {
              const p = posById.get(n.id);
              return p ? <rect key={n.id} x={(p.x - mini.ox) * mini.scale} y={(p.y - mini.oy) * mini.scale} width={Math.max(5, NODE_W * mini.scale)} height={Math.max(3, NODE_H * mini.scale)} rx={1.5} fill={TYPE_COLOR[n.type]} stroke={activeSet.has(n.id) ? "var(--color-slate-100)" : "none"} strokeWidth={1} opacity={0.85} /> : null;
            })}
            <rect x={(-pan.x / zoom - mini.ox) * mini.scale} y={(-pan.y / zoom - mini.oy) * mini.scale} width={Math.max(8, (viewSize.w / zoom) * mini.scale)} height={Math.max(6, (viewSize.h / zoom) * mini.scale)} fill="var(--color-indigo-500)" fillOpacity={0.14} stroke="var(--color-indigo-400)" strokeWidth={1.2} />
          </svg>
        </div>

        <div className="pointer-events-none absolute bottom-2 right-2.5 text-[10px] font-mono text-slate-500">{tr(dict, "flowFreeDragHint", "Shift+Drag box select · Wire T/F ports · Click edge to edit")}</div>
      </div>
    </div>
  );
}
