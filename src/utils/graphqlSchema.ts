export const INTROSPECTION_QUERY = `query IntrospectionQuery {
  __schema {
    queryType { name }
    mutationType { name }
    types {
      kind
      name
      description
      fields(includeDeprecated: false) {
        name
        description
        args {
          name
          type { kind name ofType { kind name ofType { kind name } } }
        }
        type { kind name ofType { kind name ofType { kind name } } }
      }
    }
  }
}`;

export interface GraphqlArgInfo {
  name: string;
  typeName: string;
}

export interface GraphqlFieldInfo {
  name: string;
  description: string;
  returnType: string;
  args: GraphqlArgInfo[];
}

export interface GraphqlSchemaSummary {
  queryTypeName: string | null;
  mutationTypeName: string | null;
  queries: GraphqlFieldInfo[];
  mutations: GraphqlFieldInfo[];
  objectTypes: { name: string; fieldCount: number; description: string }[];
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function formatGqlType(raw: unknown): string {
  const obj = asObj(raw);
  if (!obj) return "Unknown";
  const kind = String(obj.kind ?? "");
  const name = typeof obj.name === "string" ? obj.name : "";
  if (kind === "NON_NULL") return `${formatGqlType(obj.ofType)}!`;
  if (kind === "LIST") return `[${formatGqlType(obj.ofType)}]`;
  return name || "Unknown";
}

function parseFields(rawFields: unknown): GraphqlFieldInfo[] {
  if (!Array.isArray(rawFields)) return [];
  const out: GraphqlFieldInfo[] = [];
  for (const item of rawFields) {
    const f = asObj(item);
    if (!f || typeof f.name !== "string") continue;
    const args: GraphqlArgInfo[] = Array.isArray(f.args)
      ? f.args
          .map((a) => asObj(a))
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a.name === "string"))
          .map((a) => ({ name: String(a.name), typeName: formatGqlType(a.type) }))
      : [];
    out.push({
      name: f.name,
      description: typeof f.description === "string" ? f.description : "",
      returnType: formatGqlType(f.type),
      args,
    });
  }
  return out;
}

export function parseIntrospectionResponse(rawBody: string): GraphqlSchemaSummary | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const root = asObj(parsed);
  const data = asObj(root?.data);
  const schema = asObj(data?.__schema) ?? asObj(root?.__schema);
  if (!schema || !Array.isArray(schema.types)) return null;

  const queryTypeName =
    typeof asObj(schema.queryType)?.name === "string"
      ? String(asObj(schema.queryType)?.name)
      : null;
  const mutationTypeName =
    typeof asObj(schema.mutationType)?.name === "string"
      ? String(asObj(schema.mutationType)?.name)
      : null;

  let queries: GraphqlFieldInfo[] = [];
  let mutations: GraphqlFieldInfo[] = [];
  const objectTypes: { name: string; fieldCount: number; description: string }[] = [];

  for (const rawType of schema.types) {
    const t = asObj(rawType);
    if (!t || typeof t.name !== "string") continue;
    if (t.name.startsWith("__")) continue;
    if (t.name === queryTypeName) {
      queries = parseFields(t.fields);
    } else if (t.name === mutationTypeName) {
      mutations = parseFields(t.fields);
    } else if (t.kind === "OBJECT" || t.kind === "INPUT_OBJECT" || t.kind === "ENUM") {
      objectTypes.push({
        name: t.name,
        fieldCount: Array.isArray(t.fields) ? t.fields.length : 0,
        description: typeof t.description === "string" ? t.description : "",
      });
    }
  }

  return { queryTypeName, mutationTypeName, queries, mutations, objectTypes };
}

export function buildGraphqlOperationStub(
  op: "query" | "mutation",
  field: GraphqlFieldInfo
): { query: string; variables: string } {
  const opName = `${op === "query" ? "Get" : "Run"}${field.name.charAt(0).toUpperCase()}${field.name.slice(1)}`;
  const varDecls = field.args.map((a) => `$${a.name}: ${a.typeName}`).join(", ");
  const argPass = field.args.map((a) => `${a.name}: $${a.name}`).join(", ");
  const header = varDecls ? `${op} ${opName}(${varDecls})` : `${op} ${opName}`;
  const call = argPass ? `${field.name}(${argPass})` : field.name;
  const isScalar = /^(String|Int|Float|Boolean|ID)!?$/.test(field.returnType.replace(/[[\]!]/g, ""));
  const body = isScalar ? `  ${call}` : `  ${call} {\n    __typename\n  }`;
  const varsObj: Record<string, string> = {};
  for (const a of field.args) varsObj[a.name] = "";
  return {
    query: `${header} {\n${body}\n}`,
    variables: JSON.stringify(varsObj, null, 2),
  };
}
