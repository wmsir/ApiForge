export type TypeGenTarget = "typescript" | "go" | "rust" | "json-schema";

export const TYPE_GEN_TARGETS: { id: TypeGenTarget; label: string; ext: string }[] = [
  { id: "typescript", label: "TypeScript", ext: "ts" },
  { id: "go", label: "Go struct", ext: "go" },
  { id: "rust", label: "Rust struct", ext: "rs" },
  { id: "json-schema", label: "JSON Schema", ext: "json" },
];

function toPascal(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9]+/g, " ").trim();
  if (!cleaned) return "Item";
  const out = cleaned
    .split(/\s+/)
    .map((w) => (w[0] ? w[0].toUpperCase() + w.slice(1) : ""))
    .join("");
  return /^\d/.test(out) ? `T${out}` : out;
}

function toSnake(raw: string): string {
  const s = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  const base = s || "field";
  const kw = new Set(["type", "match", "ref", "mod", "fn", "in", "as", "use", "pub", "self", "loop", "move"]);
  return kw.has(base) ? `r#${base}` : /^\d/.test(base) ? `f_${base}` : base;
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function uniqueTypeName(base: string, used: Set<string>): string {
  let name = toPascal(base);
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  let idx = 2;
  while (used.has(`${name}${idx}`)) idx += 1;
  const candidate = `${name}${idx}`;
  used.add(candidate);
  return candidate;
}

function genTypeScript(value: unknown, rootName: string): string {
  const defs: string[] = [];
  const used = new Set<string>();

  const infer = (v: unknown, hint: string): string => {
    if (v === null) return "null";
    if (typeof v === "string") return "string";
    if (typeof v === "number") return "number";
    if (typeof v === "boolean") return "boolean";
    if (Array.isArray(v)) {
      if (v.length === 0) return "unknown[]";
      const types = Array.from(new Set(v.slice(0, 20).map((item) => infer(item, `${hint}Item`))));
      const inner = types.length === 1 ? types[0]! : `(${types.join(" | ")})`;
      return `${inner}[]`;
    }
    if (isPlainObj(v)) {
      const name = uniqueTypeName(hint, used);
      const lines = [`export interface ${name} {`];
      for (const [k, val] of Object.entries(v)) {
        const prop = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
        lines.push(`  ${prop}: ${infer(val, k)};`);
      }
      lines.push("}");
      defs.push(lines.join("\n"));
      return name;
    }
    return "unknown";
  };

  const rootType = infer(value, rootName);
  if (defs.length === 0) return `export type ${toPascal(rootName)} = ${rootType};`;
  return defs.reverse().join("\n\n");
}

function genGo(value: unknown, rootName: string): string {
  const defs: string[] = [];
  const used = new Set<string>();

  const infer = (v: unknown, hint: string): string => {
    if (v === null) return "any";
    if (typeof v === "string") return "string";
    if (typeof v === "boolean") return "bool";
    if (typeof v === "number") return Number.isInteger(v) ? "int64" : "float64";
    if (Array.isArray(v)) {
      if (v.length === 0) return "[]any";
      return `[]${infer(v[0], `${hint}Item`)}`;
    }
    if (isPlainObj(v)) {
      const name = uniqueTypeName(hint, used);
      const lines = [`type ${name} struct {`];
      for (const [k, val] of Object.entries(v)) {
        lines.push(`\t${toPascal(k)} ${infer(val, k)} \`json:"${k}"\``);
      }
      lines.push("}");
      defs.push(lines.join("\n"));
      return name;
    }
    return "any";
  };

  const rootType = infer(value, rootName);
  if (defs.length === 0) return `type ${toPascal(rootName)} ${rootType}`;
  return defs.reverse().join("\n\n");
}

function genRust(value: unknown, rootName: string): string {
  const defs: string[] = [];
  const used = new Set<string>();

  const infer = (v: unknown, hint: string): string => {
    if (v === null) return "Option<serde_json::Value>";
    if (typeof v === "string") return "String";
    if (typeof v === "boolean") return "bool";
    if (typeof v === "number") return Number.isInteger(v) ? "i64" : "f64";
    if (Array.isArray(v)) {
      if (v.length === 0) return "Vec<serde_json::Value>";
      return `Vec<${infer(v[0], `${hint}Item`)}>`;
    }
    if (isPlainObj(v)) {
      const name = uniqueTypeName(hint, used);
      const lines = [
        "#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]",
        `pub struct ${name} {`,
      ];
      for (const [k, val] of Object.entries(v)) {
        const field = toSnake(k);
        if (field.replace(/^r#/, "") !== k) {
          lines.push(`    #[serde(rename = ${JSON.stringify(k)})]`);
        }
        lines.push(`    pub ${field}: ${infer(val, k)},`);
      }
      lines.push("}");
      defs.push(lines.join("\n"));
      return name;
    }
    return "serde_json::Value";
  };

  const rootType = infer(value, rootName);
  if (defs.length === 0) return `pub type ${toPascal(rootName)} = ${rootType};`;
  return defs.reverse().join("\n\n");
}

function inferJsonSchema(value: unknown): Record<string, unknown> {
  if (value === null) return { type: "null" };
  if (typeof value === "string") return { type: "string" };
  if (typeof value === "boolean") return { type: "boolean" };
  if (typeof value === "number") return { type: Number.isInteger(value) ? "integer" : "number" };
  if (Array.isArray(value)) {
    return {
      type: "array",
      items: value.length > 0 ? inferJsonSchema(value[0]) : {},
    };
  }
  if (isPlainObj(value)) {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [k, v] of Object.entries(value)) {
      properties[k] = inferJsonSchema(v);
      if (v !== null && v !== undefined) required.push(k);
    }
    return { type: "object", properties, required };
  }
  return {};
}

export function generateTypesFromJson(
  rawJson: string,
  target: TypeGenTarget,
  rootName = "ApiResponse"
): { ok: true; code: string } | { ok: false; error: string } {
  const trimmed = rawJson.trim();
  if (!trimmed) return { ok: false, error: "Empty JSON input" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid JSON" };
  }
  if (target === "typescript") return { ok: true, code: genTypeScript(parsed, rootName) };
  if (target === "go") return { ok: true, code: genGo(parsed, rootName) };
  if (target === "rust") return { ok: true, code: genRust(parsed, rootName) };
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: toPascal(rootName),
    ...inferJsonSchema(parsed),
  };
  return { ok: true, code: JSON.stringify(schema, null, 2) };
}
