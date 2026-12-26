import type { FlowNode } from "../types/v028";
import type { FlowCanvasPoint } from "../types/v040";
import type { DagBranchEdge, DagBranchKind } from "../types/v050";

export type FreeFlowNode = FlowNode & {
  canvasPos?: FlowCanvasPoint;
  nextNodeIds?: string[];
  branchEdges?: DagBranchEdge[];
};

export interface DagUndoStack<T = FreeFlowNode[]> {
  past: T[];
  present: T;
  future: T[];
  limit: number;
}

const SNAP_GRID_PX = 10;
const START_X = 40;
const START_Y = 40;
const COL_GAP = 270;
const ROW_GAP = 140;
const DEFAULT_GRID_COLS = 3;

function snapCoord(value: number): number {
  return Math.max(0, Math.round((Number.isFinite(value) ? value : 0) / SNAP_GRID_PX) * SNAP_GRID_PX);
}

export function getNodeOutgoingEdges(node: FreeFlowNode): DagBranchEdge[] {
  const byTarget = new Map<string, DagBranchEdge>();
  for (const edge of node.branchEdges ?? []) {
    if (edge.toId && edge.toId !== node.id) {
      byTarget.set(edge.toId, { ...edge });
    }
  }
  for (const targetId of node.nextNodeIds ?? []) {
    if (targetId && targetId !== node.id && !byTarget.has(targetId)) {
      byTarget.set(targetId, { toId: targetId, branch: "next" });
    }
  }
  return Array.from(byTarget.values());
}

function buildAdjacency(nodes: FreeFlowNode[]): {
  nodeIds: Set<string>;
  outgoing: Map<string, string[]>;
  hasCustomEdges: boolean;
} {
  const nodeIds = new Set<string>(nodes.map((n) => n.id));
  const outgoing = new Map<string, string[]>();
  let hasCustomEdges = false;

  for (const node of nodes) {
    const targets: string[] = [];
    for (const edge of getNodeOutgoingEdges(node)) {
      if (!nodeIds.has(edge.toId)) continue;
      targets.push(edge.toId);
      hasCustomEdges = true;
    }
    outgoing.set(node.id, targets);
  }
  return { nodeIds, outgoing, hasCustomEdges };
}

export function wouldCreateDagCycle(nodes: FreeFlowNode[], fromId: string, toId: string): boolean {
  if (!fromId || !toId) return false;
  if (fromId === toId) return true;

  const { nodeIds, outgoing } = buildAdjacency(nodes);
  if (!nodeIds.has(fromId) || !nodeIds.has(toId)) return false;

  const visited = new Set<string>([toId]);
  const queue: string[] = [toId];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head++];
    if (current === undefined) break;
    for (const nextId of outgoing.get(current) ?? []) {
      if (nextId === fromId) return true;
      if (!visited.has(nextId)) {
        visited.add(nextId);
        queue.push(nextId);
      }
    }
  }
  return false;
}

export function connectDagEdge(nodes: FreeFlowNode[], fromId: string, toId: string): FreeFlowNode[] {
  if (!fromId || !toId || fromId === toId) return nodes;
  if (!nodes.some((n) => n.id === fromId) || !nodes.some((n) => n.id === toId)) return nodes;
  if (wouldCreateDagCycle(nodes, fromId, toId)) return nodes;

  return nodes.map((node) => {
    if (node.id !== fromId) return node;
    const existing = node.nextNodeIds ?? [];
    if (existing.includes(toId)) return node;
    return { ...node, nextNodeIds: [...existing, toId] };
  });
}

export function disconnectDagEdge(nodes: FreeFlowNode[], fromId: string, toId: string): FreeFlowNode[] {
  if (!fromId || !toId) return nodes;
  return nodes.map((node) => {
    if (node.id !== fromId) return node;
    const nextIds = (node.nextNodeIds ?? []).filter((id) => id !== toId);
    const branchEdges = (node.branchEdges ?? []).filter((e) => e.toId !== toId);
    return {
      ...node,
      nextNodeIds: nextIds,
      ...(node.branchEdges ? { branchEdges } : {}),
    };
  });
}

export function connectDagBranchEdge(
  nodes: FreeFlowNode[],
  fromId: string,
  toId: string,
  branch: DagBranchKind = "next",
  varMapping?: Record<string, string>
): FreeFlowNode[] {
  if (!fromId || !toId || fromId === toId) return nodes;
  if (!nodes.some((n) => n.id === fromId) || !nodes.some((n) => n.id === toId)) return nodes;
  if (wouldCreateDagCycle(nodes, fromId, toId)) return nodes;

  return nodes.map((node) => {
    if (node.id !== fromId) return node;
    const nextEdge: DagBranchEdge = {
      toId,
      branch,
      ...(varMapping && Object.keys(varMapping).length > 0 ? { varMapping: { ...varMapping } } : {}),
    };
    const filtered = (node.branchEdges ?? []).filter((e) => e.toId !== toId);
    const nextIds = node.nextNodeIds ?? [];
    return {
      ...node,
      branchEdges: [...filtered, nextEdge],
      nextNodeIds: nextIds.includes(toId) ? nextIds : [...nextIds, toId],
    };
  });
}

export function disconnectDagBranchEdge(
  nodes: FreeFlowNode[],
  fromId: string,
  toId: string,
  branch?: DagBranchKind
): FreeFlowNode[] {
  if (!fromId || !toId) return nodes;
  return nodes.map((node) => {
    if (node.id !== fromId) return node;
    const remainingBranches = (node.branchEdges ?? []).filter((e) =>
      branch ? !(e.toId === toId && e.branch === branch) : e.toId !== toId
    );
    const stillHasTarget = remainingBranches.some((e) => e.toId === toId);
    const nextIds = stillHasTarget
      ? (node.nextNodeIds ?? [])
      : (node.nextNodeIds ?? []).filter((id) => id !== toId);
    return {
      ...node,
      branchEdges: remainingBranches,
      nextNodeIds: nextIds,
    };
  });
}

export function updateNodeCanvasPos(
  nodes: FreeFlowNode[],
  id: string,
  pos: FlowCanvasPoint
): FreeFlowNode[] {
  const snapped: FlowCanvasPoint = { x: snapCoord(pos.x), y: snapCoord(pos.y) };
  return nodes.map((node) => (node.id === id ? { ...node, canvasPos: snapped } : node));
}

export function topologicalDagOrder(nodes: FreeFlowNode[]): FreeFlowNode[] {
  if (nodes.length <= 1) return [...nodes];
  const { outgoing, hasCustomEdges } = buildAdjacency(nodes);
  if (!hasCustomEdges) return [...nodes];

  const orderIndex = new Map<string, number>();
  const nodeById = new Map<string, FreeFlowNode>();
  const inDegree = new Map<string, number>();

  nodes.forEach((node, idx) => {
    orderIndex.set(node.id, idx);
    nodeById.set(node.id, node);
    inDegree.set(node.id, 0);
  });

  for (const targets of outgoing.values()) {
    for (const targetId of targets) inDegree.set(targetId, (inDegree.get(targetId) ?? 0) + 1);
  }

  const ready: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) ready.push(node.id);
  }

  const ordered: FreeFlowNode[] = [];
  const emitted = new Set<string>();
  while (ready.length > 0) {
    ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
    const currentId = ready.shift();
    if (currentId === undefined) break;
    const node = nodeById.get(currentId);
    if (node) {
      ordered.push(node);
      emitted.add(currentId);
    }
    for (const nextId of outgoing.get(currentId) ?? []) {
      const remaining = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, remaining);
      if (remaining === 0) ready.push(nextId);
    }
  }

  if (ordered.length < nodes.length) {
    for (const node of nodes) {
      if (!emitted.has(node.id)) ordered.push(node);
    }
  }
  return ordered;
}

export function autoArrangeFreePositions(nodes: FreeFlowNode[]): FreeFlowNode[] {
  if (nodes.length === 0) return [];
  const { outgoing, hasCustomEdges } = buildAdjacency(nodes);

  if (!hasCustomEdges) {
    return nodes.map((node, idx) => ({
      ...node,
      canvasPos: {
        x: snapCoord(START_X + (idx % DEFAULT_GRID_COLS) * COL_GAP),
        y: snapCoord(START_Y + Math.floor(idx / DEFAULT_GRID_COLS) * ROW_GAP),
      },
    }));
  }

  const ordered = topologicalDagOrder(nodes);
  const layerOf = new Map<string, number>(ordered.map((n) => [n.id, 0]));
  for (const node of ordered) {
    const baseLayer = layerOf.get(node.id) ?? 0;
    for (const nextId of outgoing.get(node.id) ?? []) {
      if (baseLayer + 1 > (layerOf.get(nextId) ?? 0)) layerOf.set(nextId, baseLayer + 1);
    }
  }

  const rowCounts = new Map<number, number>();
  const posById = new Map<string, FlowCanvasPoint>();
  for (const node of ordered) {
    const layer = layerOf.get(node.id) ?? 0;
    const row = rowCounts.get(layer) ?? 0;
    rowCounts.set(layer, row + 1);
    posById.set(node.id, {
      x: snapCoord(START_X + layer * COL_GAP),
      y: snapCoord(START_Y + row * ROW_GAP),
    });
  }

  return nodes.map((node) => ({
    ...node,
    canvasPos: posById.get(node.id) ?? { x: START_X, y: START_Y },
  }));
}

export function createDagUndoStack(initial: FreeFlowNode[], limit = 50): DagUndoStack<FreeFlowNode[]> {
  return { past: [], present: structuredClone(initial), future: [], limit: Math.max(1, limit) };
}

export function pushDagHistory(stack: DagUndoStack<FreeFlowNode[]>, next: FreeFlowNode[]): DagUndoStack<FreeFlowNode[]> {
  const past = [...stack.past, structuredClone(stack.present)];
  if (past.length > stack.limit) past.splice(0, past.length - stack.limit);
  return { past, present: structuredClone(next), future: [], limit: stack.limit };
}

export function undoDagHistory(stack: DagUndoStack<FreeFlowNode[]>): DagUndoStack<FreeFlowNode[]> {
  if (stack.past.length === 0) return stack;
  const previous = stack.past[stack.past.length - 1]!;
  return { past: stack.past.slice(0, -1), present: structuredClone(previous), future: [structuredClone(stack.present), ...stack.future], limit: stack.limit };
}

export function redoDagHistory(stack: DagUndoStack<FreeFlowNode[]>): DagUndoStack<FreeFlowNode[]> {
  if (stack.future.length === 0) return stack;
  const next = stack.future[0]!;
  return { past: [...stack.past, structuredClone(stack.present)], present: structuredClone(next), future: stack.future.slice(1), limit: stack.limit };
}
