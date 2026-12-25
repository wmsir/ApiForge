import { Copy, LayoutGrid, Minus, Plus, RotateCcw, Trash2, Workflow } from "lucide-react";
import { useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { I18nDict } from "../../i18n";
import type { FlowNode, FlowNodeType, FlowStepOutcome } from "../../types/v028";
import { duplicateFlowNode, removeFlowNode } from "../../utils/flowDragOps";
import {
  autoArrangeFreePositions,
  connectDagEdge,
  disconnectDagEdge,
  updateNodeCanvasPos,
  type FreeFlowNode,
} from "../../utils/freeDagEngine";

export interface FreeDagCanvasViewProps {
  dict: I18nDict;
  nodes: FlowNode[];
  selectedNodeId: string | null;
  stepOutcomes: FlowStepOutcome[];
  onSelectNode: (id: string) => void;
  onNodesChange: (next: FlowNode[]) => void;
}

const NODE_W = 196;
const NODE_H = 66;
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const TYPE_COLOR: Record<FlowNodeType, string> = {
  request: "var(--color-indigo-500)", condition: "var(--color-amber-500)", loop: "var(--color-sky-500)",
  delay: "var(--color-slate-500)", db_query: "var(--color-emerald-500)", script: "var(--color-violet-400)",
  parallel: "var(--color-rose-500)",
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function FreeDagCanvasView({
  dict, nodes, selectedNodeId, stepOutcomes, onSelectNode, onNodesChange,
}: FreeDagCanvasViewProps) {
  const uid = useId().replace(/:/g, "");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [wireLine, setWireLine] = useState<{ fromId: string; x1: number; y1: number; x2: number; y2: number } | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef({ active: false, sx: 0, sy: 0, bx: 0, by: 0 });
  const moveRef = useRef<{ id: string; sx: number; sy: number; ox: number; oy: number } | null>(null);

  const positioned = useMemo<FreeFlowNode[]>(() => {
    const missing = nodes.some((n) => !(n as FreeFlowNode).canvasPos);
    return missing ? autoArrangeFreePositions(nodes as FreeFlowNode[]) : (nodes as FreeFlowNode[]);
  }, [nodes]);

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
    const list: { fromId: string; toId: string; custom: boolean }[] = [];
    const hasCustom = positioned.some((n) => (n.nextNodeIds?.length ?? 0) > 0);
    if (hasCustom) {
      for (const n of positioned) {
        for (const toId of n.nextNodeIds ?? []) {
          if (posById.has(toId)) list.push({ fromId: n.id, toId, custom: true });
        }
      }
    } else {
      for (let i = 0; i + 1 < positioned.length; i += 1) {
        list.push({ fromId: positioned[i]!.id, toId: positioned[i + 1]!.id, custom: false });
      }
    }
    return list;
  }, [positioned, posById]);

  const toSvg = (cx: number, cy: number) => {
    const r = canvasRef.current?.getBoundingClientRect();
    return r ? { x: (cx - r.left - pan.x) / zoom, y: (cy - r.top - pan.y) / zoom } : { x: 0, y: 0 };
  };

  const curve = (x1: number, y1: number, x2: number, y2: number) => {
    const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  };

  const onCanvasDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("[data-free-node]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    panRef.current = { active: true, sx: e.clientX, sy: e.clientY, bx: pan.x, by: pan.y };
  };

  const onCanvasMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (wireLine) {
      const pt = toSvg(e.clientX, e.clientY);
      setWireLine({ ...wireLine, x2: pt.x, y2: pt.y });
      return;
    }
    if (moveRef.current) {
      const mv = moveRef.current;
      const nx = mv.ox + (e.clientX - mv.sx) / zoom;
      const ny = mv.oy + (e.clientY - mv.sy) / zoom;
      onNodesChange(updateNodeCanvasPos(positioned, mv.id, { x: nx, y: ny }));
      return;
    }
    if (panRef.current.active) {
      setPan({ x: panRef.current.bx + (e.clientX - panRef.current.sx), y: panRef.current.by + (e.clientY - panRef.current.sy) });
    }
  };

  const onCanvasUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (wireLine) {
      const pt = toSvg(e.clientX, e.clientY);
      const target = positioned.find((n) => {
        if (n.id === wireLine.fromId) return false;
        const p = posById.get(n.id);
        return Boolean(p && pt.x >= p.x - 16 && pt.x <= p.x + NODE_W + 16 && pt.y >= p.y - 12 && pt.y <= p.y + NODE_H + 12);
      });
      if (target) onNodesChange(connectDagEdge(positioned, wireLine.fromId, target.id));
      setWireLine(null);
    }
    moveRef.current = null;
    panRef.current.active = false;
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
        <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
          <Workflow className="w-3.5 h-3.5 text-indigo-400" />
          <span>{tr(dict, "flowFreeCanvasTitle", "Free-Coordinate Multi-Edge DAG")}</span>
        </span>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => onNodesChange(autoArrangeFreePositions(positioned))} className="h-6 px-2 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
            <LayoutGrid className="w-3 h-3 text-indigo-400" /><span>{tr(dict, "flowAutoArrange", "Auto Arrange")}</span>
          </button>
          {selectedNodeId && (
            <>
              <button type="button" onClick={() => onNodesChange(duplicateFlowNode(positioned, selectedNodeId))} title={tr(dict, "duplicate", "Duplicate")} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500 cursor-pointer"><Copy className="w-3 h-3" /></button>
              <button type="button" onClick={() => onNodesChange(removeFlowNode(positioned, selectedNodeId).next)} title={tr(dict, "delete", "Delete")} className="h-6 px-1.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3 h-3" /></button>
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
            <marker id={`${uid}-arr`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--color-indigo-400)" />
            </marker>
          </defs>
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {edges.map((ed) => {
              const p1 = posById.get(ed.fromId);
              const p2 = posById.get(ed.toId);
              if (!p1 || !p2) return null;
              const d = curve(p1.x + NODE_W, p1.y + NODE_H / 2, p2.x, p2.y + NODE_H / 2);
              return (
                <path key={`${ed.fromId}->${ed.toId}`} d={d} fill="none" stroke={ed.custom ? "var(--color-indigo-400)" : "var(--color-slate-500)"} strokeWidth={ed.custom ? 2.2 : 1.5} strokeDasharray={ed.custom ? undefined : "5 3"} markerEnd={`url(#${uid}-arr)`} className={ed.custom ? "cursor-pointer hover:stroke-rose-400" : ""} onClick={() => { if (ed.custom) onNodesChange(disconnectDagEdge(positioned, ed.fromId, ed.toId)); }}>
                  {ed.custom && <title>{tr(dict, "flowClickEdgeDelete", "Click edge to disconnect")}</title>}
                </path>
              );
            })}
            {wireLine && <path d={curve(wireLine.x1, wireLine.y1, wireLine.x2, wireLine.y2)} fill="none" stroke="var(--color-amber-500)" strokeWidth={2} strokeDasharray="6 3" />}
            {positioned.map((node) => {
              const p = posById.get(node.id) ?? { x: 40, y: 40 };
              const sel = selectedNodeId === node.id;
              const st = statusById.get(node.id);
              const stroke = st === "failed" ? "var(--color-rose-400)" : st === "passed" ? "var(--color-emerald-400)" : sel ? "var(--color-indigo-500)" : "var(--color-slate-700)";
              return (
                <g key={node.id} data-free-node="true" transform={`translate(${p.x}, ${p.y})`} className="cursor-move" onPointerDown={(e) => { if (e.button !== 0 || (e.target as Element).closest("[data-out-port]")) return; e.stopPropagation(); onSelectNode(node.id); moveRef.current = { id: node.id, sx: e.clientX, sy: e.clientY, ox: p.x, oy: p.y }; }}>
                  <rect x={0} y={0} width={NODE_W} height={NODE_H} rx={9} fill="var(--color-slate-900)" stroke={stroke} strokeWidth={sel || st ? 2 : 1.25} />
                  <rect x={0} y={0} width={5} height={NODE_H} rx={2.5} fill={TYPE_COLOR[node.type]} />
                  <circle cx={0} cy={NODE_H / 2} r={5} fill="var(--color-slate-700)" stroke="var(--color-slate-400)" strokeWidth={1.5} />
                  <circle data-out-port="true" cx={NODE_W} cy={NODE_H / 2} r={6} fill="var(--color-indigo-500)" stroke="var(--color-slate-950)" strokeWidth={1.5} className="cursor-crosshair" onPointerDown={(e) => { e.stopPropagation(); setWireLine({ fromId: node.id, x1: p.x + NODE_W, y1: p.y + NODE_H / 2, x2: p.x + NODE_W, y2: p.y + NODE_H / 2 }); }} />
                  <text x={14} y={22} fontSize={10} fontWeight={700} fill={TYPE_COLOR[node.type]}>{node.type.toUpperCase()}</text>
                  <text x={14} y={42} fontSize={12} fontWeight={600} fill="var(--color-slate-100)">{clip(node.name || node.type, 22)}</text>
                  <text x={14} y={56} fontSize={9} fontFamily="monospace" fill="var(--color-slate-500)">({Math.round(p.x)}, {Math.round(p.y)})</text>
                </g>
              );
            })}
          </g>
        </svg>
        <div className="pointer-events-none absolute bottom-2 right-2.5 text-[10px] font-mono text-slate-500">
          {tr(dict, "flowFreeDragHint", "Drag card anywhere · Drag right dot to wire custom edges · Click edge to remove")}
        </div>
      </div>
    </div>
  );
}
