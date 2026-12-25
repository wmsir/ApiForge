import { Copy, Minus, Plus, RotateCcw, Trash2, Workflow } from "lucide-react";
import { useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { I18nDict } from "../../i18n";
import type { FlowNode, FlowNodeType, FlowStepOutcome } from "../../types/v028";
import {
  duplicateFlowNode,
  moveFlowNode,
  removeFlowNode,
  type FlowDropPlacement,
} from "../../utils/flowDragOps";

export interface FlowCanvasViewProps {
  dict: I18nDict;
  nodes: FlowNode[];
  selectedNodeId: string | null;
  stepOutcomes: FlowStepOutcome[];
  onSelectNode: (id: string) => void;
  onNodesChange?: (next: FlowNode[]) => void;
}

type EdgeTone = "slate" | "emerald" | "rose" | "sky";
interface Anchor { x: number; y: number }
interface PlacedNode { node: FlowNode; x: number; y: number }
interface CanvasEdge { id: string; d: string; tone: EdgeTone; dashed?: boolean; label?: string; lx?: number; ly?: number }
interface NodeStatusAgg { state: "passed" | "failed" | "skipped"; runs: number; durationMs: number; status?: number }
interface BranchCol { width: number; tone: EdgeTone; label?: string; render: (bCx: number) => { bottomY: number; exits: Anchor[] } }

const NODE_W = 196, NODE_H = 66, H_GAP = 32, V_GAP = 48, PAD = 40;
const tr = (dict: I18nDict, key: string, fallback: string): string => (dict as Record<string, string>)[key] || fallback;
const TYPE_STYLE: Record<FlowNodeType, { key: string; fb: string; color: string }> = {
  request: { key: "flowNodeRequest", fb: "Request", color: "var(--color-indigo-500)" },
  condition: { key: "flowNodeCondition", fb: "IF / ELSE", color: "var(--color-amber-500)" },
  loop: { key: "flowNodeLoop", fb: "Loop", color: "var(--color-sky-500)" },
  delay: { key: "flowNodeDelay", fb: "Delay", color: "var(--color-slate-500)" },
  db_query: { key: "flowNodeDb", fb: "DB Query", color: "var(--color-emerald-500)" },
  script: { key: "flowNodeScript", fb: "Script", color: "var(--color-violet-400)" },
  parallel: { key: "flowNodeParallel", fb: "Parallel", color: "var(--color-rose-500)" },
};
const EDGE_COLOR: Record<EdgeTone, string> = {
  slate: "var(--color-slate-500)", emerald: "var(--color-emerald-400)", rose: "var(--color-rose-400)", sky: "var(--color-sky-400)",
};

function measureColumns(boxes: { w: number; h: number }[]): { w: number; h: number } {
  const totalW = boxes.reduce((s, b) => s + b.w, 0) + H_GAP * (boxes.length - 1);
  return { w: Math.max(NODE_W, totalW), h: NODE_H + V_GAP + Math.max(...boxes.map((b) => b.h)) };
}

function measureNode(node: FlowNode): { w: number; h: number } {
  if (node.type === "condition") {
    const branches = [node.children ?? [], node.elseChildren ?? []].filter((b) => b.length > 0);
    return branches.length > 0 ? measureColumns(branches.map(measureSeq)) : { w: NODE_W, h: NODE_H };
  }
  if (node.type === "parallel") {
    const kids = node.children ?? [];
    return kids.length > 0 ? measureColumns(kids.map(measureNode)) : { w: NODE_W, h: NODE_H };
  }
  if (node.type === "loop") {
    const kids = node.children ?? [];
    if (kids.length === 0) return { w: NODE_W, h: NODE_H };
    const box = measureSeq(kids);
    return { w: Math.max(NODE_W, box.w + 34), h: NODE_H + V_GAP + box.h };
  }
  return { w: NODE_W, h: NODE_H };
}

function measureSeq(list: FlowNode[]): { w: number; h: number } {
  if (list.length === 0) return { w: 0, h: 0 };
  let maxW = NODE_W;
  let totalH = 0;
  list.forEach((item, i) => {
    const box = measureNode(item);
    maxW = Math.max(maxW, box.w);
    totalH += box.h + (i > 0 ? V_GAP : 0);
  });
  return { w: maxW, h: totalH };
}

const bezierPath = (x1: number, y1: number, x2: number, y2: number): string => {
  const dy = Math.max(24, (y2 - y1) * 0.52);
  return `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
};

function buildDagLayout(roots: FlowNode[], thenLabel: string, elseLabel: string) {
  const placed: PlacedNode[] = [];
  const edges: CanvasEdge[] = [];
  let seqEdge = 0;

  const addCurve = (from: Anchor, to: Anchor, tone: EdgeTone, label?: string) => {
    seqEdge += 1;
    edges.push({ id: `e-${seqEdge}`, d: bezierPath(from.x, from.y, to.x, to.y), tone, label, lx: (from.x + to.x) / 2, ly: from.y + (to.y - from.y) * 0.42 });
  };

  const placeBranches = (src: Anchor, cx: number, childTop: number, cols: BranchCol[]) => {
    const totalW = cols.reduce((acc, c) => acc + c.width, 0) + H_GAP * (cols.length - 1);
    let cursorX = cx - totalW / 2;
    let maxBottom = src.y;
    const exits: Anchor[] = [];
    for (const col of cols) {
      const bCx = cursorX + col.width / 2;
      addCurve(src, { x: bCx, y: childTop }, col.tone, col.label);
      const res = col.render(bCx);
      maxBottom = Math.max(maxBottom, res.bottomY);
      exits.push(...res.exits);
      cursorX += col.width + H_GAP;
    }
    return { bottomY: maxBottom, exits };
  };

  const placeNode = (node: FlowNode, cx: number, topY: number): { bottomY: number; exits: Anchor[] } => {
    const x = cx - NODE_W / 2;
    placed.push({ node, x, y: topY });
    const src: Anchor = { x: cx, y: topY + NODE_H };
    const childTop = topY + NODE_H + V_GAP;

    if (node.type === "condition") {
      const cols: BranchCol[] = [];
      if (node.children && node.children.length > 0) {
        const list = node.children;
        cols.push({ width: measureSeq(list).w, tone: "emerald", label: thenLabel, render: (bCx) => placeSeq(list, bCx, childTop) });
      }
      if (node.elseChildren && node.elseChildren.length > 0) {
        const list = node.elseChildren;
        cols.push({ width: measureSeq(list).w, tone: "rose", label: elseLabel, render: (bCx) => placeSeq(list, bCx, childTop) });
      }
      return cols.length > 0 ? placeBranches(src, cx, childTop, cols) : { bottomY: src.y, exits: [src] };
    }

    if (node.type === "parallel") {
      const kids = node.children ?? [];
      if (kids.length === 0) return { bottomY: src.y, exits: [src] };
      return placeBranches(src, cx, childTop, kids.map((kid) => ({ width: measureNode(kid).w, tone: "rose", render: (kCx) => placeNode(kid, kCx, childTop) })));
    }

    if (node.type === "loop") {
      const kids = node.children ?? [];
      if (kids.length === 0) return { bottomY: src.y, exits: [src] };
      const box = measureSeq(kids);
      addCurve(src, { x: cx, y: childTop }, "sky", `×${node.loopCount ?? 1}`);
      const res = placeSeq(kids, cx, childTop);
      const loopX = cx + Math.max(NODE_W, box.w) / 2 + 22;
      const lastExit = res.exits[res.exits.length - 1] ?? { x: cx, y: res.bottomY };
      seqEdge += 1;
      edges.push({ id: `e-${seqEdge}`, d: `M ${lastExit.x} ${lastExit.y} C ${loopX} ${lastExit.y}, ${loopX} ${topY + NODE_H / 2}, ${x + NODE_W + 2} ${topY + NODE_H / 2}`, tone: "sky", dashed: true });
      return res;
    }

    return { bottomY: src.y, exits: [src] };
  };

  const placeSeq = (list: FlowNode[], cx: number, startY: number): { bottomY: number; exits: Anchor[] } => {
    let cursorY = startY;
    let prevExits: Anchor[] = [];
    for (const node of list) {
      for (const anchor of prevExits) addCurve(anchor, { x: cx, y: cursorY }, "slate");
      const res = placeNode(node, cx, cursorY);
      prevExits = res.exits;
      cursorY = res.bottomY + V_GAP;
    }
    return { bottomY: Math.max(startY, cursorY - V_GAP), exits: prevExits };
  };

  const rootBox = measureSeq(roots);
  placeSeq(roots, Math.max(230, rootBox.w / 2 + PAD + 16), PAD);
  return { placed, edges };
}

function summarizeNode(node: FlowNode): string {
  if (node.type === "condition") return node.expression || "status === 200";
  if (node.type === "loop") return `×${node.loopCount ?? 1} · ${node.loopVar || "loopIndex"}`;
  if (node.type === "delay") return `${node.delayMs ?? 0} ms`;
  if (node.type === "db_query") return `${node.dbConfig?.engine ?? "redis"}: ${node.dbConfig?.command ?? "PING"}`;
  if (node.type === "parallel") return `${node.children?.length ?? 0} branches`;
  if (node.type === "script") return (node.scriptCode ?? "").split("\n")[0]?.trim() || "script";
  return node.requestId ? `#${node.requestId.slice(0, 12)}` : "HTTP";
}

const clipText = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function FlowCanvasView({
  dict, nodes, selectedNodeId, stepOutcomes, onSelectNode, onNodesChange,
}: FlowCanvasViewProps) {
  const uid = useId().replace(/:/g, "");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const [dragNodeId, setDragNodeId] = useState<string | null>(null);
  const [dragLine, setDragLine] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; placement: FlowDropPlacement } | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef({ active: false, x: 0, y: 0, bx: 0, by: 0 });
  const nodeDragRef = useRef<{ id: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);

  const thenLabel = tr(dict, "flowThenBranch", "Then");
  const elseLabel = tr(dict, "flowElseBranch", "Else");
  const layout = useMemo(() => buildDagLayout(nodes, thenLabel, elseLabel), [nodes, thenLabel, elseLabel]);

  const outcomesByNode = useMemo(() => {
    const map = new Map<string, NodeStatusAgg>();
    for (const s of stepOutcomes) {
      const prev = map.get(s.nodeId);
      const state: NodeStatusAgg["state"] = s.skipped ? (prev?.state ?? "skipped") : !s.passed ? "failed" : prev?.state === "failed" ? "failed" : "passed";
      map.set(s.nodeId, { state, runs: (prev?.runs ?? 0) + 1, durationMs: s.durationMs, status: s.status ?? prev?.status });
    }
    return map;
  }, [stepOutcomes]);

  const clampZoom = (v: number) => Math.round(Math.min(1.8, Math.max(0.45, v)) * 100) / 100;
  const toSvgCoords = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (clientX - rect.left - pan.x) / zoom, y: (clientY - rect.top - pan.y) / zoom };
  };

  const hitTestDrop = (sx: number, sy: number, srcId: string): { id: string; placement: FlowDropPlacement } | null => {
    for (const p of layout.placed) {
      if (p.node.id === srcId) continue;
      if (sx >= p.x - 10 && sx <= p.x + NODE_W + 10 && sy >= p.y - 10 && sy <= p.y + NODE_H + 10) {
        const relY = sy - p.y;
        const isContainer = p.node.type === "condition" || p.node.type === "loop" || p.node.type === "parallel";
        if (relY < NODE_H * 0.28) return { id: p.node.id, placement: "before" };
        if (isContainer && relY <= NODE_H * 0.78) {
          return { id: p.node.id, placement: p.node.type === "condition" && sx > p.x + NODE_W / 2 ? "inside_else" : "inside_then" };
        }
        return { id: p.node.id, placement: "after" };
      }
    }
    return null;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("[data-flow-node]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { active: true, x: e.clientX, y: e.clientY, bx: pan.x, by: pan.y };
    setPanning(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (nodeDragRef.current) {
      const nd = nodeDragRef.current;
      if (!nd.moved && Math.hypot(e.clientX - nd.sx, e.clientY - nd.sy) > 6) {
        nd.moved = true;
        setDragNodeId(nd.id);
      }
      if (nd.moved) {
        const pt = toSvgCoords(e.clientX, e.clientY);
        setDragLine({ x1: nd.ox, y1: nd.oy, x2: pt.x, y2: pt.y });
        setDropTarget(hitTestDrop(pt.x, pt.y, nd.id));
      }
      return;
    }
    if (!dragRef.current.active) return;
    setPan({ x: dragRef.current.bx + (e.clientX - dragRef.current.x), y: dragRef.current.by + (e.clientY - dragRef.current.y) });
  };
  const onPointerUp = () => {
    const nd = nodeDragRef.current;
    nodeDragRef.current = null;
    if (nd?.moved && dropTarget && onNodesChange) onNodesChange(moveFlowNode(nodes, nd.id, dropTarget.id, dropTarget.placement));
    setDragNodeId(null); setDragLine(null); setDropTarget(null); dragRef.current.active = false; setPanning(false);
  };

  if (nodes.length === 0) {
    return (
      <div className="h-full min-h-64 flex flex-col items-center justify-center gap-2 p-8 text-center rounded-xl border border-dashed border-slate-800 bg-slate-950/40 text-slate-500 text-xs">
        <Workflow className="w-6 h-6 text-indigo-400/70" />
        <span>{tr(dict, "flowCanvasEmpty", "Add steps to visualize the execution flow graph.")}</span>
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-72 h-full flex flex-col rounded-xl border border-slate-800 bg-slate-950 overflow-hidden select-none">
      <div className="px-2.5 py-1.5 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap text-[11px]">
        <div className="flex items-center gap-3 text-slate-400">
          <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
            <Workflow className="w-3.5 h-3.5 text-indigo-400" />
            <span>{tr(dict, "flowCanvasTitle", "Visual Flow Canvas")}</span>
          </span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-400" />{dict.runnerPassed}</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-400" />{dict.runnerFailed}</span>
          <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-indigo-500" />{tr(dict, "flowCanvasSelected", "Selected")}</span>
        </div>
        <div className="flex items-center gap-1">
          {selectedNodeId && onNodesChange && (
            <>
              <button type="button" onClick={() => onNodesChange(duplicateFlowNode(nodes, selectedNodeId))} title={tr(dict, "duplicate", "Duplicate")} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer"><Copy className="w-3 h-3" /></button>
              <button type="button" onClick={() => onNodesChange(removeFlowNode(nodes, selectedNodeId).next)} title={tr(dict, "delete", "Delete")} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-rose-500 hover:text-rose-400 inline-flex items-center gap-1 cursor-pointer"><Trash2 className="w-3 h-3" /></button>
            </>
          )}
          <button type="button" onClick={() => setZoom((z) => clampZoom(z - 0.15))} aria-label={tr(dict, "flowCanvasZoomOut", "Zoom out")} className="h-6 w-6 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 inline-flex items-center justify-center cursor-pointer"><Minus className="w-3 h-3" /></button>
          <button type="button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} aria-label={tr(dict, "flowCanvasResetView", "Reset zoom and pan")} className="h-6 px-2 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 font-mono inline-flex items-center gap-1 cursor-pointer"><RotateCcw className="w-3 h-3 text-slate-400" /><span>{Math.round(zoom * 100)}%</span></button>
          <button type="button" onClick={() => setZoom((z) => clampZoom(z + 0.15))} aria-label={tr(dict, "flowCanvasZoomIn", "Zoom in")} className="h-6 w-6 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 inline-flex items-center justify-center cursor-pointer"><Plus className="w-3 h-3" /></button>
        </div>
      </div>

      <div ref={canvasRef} role="region" aria-label={tr(dict, "flowCanvasTitle", "Visual Flow Canvas")} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} className={`flex-1 relative overflow-hidden ${panning || dragNodeId ? "cursor-grabbing" : "cursor-grab"}`} style={{ backgroundImage: "radial-gradient(var(--color-slate-800) 1px, transparent 1px)", backgroundSize: "18px 18px" }}>
        <svg width="100%" height="100%" className="block w-full h-full">
          <defs>
            {(["slate", "emerald", "rose", "sky"] as const).map((tone) => (
              <marker key={tone} id={`${uid}-arr-${tone}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill={EDGE_COLOR[tone]} />
              </marker>
            ))}
          </defs>
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {layout.edges.map((edge) => (
              <g key={edge.id}>
                <path d={edge.d} fill="none" stroke={EDGE_COLOR[edge.tone]} strokeWidth={1.75} strokeDasharray={edge.dashed ? "5 3" : undefined} markerEnd={`url(#${uid}-arr-${edge.tone})`} />
                {edge.label && edge.lx !== undefined && edge.ly !== undefined && (
                  <g transform={`translate(${edge.lx}, ${edge.ly})`}>
                    <rect x={-22} y={-9} width={44} height={18} rx={9} fill="var(--color-slate-900)" stroke={EDGE_COLOR[edge.tone]} strokeWidth={1} />
                    <text x={0} y={4} textAnchor="middle" fontSize={10} fontWeight={600} fill={EDGE_COLOR[edge.tone]}>{edge.label}</text>
                  </g>
                )}
              </g>
            ))}
            {layout.placed.map(({ node, x, y }) => {
              const meta = TYPE_STYLE[node.type];
              const outcome = outcomesByNode.get(node.id);
              const selected = selectedNodeId === node.id;
              const isDrop = dropTarget?.id === node.id;
              const ringColor = isDrop ? "var(--color-amber-500)" : outcome?.state === "failed" ? "var(--color-rose-400)" : outcome?.state === "passed" ? "var(--color-emerald-400)" : selected ? "var(--color-indigo-500)" : "var(--color-slate-700)";
              const strokeW = isDrop || selected || outcome?.state === "passed" || outcome?.state === "failed" ? 2 : 1.25;
              return (
                <g key={node.id} data-flow-node="true" role="button" tabIndex={0} aria-label={`${tr(dict, meta.key, meta.fb)}: ${node.name}`} aria-pressed={selected} transform={`translate(${x}, ${y})`} opacity={dragNodeId === node.id ? 0.55 : node.enabled ? 1 : 0.5} onPointerDown={(e) => { if (e.button === 0 && onNodesChange) { e.stopPropagation(); nodeDragRef.current = { id: node.id, sx: e.clientX, sy: e.clientY, ox: x + NODE_W / 2, oy: y + NODE_H / 2, moved: false }; } }} onClick={() => { if (!dragNodeId) onSelectNode(node.id); }} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelectNode(node.id); } }} className="cursor-grab outline-none">
                  {selected && <rect x={-4} y={-4} width={NODE_W + 8} height={NODE_H + 8} rx={12} fill="none" stroke="var(--color-indigo-500)" strokeWidth={2} strokeOpacity={0.65} />}
                  {isDrop && dropTarget && <text x={NODE_W / 2} y={dropTarget.placement === "before" ? -8 : NODE_H + 13} textAnchor="middle" fontSize={9} fontWeight={700} fill="var(--color-amber-500)">{dropTarget.placement.replace("_", " ").toUpperCase()}</text>}
                  <rect x={0} y={0} width={NODE_W} height={NODE_H} rx={9} fill="var(--color-slate-900)" stroke={ringColor} strokeWidth={strokeW} />
                  <rect x={0} y={0} width={5} height={NODE_H} rx={2.5} fill={meta.color} />
                  <text x={14} y={20} fontSize={10} fontWeight={700} fill={meta.color}>{tr(dict, meta.key, meta.fb).toUpperCase()}</text>
                  {outcome && <circle cx={NODE_W - 12} cy={16} r={4.5} fill={outcome.state === "failed" ? "var(--color-rose-400)" : outcome.state === "passed" ? "var(--color-emerald-400)" : "var(--color-slate-500)"} />}
                  <text x={14} y={39} fontSize={12} fontWeight={600} fill="var(--color-slate-100)">{clipText(node.name || meta.fb, 22)}</text>
                  <text x={14} y={55} fontSize={10} fill="var(--color-slate-400)" fontFamily="monospace">{clipText(outcome ? `${outcome.status ? `${outcome.status} · ` : ""}${outcome.durationMs}ms${outcome.runs > 1 ? ` (×${outcome.runs})` : ""}` : summarizeNode(node), 26)}</text>
                </g>
              );
            })}
            {dragLine && <path d={bezierPath(dragLine.x1, dragLine.y1, dragLine.x2, dragLine.y2)} fill="none" stroke="var(--color-amber-500)" strokeWidth={2} strokeDasharray="6 3" />}
          </g>
        </svg>
        <div className="pointer-events-none absolute bottom-2 right-2.5 text-[10px] font-mono text-slate-500">
          {tr(dict, "flowCanvasDragHint", "Drag node onto another to reorder/reparent · Drag background to pan")} ({layout.placed.length})
        </div>
      </div>
    </div>
  );
}
