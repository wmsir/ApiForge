import type { SchemaFieldNode, SchemaFieldType } from "../types/v070";

export interface GeneratedAssertionRule {
  target: string;
  path: string;
  operator: string;
  expected: string;
}

let nodeSeq = 0;
function nextNodeId(prefix: string): string {
  nodeSeq += 1;
  return `${prefix}-${nodeSeq}`;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function resolveRef(
  ref: string,
  defs: Record<string, unknown>
): Record<string, unknown> | null {
  const parts = ref.replace(/^#\//, "").split("/");
  const last = parts[parts.length - 1];
  if (last && asRecord(defs[last])) return asRecord(defs[last]);
  let cur: unknown = defs;
  for (const part of parts) {
    const rec = asRecord(cur);
    if (!rec || !(part in rec)) return null;
    cur = rec[part];
  }
  return asRecord(cur);
}

function normalizeFieldType(raw: unknown): SchemaFieldType {
  if (Array.isArray(raw)) {
    const nonNull = raw.find((item) => item !== "null");
    return normalizeFieldType(nonNull ?? "string");
  }
  if (
    raw === "string" ||
    raw === "number" ||
    raw === "integer" ||
    raw === "boolean" ||
    raw === "object" ||
    raw === "array" ||
    raw === "null"
  ) {
    return raw;
  }
  return "string";
}

function collectDefs(schema: Record<string, unknown>, externalDefs?: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(externalDefs ?? {}) };
  const dollarDefs = asRecord(schema.$defs);
  const definitions = asRecord(schema.definitions);
  const components = asRecord(schema.components);
  const compSchemas = components ? asRecord(components.schemas) : null;
  if (dollarDefs) Object.assign(merged, dollarDefs);
  if (definitions) Object.assign(merged, definitions);
  if (compSchemas) Object.assign(merged, compSchemas);
  return merged;
}

function extractExample(prop: Record<string, unknown>): string | undefined {
  if (prop.example !== undefined) return String(prop.example);
  if (Array.isArray(prop.examples) && prop.examples.length > 0) return String(prop.examples[0]);
  if (prop.default !== undefined) return String(prop.default);
  return undefined;
}

function parseNode(
  name: string,
  prop: Record<string, unknown>,
  required: boolean,
  defs: Record<string, unknown>,
  visitedRefs: Set<string>
): SchemaFieldNode {
  const ref = typeof prop.$ref === "string" ? prop.$ref : undefined;
  if (ref) {
    if (visitedRefs.has(ref)) {
      return { id: nextNodeId("fld"), name, type: "ref", required, ref, description: typeof prop.description === "string" ? prop.description : undefined };
    }
    const target = resolveRef(ref, defs);
    if (target) {
      const nextVisited = new Set(visitedRefs);
      nextVisited.add(ref);
      const resolved = parseNode(name, target, required, defs, nextVisited);
      return { ...resolved, ref, description: typeof prop.description === "string" ? prop.description : resolved.description };
    }
    return { id: nextNodeId("fld"), name, type: "ref", required, ref };
  }

  const type = normalizeFieldType(prop.type ?? (prop.properties ? "object" : prop.items ? "array" : "string"));
  const enumValues = Array.isArray(prop.enum) ? prop.enum.map((v) => String(v)) : undefined;
  const node: SchemaFieldNode = {
    id: nextNodeId("fld"),
    name,
    type,
    required,
    example: extractExample(prop),
    mockRule: typeof prop["x-mock"] === "string" ? prop["x-mock"] : undefined,
    description: typeof prop.description === "string" ? prop.description : undefined,
    format: typeof prop.format === "string" ? prop.format : undefined,
    enumValues,
  };

  if (type === "object") {
    node.children = parseObjectProperties(prop, defs, visitedRefs);
  } else if (type === "array") {
    const items = asRecord(prop.items);
    if (items) {
      node.children = [parseNode("item", items, true, defs, visitedRefs)];
    }
  }
  return node;
}

function parseObjectProperties(
  schema: Record<string, unknown>,
  defs: Record<string, unknown>,
  visitedRefs: Set<string>
): SchemaFieldNode[] {
  const byName = new Map<string, SchemaFieldNode>();
  if (Array.isArray(schema.allOf)) {
    for (const part of schema.allOf) {
      const rec = asRecord(part);
      if (!rec) continue;
      const target = typeof rec.$ref === "string" ? resolveRef(rec.$ref, defs) ?? rec : rec;
      for (const node of parseObjectProperties(target, defs, visitedRefs)) {
        byName.set(node.name, node);
      }
    }
  }
  const reqSet = new Set<string>(
    Array.isArray(schema.required) ? schema.required.filter((x): x is string => typeof x === "string") : []
  );
  const props = asRecord(schema.properties);
  if (props) {
    for (const [key, rawProp] of Object.entries(props)) {
      const propRec = asRecord(rawProp);
      if (!propRec) continue;
      byName.set(key, parseNode(key, propRec, reqSet.has(key), defs, visitedRefs));
    }
  }
  return Array.from(byName.values());
}

export function schemaToFieldTree(
  schema: Record<string, unknown>,
  defs?: Record<string, unknown>
): SchemaFieldNode[] {
  const allDefs = collectDefs(schema, defs);
  if (typeof schema.$ref === "string") {
    const resolved = resolveRef(schema.$ref, allDefs);
    if (resolved) return parseObjectProperties(resolved, allDefs, new Set([schema.$ref]));
  }
  if (schema.type === "array" && asRecord(schema.items)) {
    return [parseNode("items", schema, true, allDefs, new Set())];
  }
  return parseObjectProperties(schema, allDefs, new Set());
}

function coerceExample(node: SchemaFieldNode): unknown {
  const raw = node.example?.trim();
  if (raw === undefined || raw === "") return undefined;
  if (node.type === "integer") return Number.isFinite(Number(raw)) ? Math.trunc(Number(raw)) : 1;
  if (node.type === "number") return Number.isFinite(Number(raw)) ? Number(raw) : 1.5;
  if (node.type === "boolean") return raw.toLowerCase() === "true" || raw === "1";
  return raw;
}

function nodeToSchema(node: SchemaFieldNode): Record<string, unknown> {
  if (node.type === "ref" && node.ref) {
    return {
      $ref: node.ref,
      ...(node.description ? { description: node.description } : {}),
    };
  }
  const out: Record<string, unknown> = { type: node.type };
  if (node.description) out.description = node.description;
  if (node.format) out.format = node.format;
  if (node.mockRule) out["x-mock"] = node.mockRule;
  if (node.enumValues && node.enumValues.length > 0) out.enum = [...node.enumValues];
  const ex = coerceExample(node);
  if (ex !== undefined) out.example = ex;
  if (node.type === "object") {
    const props: Record<string, unknown> = {};
    const required: string[] = [];
    for (const child of node.children ?? []) {
      if (!child.name.trim()) continue;
      props[child.name] = nodeToSchema(child);
      if (child.required) required.push(child.name);
    }
    out.properties = props;
    if (required.length > 0) out.required = required;
  } else if (node.type === "array") {
    const first = node.children?.[0];
    out.items = first ? nodeToSchema(first) : { type: "string" };
  }
  return out;
}

export function fieldTreeToJsonSchema(nodes: SchemaFieldNode[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const node of nodes) {
    if (!node.name.trim()) continue;
    properties[node.name] = nodeToSchema(node);
    if (node.required) required.push(node.name);
  }
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function sampleForNode(node: SchemaFieldNode): unknown {
  const ex = coerceExample(node);
  if (ex !== undefined) return ex;
  if (node.enumValues && node.enumValues.length > 0) return node.enumValues[0];
  if (node.type === "null") return null;
  if (node.type === "boolean") return true;
  if (node.type === "integer") return node.name.toLowerCase().includes("port") ? 8080 : 1;
  if (node.type === "number") return node.name.toLowerCase().includes("price") ? 19.99 : 1.5;
  if (node.type === "array") {
    const first = node.children?.[0];
    return [first ? sampleForNode(first) : "item-1"];
  }
  if (node.type === "object" || node.type === "ref") {
    const obj: Record<string, unknown> = {};
    for (const child of node.children ?? []) {
      if (child.name.trim()) obj[child.name] = sampleForNode(child);
    }
    return obj;
  }
  const fmt = (node.format ?? "").toLowerCase();
  const key = node.name.toLowerCase();
  if (fmt === "email" || key.includes("email")) return "user@example.com";
  if (fmt === "uuid" || key === "uuid" || key.endsWith("_id") || key === "id") {
    return "00000000-0000-4000-8000-000000000001";
  }
  if (fmt === "date-time" || key.includes("time") || key.endsWith("at")) return "2026-01-01T00:00:00Z";
  if (fmt === "date") return "2026-01-01";
  if (fmt === "uri" || fmt === "url" || key.includes("url")) return "https://example.com/resource";
  if (fmt === "ipv4") return "192.168.1.10";
  return node.mockRule ? node.mockRule : `sample_${node.name || "value"}`;
}

export function fieldTreeToSampleJson(nodes: SchemaFieldNode[]): unknown {
  const result: Record<string, unknown> = {};
  for (const node of nodes) {
    if (!node.name.trim()) continue;
    result[node.name] = sampleForNode(node);
  }
  return result;
}

function collectAssertions(
  nodes: SchemaFieldNode[],
  prefix: string,
  out: GeneratedAssertionRule[]
): void {
  for (const node of nodes) {
    if (!node.name.trim()) continue;
    const path = `${prefix}.${node.name}`;
    if (node.required) {
      out.push({ target: "jsonpath", path, operator: "exists", expected: "true" });
    }
    if (node.type !== "ref") {
      out.push({ target: "jsonpath", path, operator: "type", expected: node.type });
    }
    if (node.enumValues && node.enumValues.length > 0) {
      out.push({ target: "jsonpath", path, operator: "in", expected: node.enumValues.join(",") });
    }
    if (node.type === "object" && node.children?.length) {
      collectAssertions(node.children, path, out);
    } else if (node.type === "array" && node.children?.[0]?.children?.length) {
      collectAssertions(node.children[0].children, `${path}[0]`, out);
    }
  }
}

export function fieldTreeToAssertions(nodes: SchemaFieldNode[]): GeneratedAssertionRule[] {
  const out: GeneratedAssertionRule[] = [
    { target: "status", path: "status", operator: "equals", expected: "200" },
  ];
  collectAssertions(nodes, "$", out);
  return out;
}
