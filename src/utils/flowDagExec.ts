import type { EnvVariable } from "../types/api";
import type { FlowNode, FlowStepOutcome } from "../types/v028";
import type { DagBranchEdge } from "../types/v050";
import { getNodeOutgoingEdges } from "./freeDagEngine";
import { interpolateTemplate } from "./interpolation";

export interface DagFlowState {
  envVars: EnvVariable[];
  globalVars: EnvVariable[];
  lastStatus: number;
  lastBody: unknown;
  lastDurationMs: number;
  steps: FlowStepOutcome[];
}

export interface NodeExecOutcome {
  ok: boolean;
  conditionMatched?: boolean;
}

export function hasCustomDagGraph(nodes: FlowNode[]): boolean {
  return nodes.some((n) => (n.branchEdges?.length ?? 0) > 0 || (n.nextNodeIds?.length ?? 0) > 0);
}

function mergeEnvVars(base: EnvVariable[], updates: EnvVariable[]): EnvVariable[] {
  const map = new Map<string, EnvVariable>();
  for (const v of base) if (v.key.trim()) map.set(v.key.trim(), structuredClone(v));
  for (const v of updates) if (v.key.trim()) map.set(v.key.trim(), structuredClone(v));
  return Array.from(map.values());
}

function applyEdgeVarMapping(state: DagFlowState, mapping: Record<string, string> | undefined): void {
  if (!mapping) return;
  const lookup = new Map<string, string>();
  for (const v of [...state.globalVars, ...state.envVars]) {
    if (v.enabled && v.key.trim()) lookup.set(v.key.trim(), v.value);
  }
  const mergedList = [...state.globalVars, ...state.envVars];
  for (const [targetKey, sourceExpr] of Object.entries(mapping)) {
    const dest = targetKey.trim();
    if (!dest) continue;
    const val = sourceExpr.includes("{{")
      ? interpolateTemplate(sourceExpr, mergedList)
      : (lookup.get(sourceExpr.trim()) ?? sourceExpr);
    state.envVars = mergeEnvVars(state.envVars, [{ key: dest, value: val, secret: false, enabled: true }]);
  }
}

export async function executeDagNodes(
  nodes: FlowNode[],
  state: DagFlowState,
  isCancelled: () => boolean,
  runSingle: (node: FlowNode, branchState: DagFlowState) => Promise<NodeExecOutcome>
): Promise<void> {
  const nodeById = new Map<string, FlowNode>();
  const orderIndex = new Map<string, number>();
  const outgoing = new Map<string, DagBranchEdge[]>();
  const incomingCount = new Map<string, number>();

  nodes.forEach((node, idx) => {
    nodeById.set(node.id, node);
    orderIndex.set(node.id, idx);
    incomingCount.set(node.id, 0);
  });

  for (const node of nodes) {
    const validEdges = getNodeOutgoingEdges(node).filter((e) => nodeById.has(e.toId));
    outgoing.set(node.id, validEdges);
    for (const edge of validEdges) {
      incomingCount.set(edge.toId, (incomingCount.get(edge.toId) ?? 0) + 1);
    }
  }

  const resolvedIn = new Map<string, number>();
  const takenIn = new Map<string, number>();
  const pendingMaps = new Map<string, Record<string, string>[]>();
  const processed = new Set<string>();
  const ready: string[] = [];

  for (const node of nodes) {
    resolvedIn.set(node.id, 0);
    takenIn.set(node.id, 0);
    if ((incomingCount.get(node.id) ?? 0) === 0) {
      takenIn.set(node.id, 1);
      ready.push(node.id);
    }
  }

  const resolveEdge = (edge: DagBranchEdge, taken: boolean) => {
    const nextResolved = (resolvedIn.get(edge.toId) ?? 0) + 1;
    resolvedIn.set(edge.toId, nextResolved);
    if (taken) {
      takenIn.set(edge.toId, (takenIn.get(edge.toId) ?? 0) + 1);
      if (edge.varMapping) {
        const list = pendingMaps.get(edge.toId) ?? [];
        list.push(edge.varMapping);
        pendingMaps.set(edge.toId, list);
      }
    }
    if (nextResolved === (incomingCount.get(edge.toId) ?? 0) && !processed.has(edge.toId)) {
      ready.push(edge.toId);
    }
  };

  while (ready.length > 0 && !isCancelled()) {
    ready.sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
    const batch = ready.splice(0, ready.length);
    const activeIds: string[] = [];

    for (const id of batch) {
      if (processed.has(id)) continue;
      if ((takenIn.get(id) ?? 0) === 0) {
        processed.add(id);
        for (const edge of outgoing.get(id) ?? []) resolveEdge(edge, false);
      } else {
        activeIds.push(id);
      }
    }

    if (activeIds.length === 0) continue;

    if (activeIds.length === 1) {
      const id = activeIds[0]!;
      const node = nodeById.get(id);
      processed.add(id);
      if (!node) continue;
      for (const m of pendingMaps.get(id) ?? []) applyEdgeVarMapping(state, m);
      const outcome = await runSingle(node, state);
      const edges = outgoing.get(id) ?? [];
      const hasBranchSplit = node.type === "condition" && edges.some((e) => e.branch === "true" || e.branch === "false");
      for (const edge of edges) {
        const taken = !hasBranchSplit
          ? true
          : edge.branch === "true"
            ? outcome.conditionMatched === true
            : edge.branch === "false"
              ? outcome.conditionMatched === false
              : true;
        resolveEdge(edge, taken);
      }
      continue;
    }

    const parallelResults = await Promise.all(
      activeIds.map(async (id) => {
        processed.add(id);
        const node = nodeById.get(id)!;
        const branchState: DagFlowState = {
          envVars: structuredClone(state.envVars),
          globalVars: structuredClone(state.globalVars),
          lastStatus: state.lastStatus,
          lastBody: state.lastBody,
          lastDurationMs: state.lastDurationMs,
          steps: [],
        };
        for (const m of pendingMaps.get(id) ?? []) applyEdgeVarMapping(branchState, m);
        const outcome = await runSingle(node, branchState);
        return { id, node, branchState, outcome };
      })
    );

    for (const { id, node, branchState, outcome } of parallelResults) {
      state.steps.push(...branchState.steps);
      state.envVars = mergeEnvVars(state.envVars, branchState.envVars);
      state.globalVars = mergeEnvVars(state.globalVars, branchState.globalVars);
      if (branchState.lastStatus !== 0) {
        state.lastStatus = branchState.lastStatus;
        state.lastBody = branchState.lastBody;
        state.lastDurationMs = branchState.lastDurationMs;
      }
      const edges = outgoing.get(id) ?? [];
      const hasBranchSplit = node.type === "condition" && edges.some((e) => e.branch === "true" || e.branch === "false");
      for (const edge of edges) {
        const taken = !hasBranchSplit
          ? true
          : edge.branch === "true"
            ? outcome.conditionMatched === true
            : edge.branch === "false"
              ? outcome.conditionMatched === false
              : true;
        resolveEdge(edge, taken);
      }
    }
  }
}
