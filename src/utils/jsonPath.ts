export interface JsonPathResult {
  ok: boolean;
  matches: unknown[];
  formatted: string;
  error?: string;
}

type PathToken =
  | { kind: "key"; key: string }
  | { kind: "index"; index: number }
  | { kind: "wildcard" }
  | { kind: "recursive"; key: string };

function parseBracket(
  expr: string,
  start: number,
  recursive: boolean
): { token: PathToken; nextIndex: number } {
  let i = start + 1;
  while (i < expr.length && /\s/.test(expr[i] ?? "")) i++;
  if (i >= expr.length) {
    throw new Error("Unclosed '[' in JSONPath");
  }
  if (expr[i] === "*") {
    i++;
    while (i < expr.length && /\s/.test(expr[i] ?? "")) i++;
    if (expr[i] !== "]") throw new Error("Expected ']' after '*'");
    return { token: { kind: "wildcard" }, nextIndex: i + 1 };
  }
  if (expr[i] === "'" || expr[i] === '"') {
    const quote = expr[i];
    i++;
    let key = "";
    let closed = false;
    while (i < expr.length) {
      if (expr[i] === "\\" && i + 1 < expr.length) {
        key += expr[i + 1];
        i += 2;
        continue;
      }
      if (expr[i] === quote) {
        i++;
        closed = true;
        break;
      }
      key += expr[i];
      i++;
    }
    if (!closed) throw new Error("Unclosed quote in JSONPath");
    while (i < expr.length && /\s/.test(expr[i] ?? "")) i++;
    if (expr[i] !== "]") throw new Error("Expected ']' after quoted key");
    return {
      token: recursive ? { kind: "recursive", key } : { kind: "key", key },
      nextIndex: i + 1,
    };
  }

  const closeIdx = expr.indexOf("]", i);
  if (closeIdx < 0) throw new Error("Unclosed '[' in JSONPath");
  const rawIdx = expr.slice(i, closeIdx).trim();
  if (!/^-?\d+$/.test(rawIdx)) {
    throw new Error(`Invalid array index: ${rawIdx}`);
  }
  return { token: { kind: "index", index: Number(rawIdx) }, nextIndex: closeIdx + 1 };
}

function tokenizeJsonPath(expr: string): PathToken[] {
  const trimmed = expr.trim();
  if (!trimmed) return [];
  let i = trimmed[0] === "$" ? 1 : 0;
  const tokens: PathToken[] = [];

  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === ".") {
      const recursive = trimmed[i + 1] === ".";
      i += recursive ? 2 : 1;
      if (i >= trimmed.length) throw new Error("Trailing dot in JSONPath");
      if (trimmed[i] === "*") {
        tokens.push({ kind: "wildcard" });
        i++;
      } else if (trimmed[i] === "[") {
        const parsed = parseBracket(trimmed, i, recursive);
        tokens.push(parsed.token);
        i = parsed.nextIndex;
      } else {
        const start = i;
        while (i < trimmed.length && trimmed[i] !== "." && trimmed[i] !== "[") i++;
        const seg = trimmed.slice(start, i);
        if (!seg) throw new Error("Empty segment in JSONPath");
        if (recursive) {
          tokens.push({ kind: "recursive", key: seg });
        } else if (/^-?\d+$/.test(seg)) {
          tokens.push({ kind: "index", index: Number(seg) });
        } else {
          tokens.push({ kind: "key", key: seg });
        }
      }
    } else if (ch === "[") {
      const parsed = parseBracket(trimmed, i, false);
      tokens.push(parsed.token);
      i = parsed.nextIndex;
    } else {
      const start = i;
      while (i < trimmed.length && trimmed[i] !== "." && trimmed[i] !== "[") i++;
      const seg = trimmed.slice(start, i);
      if (/^-?\d+$/.test(seg)) {
        tokens.push({ kind: "index", index: Number(seg) });
      } else {
        tokens.push({ kind: "key", key: seg });
      }
    }
  }
  return tokens;
}

const MAX_JSONPATH_VISITS = 50_000;
const MAX_JSONPATH_MATCHES = 10_000;

interface EvalBudget {
  visits: number;
  capped: boolean;
}

function collectRecursive(node: unknown, key: string, out: unknown[], budget: EvalBudget): void {
  if (budget.capped) return;
  budget.visits += 1;
  if (budget.visits > MAX_JSONPATH_VISITS || out.length >= MAX_JSONPATH_MATCHES) {
    budget.capped = true;
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectRecursive(item, key, out, budget);
      if (budget.capped) return;
    }
    return;
  }
  if (node !== null && typeof node === "object") {
    const rec = node as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(rec, key)) {
      if (out.length >= MAX_JSONPATH_MATCHES) {
        budget.capped = true;
        return;
      }
      out.push(rec[key]);
    }
    for (const val of Object.values(rec)) {
      collectRecursive(val, key, out, budget);
      if (budget.capped) return;
    }
  }
}

export function evaluateJsonPath(data: unknown, expr: string): JsonPathResult {
  const trimmed = expr.trim();
  if (!trimmed) {
    return { ok: true, matches: [data], formatted: JSON.stringify(data, null, 2) };
  }
  let tokens: PathToken[];
  try {
    tokens = tokenizeJsonPath(trimmed);
  } catch (err: unknown) {
    return {
      ok: false,
      matches: [],
      formatted: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const budget: EvalBudget = { visits: 0, capped: false };
  let current: unknown[] = [data];
  for (const tok of tokens) {
    const next: unknown[] = [];
    for (const node of current) {
      budget.visits += 1;
      if (budget.visits > MAX_JSONPATH_VISITS || next.length >= MAX_JSONPATH_MATCHES) {
        budget.capped = true;
        break;
      }
      if (tok.kind === "key") {
        if (node !== null && typeof node === "object" && !Array.isArray(node)) {
          const rec = node as Record<string, unknown>;
          if (Object.prototype.hasOwnProperty.call(rec, tok.key)) {
            next.push(rec[tok.key]);
          }
        }
      } else if (tok.kind === "index") {
        if (Array.isArray(node)) {
          const idx = tok.index < 0 ? node.length + tok.index : tok.index;
          if (idx >= 0 && idx < node.length) next.push(node[idx]);
        } else if (node !== null && typeof node === "object") {
          const rec = node as Record<string, unknown>;
          const key = String(tok.index);
          if (Object.prototype.hasOwnProperty.call(rec, key)) next.push(rec[key]);
        }
      } else if (tok.kind === "wildcard") {
        const items = Array.isArray(node)
          ? node
          : node !== null && typeof node === "object"
            ? Object.values(node as Record<string, unknown>)
            : [];
        for (const item of items) {
          if (next.length >= MAX_JSONPATH_MATCHES) {
            budget.capped = true;
            break;
          }
          next.push(item);
        }
      } else if (tok.kind === "recursive") {
        collectRecursive(node, tok.key, next, budget);
      }
      if (budget.capped) break;
    }
    if (budget.capped) {
      return {
        ok: false,
        matches: next.slice(0, MAX_JSONPATH_MATCHES),
        formatted: "",
        error: "JSONPath evaluation limit exceeded",
      };
    }
    current = next;
    if (current.length === 0) break;
  }

  const formatted =
    current.length === 0
      ? "[]"
      : current.length === 1
        ? JSON.stringify(current[0], null, 2)
        : JSON.stringify(current, null, 2);

  return { ok: true, matches: current, formatted };
}

export function suggestVarNameFromPath(expr: string): string {
  const matches = expr.match(/[a-zA-Z_][a-zA-Z0-9_]*/g);
  const last = matches?.[matches.length - 1];
  return last ? last : "extracted_val";
}
