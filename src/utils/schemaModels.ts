import type { SchemaFieldDef, SchemaModelDef } from "../types/v050";
import { interpolateTemplate, resolveDynamicVar } from "./interpolation";
import { buildServerScaffoldFromResolved, type ServerScaffoldTarget } from "./schemaScaffold";

export type { ServerScaffoldTarget };

function findModel(refId: string | undefined, allModels: SchemaModelDef[]): SchemaModelDef | undefined {
  if (!refId) return undefined;
  const clean = refId.trim().toLowerCase();
  return allModels.find((m) => m.id.toLowerCase() === clean || m.name.toLowerCase() === clean);
}

function resolveFields(
  fields: SchemaFieldDef[],
  allModels: SchemaModelDef[],
  visited: Set<string>
): SchemaFieldDef[] {
  return fields.map((f) => {
    if (f.type === "ref" && f.refId) {
      const target = findModel(f.refId, allModels);
      if (target && !visited.has(target.id)) {
        const nextVisited = new Set(visited);
        nextVisited.add(target.id);
        const resolvedTarget = resolveModelInternal(target, allModels, nextVisited);
        return { ...f, type: "object", children: resolvedTarget.fields };
      }
    }
    if (f.children && f.children.length > 0) {
      return { ...f, children: resolveFields(f.children, allModels, visited) };
    }
    return { ...f };
  });
}

function resolveModelInternal(
  model: SchemaModelDef,
  allModels: SchemaModelDef[],
  visited: Set<string>
): SchemaModelDef {
  const byName = new Map<string, SchemaFieldDef>();
  for (const parentId of model.allOfIds ?? []) {
    const parent = findModel(parentId, allModels);
    if (!parent || visited.has(parent.id)) continue;
    const nextVisited = new Set(visited);
    nextVisited.add(parent.id);
    const resolvedParent = resolveModelInternal(parent, allModels, nextVisited);
    for (const f of resolvedParent.fields) byName.set(f.name, f);
  }
  const oneOfFirst = (model.oneOfIds ?? [])[0];
  if (oneOfFirst) {
    const variant = findModel(oneOfFirst, allModels);
    if (variant && !visited.has(variant.id)) {
      const nextVisited = new Set(visited);
      nextVisited.add(variant.id);
      const resolvedVar = resolveModelInternal(variant, allModels, nextVisited);
      for (const f of resolvedVar.fields) if (!byName.has(f.name)) byName.set(f.name, f);
    }
  }
  for (const f of resolveFields(model.fields, allModels, visited)) {
    byName.set(f.name, f);
  }
  return { ...model, fields: Array.from(byName.values()), allOfIds: [] };
}

export function resolveSchemaModel(
  model: SchemaModelDef,
  allModels: SchemaModelDef[] = []
): SchemaModelDef {
  return resolveModelInternal(model, allModels, new Set<string>([model.id]));
}

function parseExample(field: SchemaFieldDef): unknown {
  const raw = (field.example ?? "").trim();
  if (field.type === "integer") return Number.isFinite(Number(raw)) ? Math.round(Number(raw)) : 1;
  if (field.type === "number") return Number.isFinite(Number(raw)) ? Number(raw) : 1.5;
  if (field.type === "boolean") return raw.toLowerCase() !== "false";
  return raw;
}

function fieldToJsonSchema(
  field: SchemaFieldDef,
  allModels: SchemaModelDef[],
  defs: Record<string, Record<string, unknown>>,
  seenDefs: Set<string>
): Record<string, unknown> {
  if (field.type === "ref" && field.refId) {
    const target = findModel(field.refId, allModels);
    if (target) {
      ensureDef(target, allModels, defs, seenDefs);
      return {
        $ref: `#/$defs/${target.name}`,
        ...(field.description ? { description: field.description } : {}),
      };
    }
    return { type: "object" };
  }
  const base: Record<string, unknown> = { type: field.type };
  if (field.description) base.description = field.description;
  if (field.example !== undefined && field.example !== "") base.examples = [parseExample(field)];
  if (field.type === "object") {
    const props: Record<string, unknown> = {};
    const req: string[] = [];
    for (const ch of field.children ?? []) {
      if (!ch.name.trim()) continue;
      props[ch.name] = fieldToJsonSchema(ch, allModels, defs, seenDefs);
      if (ch.required) req.push(ch.name);
    }
    base.properties = props;
    if (req.length > 0) base.required = req;
  } else if (field.type === "array") {
    const first = field.children?.[0];
    base.items = first ? fieldToJsonSchema(first, allModels, defs, seenDefs) : { type: "string" };
  }
  return base;
}

function modelObjectSchema(
  model: SchemaModelDef,
  allModels: SchemaModelDef[],
  defs: Record<string, Record<string, unknown>>,
  seenDefs: Set<string>
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const field of model.fields) {
    if (!field.name.trim()) continue;
    properties[field.name] = fieldToJsonSchema(field, allModels, defs, seenDefs);
    if (field.required) required.push(field.name);
  }
  const obj: Record<string, unknown> = { type: "object", properties };
  if (required.length > 0) obj.required = required;
  if (model.description) obj.description = model.description;
  return obj;
}

function ensureDef(
  model: SchemaModelDef,
  allModels: SchemaModelDef[],
  defs: Record<string, Record<string, unknown>>,
  seenDefs: Set<string>
): void {
  if (seenDefs.has(model.id)) return;
  seenDefs.add(model.id);
  defs[model.name] = modelObjectSchema(model, allModels, defs, seenDefs);
}

export function modelToJsonSchema(
  model: SchemaModelDef,
  allModels: SchemaModelDef[] = []
): Record<string, unknown> {
  const defs: Record<string, Record<string, unknown>> = {};
  const seenDefs = new Set<string>([model.id]);
  const own = modelObjectSchema(model, allModels, defs, seenDefs);
  const schema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: model.name,
  };
  if (model.description) schema.description = model.description;

  const allOfRefs: Record<string, unknown>[] = [];
  for (const id of model.allOfIds ?? []) {
    const parent = findModel(id, allModels);
    if (parent) {
      ensureDef(parent, allModels, defs, seenDefs);
      allOfRefs.push({ $ref: `#/$defs/${parent.name}` });
    }
  }
  const oneOfRefs: Record<string, unknown>[] = [];
  for (const id of model.oneOfIds ?? []) {
    const variant = findModel(id, allModels);
    if (variant) {
      ensureDef(variant, allModels, defs, seenDefs);
      oneOfRefs.push({ $ref: `#/$defs/${variant.name}` });
    }
  }

  if (allOfRefs.length > 0) schema.allOf = [...allOfRefs, own];
  else Object.assign(schema, own);
  if (oneOfRefs.length > 0) schema.oneOf = oneOfRefs;
  if (Object.keys(defs).length > 0) schema.$defs = defs;
  return schema;
}

function mockFieldValue(field: SchemaFieldDef): unknown {
  if (field.mockRule?.trim()) {
    const rule = field.mockRule.trim();
    if (rule.includes("{{")) return interpolateTemplate(rule, []);
    if (rule === "@uuid") return resolveDynamicVar("$uuid") ?? "550e8400-e29b-41d4-a716-446655440000";
    if (rule === "@email") return resolveDynamicVar("$randomEmail") ?? "dev@example.test";
    if (rule === "@int") return Number(resolveDynamicVar("$randomInt") ?? 1001);
    if (rule === "@date") return resolveDynamicVar("$isoTimestamp") ?? new Date().toISOString();
    if (rule === "@bool") return true;
    if (rule === "@name") return "Ada Lovelace";
    if (rule === "@url") return "https://api.example.test/resource";
  }
  if (field.example !== undefined && field.example.trim() !== "") return parseExample(field);
  if (field.type === "boolean") return true;
  if (field.type === "integer") return field.name.toLowerCase().includes("age") ? 28 : 1001;
  if (field.type === "number") return 99.5;
  if (field.type === "object") {
    const obj: Record<string, unknown> = {};
    for (const ch of field.children ?? []) if (ch.name.trim()) obj[ch.name] = mockFieldValue(ch);
    return obj;
  }
  if (field.type === "array") {
    const first = field.children?.[0];
    return [first ? mockFieldValue(first) : `sample_${field.name || "item"}`];
  }
  const k = field.name.toLowerCase();
  if (/(uuid|guid|traceid)/.test(k)) return resolveDynamicVar("$uuid") ?? "550e8400-e29b-41d4-a716-446655440000";
  if (k.includes("email")) return "dev@example.test";
  if (/(url|href|avatar|link)/.test(k)) return "https://api.example.test/resource";
  if (/(createdat|updatedat|timestamp|date)/.test(k)) return new Date().toISOString();
  if (k.includes("name")) return "Ada Lovelace";
  if (k.includes("status")) return "active";
  return `sample_${field.name || "text"}`;
}

export function generateMockFromModel(
  model: SchemaModelDef,
  allModels: SchemaModelDef[] = []
): Record<string, unknown> {
  const resolved = resolveSchemaModel(model, allModels);
  const out: Record<string, unknown> = {};
  for (const f of resolved.fields) {
    if (f.name.trim()) out[f.name] = mockFieldValue(f);
  }
  return out;
}

function inferField(name: string, value: unknown): SchemaFieldDef {
  if (typeof value === "boolean") return { name, type: "boolean", required: true, example: String(value) };
  if (typeof value === "number") {
    return { name, type: Number.isInteger(value) ? "integer" : "number", required: true, example: String(value) };
  }
  if (typeof value === "string") return { name, type: "string", required: true, example: value };
  if (Array.isArray(value)) {
    const child = value.length > 0 ? [inferField("item", value[0])] : [];
    return { name, type: "array", required: true, children: child };
  }
  if (value !== null && typeof value === "object") {
    const children = Object.entries(value as Record<string, unknown>).map(([k, v]) => inferField(k, v));
    return { name, type: "object", required: true, children };
  }
  return { name, type: "string", required: false };
}

export function reverseModelFromJson(name: string, sample: unknown): SchemaModelDef {
  const parsed: unknown = typeof sample === "string" ? JSON.parse(sample) : sample;
  const sourceObj = Array.isArray(parsed)
    ? (parsed[0] && typeof parsed[0] === "object" ? (parsed[0] as Record<string, unknown>) : {})
    : (parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {});
  const fields = Object.entries(sourceObj).map(([k, v]) => inferField(k, v));
  return {
    id: `model-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || "UntitledModel",
    description: `Inferred from sample payload (${fields.length} fields)`,
    fields,
    updatedAt: Date.now(),
  };
}

export function generateServerScaffold(
  model: SchemaModelDef,
  target: ServerScaffoldTarget,
  endpointPath = "/api/v1/resource",
  method = "POST",
  allModels: SchemaModelDef[] = []
): string {
  return buildServerScaffoldFromResolved(resolveSchemaModel(model, allModels), target, endpointPath, method);
}
