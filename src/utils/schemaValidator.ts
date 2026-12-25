import type { SchemaValidationIssue } from "../types/protocols";

type JsonObj = Record<string, unknown>;
const MAX_DEPTH = 32;

function isPlainObject(v: unknown): v is JsonObj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function formatPropPath(base: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, idx) => deepEqual(v, b[idx]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length &&
      ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function getJsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesSchemaType(value: unknown, expected: string): boolean {
  if (expected === "null") return value === null;
  if (expected === "array") return Array.isArray(value);
  if (expected === "object") return isPlainObject(value);
  if (expected === "integer") return typeof value === "number" && Number.isInteger(value);
  if (expected === "number") return typeof value === "number" && Number.isFinite(value);
  if (expected === "string" || expected === "boolean") return typeof value === expected;
  return true;
}

function resolveExternalModel(ref: string): JsonObj | null {
  const m = /^#\/schemas\/(.+)$/.exec(ref);
  if (!m) return null;
  const target = decodeURIComponent(m[1]!).trim().toLowerCase();
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem("apiforge.schemas.v1") : null;
    if (!raw) return null;
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return null;
    for (const item of list) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === "string" ? rec.name.trim().toLowerCase() : "";
        const id = typeof rec.id === "string" ? rec.id.trim().toLowerCase() : "";
        if ((name === target || id === target) && typeof rec.schema === "string") {
          const parsed: unknown = JSON.parse(rec.schema);
          if (isPlainObject(parsed)) return parsed;
        }
      }
    }
  } catch { /* ignore */ }
  return null;
}

function resolveRef(root: JsonObj, ref: string): JsonObj | null {
  if (!ref.startsWith("#/")) return null;
  let cur: unknown = root;
  let found = true;
  for (const rawPart of ref.slice(2).split("/")) {
    const part = rawPart.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isPlainObject(cur) || !(part in cur)) { found = false; break; }
    cur = cur[part];
  }
  if (found && isPlainObject(cur)) return cur;
  return resolveExternalModel(ref);
}

function validateNode(
  data: unknown,
  schema: JsonObj,
  root: JsonObj,
  path: string,
  issues: SchemaValidationIssue[],
  depth: number
): void {
  if (depth > MAX_DEPTH) return;
  if (typeof schema.$ref === "string") {
    const resolved = resolveRef(root, schema.$ref);
    if (!resolved) issues.push({ path, message: `unresolved $ref "${schema.$ref}"` });
    else validateNode(data, resolved, root, path, issues, depth + 1);
    return;
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      if (isPlainObject(sub)) validateNode(data, sub, root, path, issues, depth + 1);
    }
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const ok = schema.anyOf.some((sub) => {
      if (!isPlainObject(sub)) return false;
      const probe: SchemaValidationIssue[] = [];
      validateNode(data, sub, root, path, probe, depth + 1);
      return probe.length === 0;
    });
    if (!ok) issues.push({ path, message: "value does not match any schema in anyOf" });
  }
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type)
      ? schema.type.filter((t): t is string => typeof t === "string")
      : typeof schema.type === "string" ? [schema.type] : [];
    if (allowed.length > 0 && !allowed.some((t) => matchesSchemaType(data, t))) {
      issues.push({ path, message: `expected ${allowed.join(" | ")}, got ${getJsonType(data)}` });
      return;
    }
  }
  if ("const" in schema && !deepEqual(data, schema.const)) {
    issues.push({ path, message: `expected constant ${JSON.stringify(schema.const)}` });
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => deepEqual(data, item))) {
    issues.push({ path, message: `value must be one of ${JSON.stringify(schema.enum)}` });
  }
  if (typeof data === "string") {
    if (typeof schema.minLength === "number" && data.length < schema.minLength) {
      issues.push({ path, message: `length ${data.length} < minLength ${schema.minLength}` });
    }
    if (typeof schema.maxLength === "number" && data.length > schema.maxLength) {
      issues.push({ path, message: `length ${data.length} > maxLength ${schema.maxLength}` });
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(data)) {
          issues.push({ path, message: `string does not match pattern /${schema.pattern}/` });
        }
      } catch {
        issues.push({ path, message: `invalid schema regex pattern "${schema.pattern}"` });
      }
    }
    if (typeof schema.format === "string") {
      const fmt = schema.format;
      const detected = detectStringFormat(data);
      const validFmt =
        (fmt === "email" && detected === "email") ||
        (fmt === "uuid" && detected === "uuid") ||
        (fmt === "date" && detected === "date") ||
        (fmt === "date-time" && detected === "date-time") ||
        ((fmt === "uri" || fmt === "url") && /^https?:\/\/\S+$/i.test(data)) ||
        (fmt === "ipv4" && /^(\d{1,3}\.){3}\d{1,3}$/.test(data)) ||
        !["email", "uuid", "date", "date-time", "uri", "url", "ipv4"].includes(fmt);
      if (!validFmt) {
        issues.push({ path, message: `string does not match format "${fmt}"` });
      }
    }
  }
  if (typeof data === "number") {
    if (typeof schema.minimum === "number" && data < schema.minimum) {
      issues.push({ path, message: `value ${data} < minimum ${schema.minimum}` });
    }
    if (typeof schema.maximum === "number" && data > schema.maximum) {
      issues.push({ path, message: `value ${data} > maximum ${schema.maximum}` });
    }
    if (typeof schema.exclusiveMinimum === "number" && data <= schema.exclusiveMinimum) {
      issues.push({ path, message: `value ${data} <= exclusiveMinimum ${schema.exclusiveMinimum}` });
    }
    if (typeof schema.exclusiveMaximum === "number" && data >= schema.exclusiveMaximum) {
      issues.push({ path, message: `value ${data} >= exclusiveMaximum ${schema.exclusiveMaximum}` });
    }
  }
  if (Array.isArray(data)) {
    if (typeof schema.minItems === "number" && data.length < schema.minItems) {
      issues.push({ path, message: `array length ${data.length} < minItems ${schema.minItems}` });
    }
    if (typeof schema.maxItems === "number" && data.length > schema.maxItems) {
      issues.push({ path, message: `array length ${data.length} > maxItems ${schema.maxItems}` });
    }
    if (isPlainObject(schema.items)) {
      for (let i = 0; i < data.length; i++) {
        validateNode(data[i], schema.items, root, `${path}[${i}]`, issues, depth + 1);
      }
    } else if (Array.isArray(schema.items)) {
      for (let i = 0; i < Math.min(data.length, schema.items.length); i++) {
        const sub = schema.items[i];
        if (isPlainObject(sub)) validateNode(data[i], sub, root, `${path}[${i}]`, issues, depth + 1);
      }
    }
  }
  if (isPlainObject(data)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && !(reqKey in data)) {
          issues.push({ path: formatPropPath(path, reqKey), message: "missing required property" });
        }
      }
    }
    const props = isPlainObject(schema.properties) ? schema.properties : null;
    for (const [k, v] of Object.entries(data)) {
      const propPath = formatPropPath(path, k);
      if (props && k in props) {
        const ps = props[k];
        if (isPlainObject(ps)) validateNode(v, ps, root, propPath, issues, depth + 1);
      } else if (schema.additionalProperties === false) {
        issues.push({ path: propPath, message: "additional property is not allowed" });
      } else if (isPlainObject(schema.additionalProperties)) {
        validateNode(v, schema.additionalProperties, root, propPath, issues, depth + 1);
      }
    }
  }
}

export function validateJsonAgainstSchema(
  data: unknown,
  schema: Record<string, unknown>
): SchemaValidationIssue[] {
  const issues: SchemaValidationIssue[] = [];
  validateNode(data, schema, schema, "$", issues, 0);
  return issues;
}

function detectStringFormat(val: string): string | undefined {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(val)) return "uuid";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(val)) return "date-time";
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) return "date";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) return "email";
  if (/^https?:\/\/\S+$/i.test(val)) return "uri";
  return undefined;
}

function inferNode(value: unknown): JsonObj {
  if (value === null) return { type: "null" };
  if (typeof value === "boolean") return { type: "boolean" };
  if (typeof value === "number") return { type: Number.isInteger(value) ? "integer" : "number" };
  if (typeof value === "string") {
    const format = detectStringFormat(value);
    return format ? { type: "string", format } : { type: "string" };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return { type: "array", items: {} };
    if (value.every(isPlainObject)) {
      const props: JsonObj = {};
      const counts = new Map<string, number>();
      for (const obj of value) {
        for (const [k, v] of Object.entries(obj)) {
          counts.set(k, (counts.get(k) ?? 0) + 1);
          if (!(k in props) || v !== null) props[k] = inferNode(v);
        }
      }
      const required = Array.from(counts.entries()).filter(([, c]) => c === value.length).map(([k]) => k);
      return { type: "array", items: { type: "object", properties: props, ...(required.length ? { required } : {}) } };
    }
    return { type: "array", items: inferNode(value[0]) };
  }
  if (isPlainObject(value)) {
    const properties: JsonObj = {};
    const required: string[] = [];
    for (const [k, v] of Object.entries(value)) {
      properties[k] = inferNode(v);
      if (v !== null && v !== undefined) required.push(k);
    }
    return { type: "object", properties, ...(required.length ? { required } : {}) };
  }
  return {};
}

export function inferSchemaFromJson(rawJson: string): string {
  const parsed: unknown = JSON.parse(rawJson);
  return JSON.stringify(
    { $schema: "https://json-schema.org/draft/2020-12/schema", ...inferNode(parsed) },
    null,
    2
  );
}

function mockString(schema: JsonObj, key: string): string {
  const format = typeof schema.format === "string" ? schema.format : "";
  const k = key.toLowerCase();
  if (format === "uuid" || /(uuid|guid|traceid)/.test(k)) return "550e8400-e29b-41d4-a716-446655440000";
  if (format === "email" || k.includes("email")) return "dev@example.test";
  if (format === "uri" || format === "url" || /(url|href|avatar|link)/.test(k)) return "https://api.example.test/resource";
  if (format === "date-time" || /(createdat|updatedat|timestamp)/.test(k)) return new Date().toISOString();
  if (format === "date") return new Date().toISOString().slice(0, 10);
  if (format === "ipv4") return "127.0.0.1";
  let base = k.includes("name") ? "Ada Lovelace" : k.includes("status") ? "active" : k.includes("id") ? "id_1001" : `sample_${key || "text"}`;
  if (typeof schema.minLength === "number" && base.length < schema.minLength) base = base.padEnd(schema.minLength, "x");
  if (typeof schema.maxLength === "number" && base.length > schema.maxLength) base = base.slice(0, Math.max(0, schema.maxLength));
  return base;
}

function mockNode(schema: JsonObj, root: JsonObj, key: string, depth: number): unknown {
  if (depth > 16) return null;
  if (typeof schema.$ref === "string") {
    const resolved = resolveRef(root, schema.$ref);
    return resolved ? mockNode(resolved, root, key, depth + 1) : null;
  }
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];
  if ("default" in schema) return schema.default;
  if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[0];

  const rawType = Array.isArray(schema.type)
    ? schema.type.find((t): t is string => typeof t === "string" && t !== "null") ?? "null"
    : typeof schema.type === "string"
      ? schema.type
      : isPlainObject(schema.properties) ? "object" : isPlainObject(schema.items) ? "array" : "string";

  if (rawType === "null") return null;
  if (rawType === "boolean") return true;
  if (rawType === "integer" || rawType === "number") {
    const min = typeof schema.minimum === "number" ? schema.minimum : 1;
    const max = typeof schema.maximum === "number" ? schema.maximum : min + 99;
    const val = min <= max ? Math.min(max, Math.max(min, min + 1)) : min;
    return rawType === "integer" ? Math.round(val) : Number((val + 0.5).toFixed(2));
  }
  if (rawType === "string") return mockString(schema, key);
  if (rawType === "array") {
    const count = Math.min(3, Math.max(1, typeof schema.minItems === "number" ? schema.minItems : 1));
    const itemSchema = isPlainObject(schema.items) ? schema.items : { type: "string" };
    return Array.from({ length: count }, () => mockNode(itemSchema, root, key, depth + 1));
  }
  if (rawType === "object") {
    const out: JsonObj = {};
    const props = isPlainObject(schema.properties) ? schema.properties : {};
    for (const [k, v] of Object.entries(props)) {
      if (isPlainObject(v)) out[k] = mockNode(v, root, k, depth + 1);
    }
    return out;
  }
  return null;
}

export function generateMockFromSchema(schemaJson: string): string {
  const parsed: unknown = JSON.parse(schemaJson);
  if (!isPlainObject(parsed)) throw new Error("Schema must be a JSON object");
  return JSON.stringify(mockNode(parsed, parsed, "root", 0), null, 2);
}
