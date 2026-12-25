import type { FlowNode } from "../types/v028";

export type FlowDropPlacement = "before" | "after" | "inside_then" | "inside_else";

let cloneIdSeq = 0;

function collectIds(nodes: FlowNode[], ids: Set<string>): void {
  for (const node of nodes) {
    ids.add(node.id);
    if (node.children) collectIds(node.children, ids);
    if (node.elseChildren) collectIds(node.elseChildren, ids);
  }
}

function generateUniqueId(usedIds: Set<string>): string {
  let candidate = "";
  do {
    cloneIdSeq += 1;
    candidate = `flow-${Date.now().toString(36)}-${cloneIdSeq}-${Math.random().toString(36).slice(2, 6)}`;
  } while (usedIds.has(candidate));
  usedIds.add(candidate);
  return candidate;
}

function cloneNodeWithFreshIds(node: FlowNode, usedIds: Set<string>): FlowNode {
  const cloned = structuredClone(node);
  const reid = (item: FlowNode): FlowNode => ({
    ...item,
    id: generateUniqueId(usedIds),
    ...(item.children ? { children: item.children.map(reid) } : {}),
    ...(item.elseChildren ? { elseChildren: item.elseChildren.map(reid) } : {}),
  });
  return reid(cloned);
}

export function findFlowNode(nodes: FlowNode[], id: string): FlowNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.children) {
      const found = findFlowNode(node.children, id);
      if (found) return found;
    }
    if (node.elseChildren) {
      const found = findFlowNode(node.elseChildren, id);
      if (found) return found;
    }
  }
  return null;
}

export function isDescendantNode(nodes: FlowNode[], ancestorId: string, targetId: string): boolean {
  const ancestor = findFlowNode(nodes, ancestorId);
  if (!ancestor) return false;
  if (ancestor.children && findFlowNode(ancestor.children, targetId)) return true;
  if (ancestor.elseChildren && findFlowNode(ancestor.elseChildren, targetId)) return true;
  return false;
}

export function removeFlowNode(nodes: FlowNode[], id: string): { next: FlowNode[]; removed: FlowNode | null } {
  let removed: FlowNode | null = null;
  const next: FlowNode[] = [];

  for (const node of nodes) {
    if (node.id === id) {
      removed = node;
      continue;
    }

    let nextChildren = node.children;
    let nextElseChildren = node.elseChildren;
    let changed = false;

    if (!removed && node.children) {
      const res = removeFlowNode(node.children, id);
      if (res.removed) {
        removed = res.removed;
        nextChildren = res.next;
        changed = true;
      }
    }

    if (!removed && node.elseChildren) {
      const res = removeFlowNode(node.elseChildren, id);
      if (res.removed) {
        removed = res.removed;
        nextElseChildren = res.next;
        changed = true;
      }
    }

    next.push(
      changed
        ? {
            ...node,
            ...(nextChildren !== undefined ? { children: nextChildren } : {}),
            ...(nextElseChildren !== undefined ? { elseChildren: nextElseChildren } : {}),
          }
        : node
    );
  }

  return { next, removed };
}

export function insertFlowNodeAt(
  nodes: FlowNode[],
  targetId: string,
  placement: FlowDropPlacement,
  nodeToInsert: FlowNode
): FlowNode[] {
  const result: FlowNode[] = [];

  for (const node of nodes) {
    if (node.id === targetId) {
      if (placement === "before") {
        result.push(nodeToInsert, node);
      } else if (placement === "after") {
        result.push(node, nodeToInsert);
      } else if (placement === "inside_then") {
        result.push({
          ...node,
          children: [...(node.children ?? []), nodeToInsert],
        });
      } else {
        result.push({
          ...node,
          elseChildren: [...(node.elseChildren ?? []), nodeToInsert],
        });
      }
      continue;
    }

    const nextChildren = node.children
      ? insertFlowNodeAt(node.children, targetId, placement, nodeToInsert)
      : undefined;
    const nextElseChildren = node.elseChildren
      ? insertFlowNodeAt(node.elseChildren, targetId, placement, nodeToInsert)
      : undefined;

    if (nextChildren !== undefined || nextElseChildren !== undefined) {
      result.push({
        ...node,
        ...(nextChildren !== undefined ? { children: nextChildren } : {}),
        ...(nextElseChildren !== undefined ? { elseChildren: nextElseChildren } : {}),
      });
    } else {
      result.push(node);
    }
  }

  return result;
}

export function moveFlowNode(
  nodes: FlowNode[],
  dragId: string,
  targetId: string,
  placement: FlowDropPlacement
): FlowNode[] {
  if (dragId === targetId) return nodes;
  if (isDescendantNode(nodes, dragId, targetId)) return nodes;
  if (!findFlowNode(nodes, targetId)) return nodes;

  const { next, removed } = removeFlowNode(nodes, dragId);
  if (!removed) return nodes;
  return insertFlowNodeAt(next, targetId, placement, removed);
}

export function duplicateFlowNode(nodes: FlowNode[], id: string): FlowNode[] {
  const original = findFlowNode(nodes, id);
  if (!original) return nodes;

  const usedIds = new Set<string>();
  collectIds(nodes, usedIds);
  const copy = cloneNodeWithFreshIds(original, usedIds);
  return insertFlowNodeAt(nodes, id, "after", copy);
}
