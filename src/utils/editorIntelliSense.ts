import type { IntelliSenseSuggestion } from "../types/v070";

export interface EditorIntelliSenseContext {
  envVars: Record<string, string>;
  mode: "url" | "json" | "script" | "sql" | "graphql";
  dbTables?: Record<string, string[]>;
  graphqlFields?: string[];
}

export interface HoverVarPreview {
  name: string;
  value: string;
  found: boolean;
}

const DYNAMIC_VARS: ReadonlyArray<{ name: string; detail: string; preview: () => string }> = [
  { name: "$uuid", detail: "Random UUID v4", preview: () => "550e8400-e29b-41d4-a716-446655440000" },
  { name: "$guid", detail: "Random GUID", preview: () => "550e8400-e29b-41d4-a716-446655440000" },
  { name: "$timestamp", detail: "Current Unix timestamp (sec)", preview: () => String(Math.floor(Date.now() / 1000)) },
  { name: "$isoTimestamp", detail: "Current ISO-8601 UTC time", preview: () => new Date().toISOString() },
  { name: "$randomInt", detail: "Random integer (0-1000)", preview: () => "42" },
  { name: "$randomEmail", detail: "Sample email address", preview: () => "qa.user@example.com" },
  { name: "$randomName", detail: "Sample full name", preview: () => "Alex Chen" },
  { name: "$randomBool", detail: "Random boolean", preview: () => "true" },
];

const SCRIPT_SNIPPETS: ReadonlyArray<IntelliSenseSuggestion> = [
  { label: "pm.environment.get", insertText: 'pm.environment.get("key")', kind: "method", detail: "Read environment variable" },
  { label: "pm.environment.set", insertText: 'pm.environment.set("key", "value")', kind: "method", detail: "Write environment variable" },
  { label: "pm.variables.get", insertText: 'pm.variables.get("key")', kind: "method", detail: "Read scoped variable" },
  { label: "pm.response.json()", insertText: "pm.response.json()", kind: "method", detail: "Parse response body as JSON" },
  { label: "pm.response.code", insertText: "pm.response.code", kind: "method", detail: "HTTP response status code" },
  { label: "pm.test", insertText: 'pm.test("status is 200", () => {\n  pm.expect(pm.response.code).to.eql(200);\n});', kind: "snippet", detail: "Define an assertion test" },
  { label: "pm.expect", insertText: "pm.expect(value).to.eql(expected)", kind: "method", detail: "Chai-style assertion" },
  { label: "pm.execution.setNextRequest", insertText: 'pm.execution.setNextRequest("NextRequest")', kind: "method", detail: "Jump to another request in runner" },
  { label: "CryptoJS.SHA256", insertText: 'CryptoJS.SHA256("payload").toString()', kind: "method", detail: "Compute SHA-256 digest" },
  { label: "CryptoJS.HmacSHA256", insertText: 'CryptoJS.HmacSHA256("payload", "secret").toString()', kind: "method", detail: "Compute HMAC-SHA256 signature" },
  { label: "CryptoJS.AES.encrypt", insertText: 'CryptoJS.AES.encrypt("text", "secret").toString()', kind: "method", detail: "Encrypt text with AES" },
];

const SQL_KEYWORDS: readonly string[] = [
  "SELECT", "FROM", "WHERE", "AND", "OR", "ORDER BY", "GROUP BY", "HAVING",
  "LIMIT", "OFFSET", "INNER JOIN", "LEFT JOIN", "INSERT INTO", "VALUES",
  "UPDATE", "SET", "DELETE FROM", "CREATE TABLE", "DROP TABLE", "WITH",
  "DISTINCT", "COUNT", "SUM", "AVG", "MAX", "MIN", "IN", "LIKE", "IS NULL",
];

const GRAPHQL_KEYWORDS: readonly string[] = [
  "query", "mutation", "subscription", "fragment", "on", "__typename", "__schema", "input", "type",
];

const JSON_SUGGESTIONS: ReadonlyArray<IntelliSenseSuggestion> = [
  { label: "true", insertText: "true", kind: "keyword", detail: "Boolean true" },
  { label: "false", insertText: "false", kind: "keyword", detail: "Boolean false" },
  { label: "null", insertText: "null", kind: "keyword", detail: "Null value" },
  { label: '"id"', insertText: '"id": "{{$uuid}}"', kind: "snippet", detail: "UUID field" },
  { label: '"timestamp"', insertText: '"timestamp": "{{$isoTimestamp}}"', kind: "snippet", detail: "ISO timestamp field" },
];

function extractWordPrefix(text: string): string {
  const m = text.match(/([a-zA-Z0-9_$.-]+)$/);
  return m?.[1] ?? "";
}

function suggestTemplateVars(prefix: string, envVars: Record<string, string>): IntelliSenseSuggestion[] {
  const low = prefix.toLowerCase();
  const out: IntelliSenseSuggestion[] = [];
  for (const [name, value] of Object.entries(envVars)) {
    if (!low || name.toLowerCase().includes(low)) {
      out.push({
        label: `{{${name}}}`,
        insertText: `${name}}}`,
        kind: "variable",
        detail: value.length > 48 ? `${value.slice(0, 48)}...` : value,
        documentation: `Environment variable "${name}"`,
      });
    }
  }
  for (const dyn of DYNAMIC_VARS) {
    if (!low || dyn.name.toLowerCase().includes(low)) {
      out.push({
        label: `{{${dyn.name}}}`,
        insertText: `${dyn.name}}}`,
        kind: "dynamic",
        detail: dyn.detail,
        documentation: `Example: ${dyn.preview()}`,
      });
    }
  }
  return out;
}

function suggestSql(before: string, prefix: string, dbTables?: Record<string, string[]>): IntelliSenseSuggestion[] {
  const out: IntelliSenseSuggestion[] = [];
  const low = prefix.toLowerCase();
  const dotMatch = before.match(/([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z0-9_]*)$/);
  if (dotMatch && dbTables) {
    const tbl = dotMatch[1]!;
    const colPrefix = (dotMatch[2] ?? "").toLowerCase();
    const cols = dbTables[tbl] ?? [];
    for (const col of cols) {
      if (!colPrefix || col.toLowerCase().startsWith(colPrefix)) {
        out.push({ label: col, insertText: col, kind: "column", detail: `${tbl}.${col}` });
      }
    }
    return out;
  }
  if (dbTables) {
    for (const [table, cols] of Object.entries(dbTables)) {
      if (!low || table.toLowerCase().includes(low)) {
        out.push({ label: table, insertText: table, kind: "table", detail: `Table (${cols.length} cols)` });
      }
      for (const col of cols) {
        if (low && col.toLowerCase().startsWith(low)) {
          out.push({ label: col, insertText: col, kind: "column", detail: `Column of ${table}` });
        }
      }
    }
  }
  for (const kw of SQL_KEYWORDS) {
    if (!low || kw.toLowerCase().startsWith(low)) {
      out.push({ label: kw, insertText: kw, kind: "keyword", detail: "SQL keyword" });
    }
  }
  return out;
}

export function getEditorSuggestions(
  input: string,
  cursor: number,
  ctx: EditorIntelliSenseContext
): IntelliSenseSuggestion[] {
  const safeCursor = Math.max(0, Math.min(cursor, input.length));
  const before = input.slice(0, safeCursor);

  const openBraceIdx = before.lastIndexOf("{{");
  const closeBraceIdx = before.lastIndexOf("}}");
  if (openBraceIdx > closeBraceIdx) {
    const varPrefix = before.slice(openBraceIdx + 2).trim();
    return suggestTemplateVars(varPrefix, ctx.envVars);
  }

  const prefix = extractWordPrefix(before);
  const low = prefix.toLowerCase();

  if (ctx.mode === "url") {
    const urlItems: IntelliSenseSuggestion[] = [
      { label: "https://", insertText: "https://", kind: "snippet", detail: "HTTPS scheme" },
      { label: "http://127.0.0.1:", insertText: "http://127.0.0.1:", kind: "snippet", detail: "Localhost endpoint" },
      ...Object.entries(ctx.envVars).map(([name, val]): IntelliSenseSuggestion => ({
        label: `{{${name}}}`,
        insertText: `{{${name}}}`,
        kind: "variable",
        detail: val,
      })),
    ];
    return urlItems.filter((item) => !low || item.label.toLowerCase().includes(low));
  }

  if (ctx.mode === "json") {
    const items: IntelliSenseSuggestion[] = [
      ...JSON_SUGGESTIONS,
      ...Object.entries(ctx.envVars).map(([name, val]): IntelliSenseSuggestion => ({
        label: `{{${name}}}`,
        insertText: `{{${name}}}`,
        kind: "variable",
        detail: val,
      })),
    ];
    return items.filter((item) => !low || item.label.toLowerCase().includes(low));
  }

  if (ctx.mode === "script") {
    return SCRIPT_SNIPPETS.filter((item) => !low || item.label.toLowerCase().includes(low));
  }

  if (ctx.mode === "sql") {
    return suggestSql(before, prefix, ctx.dbTables);
  }

  if (ctx.mode === "graphql") {
    const out: IntelliSenseSuggestion[] = [];
    for (const field of ctx.graphqlFields ?? []) {
      if (!low || field.toLowerCase().includes(low)) {
        out.push({ label: field, insertText: field, kind: "graphql", detail: "Schema field" });
      }
    }
    for (const kw of GRAPHQL_KEYWORDS) {
      if (!low || kw.toLowerCase().startsWith(low)) {
        out.push({ label: kw, insertText: kw, kind: "keyword", detail: "GraphQL keyword" });
      }
    }
    return out;
  }

  return [];
}

export function resolveHoverVarPreview(
  text: string,
  cursor: number,
  envVars: Record<string, string>
): HoverVarPreview | null {
  if (!text || cursor < 0 || cursor > text.length) return null;
  const regex = /\{\{\s*([^}\s]+)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (cursor >= start && cursor <= end) {
      const name = match[1] ?? "";
      if (Object.prototype.hasOwnProperty.call(envVars, name)) {
        return { name, value: envVars[name] ?? "", found: true };
      }
      const dyn = DYNAMIC_VARS.find((d) => d.name === name);
      if (dyn) {
        return { name, value: dyn.preview(), found: true };
      }
      return { name, value: "", found: false };
    }
  }
  return null;
}
