import type { DecodedJwtToken, ProtobufWireField } from "../types/v070";

export interface JsonPathFilterResult {
  matched: unknown;
  count: number;
  error?: string;
}

type FilterOp = "==" | "!=" | ">=" | "<=" | ">" | "<" | "exists";
type Token =
  | { kind: "key"; key: string }
  | { kind: "index"; index: number }
  | { kind: "wildcard" }
  | { kind: "recursive"; key: string }
  | { kind: "filter"; fieldPath: string[]; op: FilterOp; literal: unknown };

function parseLiteral(raw: string): unknown {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null") return null;
  const num = Number(s);
  return Number.isFinite(num) && s !== "" ? num : s;
}

function parseFilterExpr(body: string): Token {
  const m = body.trim().match(/^@\.([a-zA-Z0-9_.-]+)(?:\s*(==|!=|>=|<=|>|<)\s*(.+))?$/);
  if (!m) throw new Error(`Unsupported filter expression: ${body}`);
  return {
    kind: "filter",
    fieldPath: (m[1] ?? "").split(".").filter(Boolean),
    op: (m[2] as FilterOp | undefined) ?? "exists",
    literal: m[3] !== undefined ? parseLiteral(m[3]) : undefined,
  };
}

function tokenizePath(expr: string): Token[] {
  const s = expr.trim();
  if (!s) return [];
  let i = s[0] === "$" ? 1 : 0;
  const tokens: Token[] = [];
  while (i < s.length) {
    const ch = s[i];
    if (ch === ".") {
      const recursive = s[i + 1] === ".";
      i += recursive ? 2 : 1;
      if (i >= s.length) throw new Error("Trailing dot in JSONPath");
      if (s[i] === "*") {
        tokens.push({ kind: "wildcard" });
        i += 1;
      } else {
        const start = i;
        while (i < s.length && s[i] !== "." && s[i] !== "[") i += 1;
        const seg = s.slice(start, i);
        if (!seg) throw new Error("Empty segment in JSONPath");
        tokens.push(recursive ? { kind: "recursive", key: seg } : { kind: "key", key: seg });
      }
    } else if (ch === "[") {
      const close = s.indexOf("]", i + 1);
      if (close < 0) throw new Error("Unclosed '[' in JSONPath");
      const inner = s.slice(i + 1, close).trim();
      i = close + 1;
      if (inner === "*") tokens.push({ kind: "wildcard" });
      else if (inner.startsWith("?(") && inner.endsWith(")")) tokens.push(parseFilterExpr(inner.slice(2, -1)));
      else if ((inner.startsWith("'") && inner.endsWith("'")) || (inner.startsWith('"') && inner.endsWith('"'))) {
        tokens.push({ kind: "key", key: inner.slice(1, -1) });
      } else if (/^-?\d+$/.test(inner)) tokens.push({ kind: "index", index: Number(inner) });
      else throw new Error(`Invalid bracket token: ${inner}`);
    } else {
      const start = i;
      while (i < s.length && s[i] !== "." && s[i] !== "[") i += 1;
      tokens.push({ kind: "key", key: s.slice(start, i) });
    }
  }
  return tokens;
}

function readNestedField(item: unknown, path: string[]): unknown {
  let cur: unknown = item;
  for (const seg of path) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function matchesFilter(item: unknown, tok: Extract<Token, { kind: "filter" }>): boolean {
  const val = readNestedField(item, tok.fieldPath);
  if (tok.op === "exists") return val !== undefined && val !== null;
  if (tok.op === "==") return val === tok.literal;
  if (tok.op === "!=") return val !== tok.literal;
  if (typeof val === "number" && typeof tok.literal === "number") {
    if (tok.op === ">") return val > tok.literal;
    if (tok.op === ">=") return val >= tok.literal;
    if (tok.op === "<") return val < tok.literal;
    if (tok.op === "<=") return val <= tok.literal;
  }
  return false;
}

function collectRecursive(node: unknown, key: string, out: unknown[], limit: number): void {
  if (out.length >= limit || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectRecursive(item, key, out, limit);
    return;
  }
  const rec = node as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(rec, key)) out.push(rec[key]);
  for (const val of Object.values(rec)) collectRecursive(val, key, out, limit);
}

export function filterJsonByPath(data: unknown, expr: string): JsonPathFilterResult {
  const trimmed = expr.trim();
  if (!trimmed || trimmed === "$") return { matched: data, count: 1 };
  let tokens: Token[];
  try {
    tokens = tokenizePath(trimmed);
  } catch (err: unknown) {
    return { matched: [], count: 0, error: err instanceof Error ? err.message : String(err) };
  }
  let current: unknown[] = [data];
  const isMulti = tokens.some((t) => t.kind === "wildcard" || t.kind === "recursive" || t.kind === "filter");
  for (const tok of tokens) {
    const next: unknown[] = [];
    for (const node of current) {
      if (tok.kind === "key") {
        if (node !== null && typeof node === "object" && !Array.isArray(node)) {
          const rec = node as Record<string, unknown>;
          if (Object.prototype.hasOwnProperty.call(rec, tok.key)) next.push(rec[tok.key]);
        }
      } else if (tok.kind === "index") {
        if (Array.isArray(node)) {
          const idx = tok.index < 0 ? node.length + tok.index : tok.index;
          if (idx >= 0 && idx < node.length) next.push(node[idx]);
        }
      } else if (tok.kind === "wildcard") {
        if (Array.isArray(node)) next.push(...node);
        else if (node !== null && typeof node === "object") next.push(...Object.values(node as Record<string, unknown>));
      } else if (tok.kind === "recursive") {
        collectRecursive(node, tok.key, next, 5000);
      } else if (tok.kind === "filter" && Array.isArray(node)) {
        for (const item of node) if (matchesFilter(item, tok)) next.push(item);
      }
    }
    current = next;
    if (current.length === 0) break;
  }
  if (current.length === 0) return { matched: [], count: 0 };
  return { matched: !isMulti && current.length === 1 ? current[0] : current, count: current.length };
}

export function formatHexDump(bytes: Uint8Array | string, maxBytes = 4096): string {
  const raw = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  if (raw.length === 0) return "";
  const cap = Math.max(16, maxBytes);
  const view = raw.length > cap ? raw.subarray(0, cap) : raw;
  const lines: string[] = [];
  for (let offset = 0; offset < view.length; offset += 16) {
    const addr = offset.toString(16).padStart(8, "0");
    const leftHex: string[] = [];
    const rightHex: string[] = [];
    let ascii = "";
    for (let i = 0; i < 16; i += 1) {
      const idx = offset + i;
      if (idx < view.length) {
        const b = view[idx]!;
        const hex = b.toString(16).padStart(2, "0");
        (i < 8 ? leftHex : rightHex).push(hex);
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
      } else {
        (i < 8 ? leftHex : rightHex).push("  ");
      }
    }
    lines.push(`${addr}  ${leftHex.join(" ")}  ${rightHex.join(" ")}  |${ascii}|`);
  }
  if (raw.length > cap) lines.push(`... (truncated ${raw.length - cap} bytes)`);
  return lines.join("\n");
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const norm = segment.replace(/-/g, "+").replace(/_/g, "/");
    const padded = norm + "=".repeat((4 - (norm.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8").decode(bytes));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

export function detectAndDecodeJwts(text: string): DecodedJwtToken[] {
  if (!text) return [];
  const regex = /\b([A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]*)\b/g;
  const seen = new Set<string>();
  const results: DecodedJwtToken[] = [];
  const nowSec = Math.floor(Date.now() / 1000);
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const raw = match[0];
    if (seen.has(raw)) continue;
    const header = decodeBase64UrlJson(match[1]!);
    const payload = decodeBase64UrlJson(match[2]!);
    if (!header || !payload) continue;
    const alg = typeof header.alg === "string" ? header.alg : "";
    if (!alg && typeof header.typ !== "string") continue;
    seen.add(raw);
    const exp = typeof payload.exp === "number" ? payload.exp : null;
    const expiresInSec = exp !== null ? exp - nowSec : null;
    const prefix = text.slice(Math.max(0, match.index - 24), match.index).toLowerCase();
    results.push({
      raw,
      source: prefix.includes("authorization") || prefix.includes("bearer") ? "header" : "body",
      header, payload, signature: match[3] ?? "", algorithm: alg || "unknown",
      expired: expiresInSec !== null ? expiresInSec <= 0 : false,
      expiresInSec,
      issuedAt: typeof payload.iat === "number" ? payload.iat : null,
      expiresAt: exp,
      subject: typeof payload.sub === "string" ? payload.sub : null,
      issuer: typeof payload.iss === "string" ? payload.iss : null,
    });
  }
  return results;
}

function readVarint(bytes: Uint8Array, offset: number): { value: bigint; next: number } | null {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  for (let i = 0; i < 10; i += 1) {
    if (pos >= bytes.length) return null;
    const b = bytes[pos++]!;
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
  }
  return null;
}

function tryPrintableUtf8(slice: Uint8Array): string | null {
  if (slice.length === 0) return "";
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(slice);
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      if (!(c === 9 || c === 10 || c === 13 || (c >= 0x20 && c !== 0x7f))) return null;
    }
    return text;
  } catch { return null; }
}

function bytesToHex(slice: Uint8Array): string {
  return Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join("");
}

function decodeWireFields(bytes: Uint8Array, depth: number): ProtobufWireField[] | null {
  if (depth > 8) return null;
  const fields: ProtobufWireField[] = [];
  let pos = 0;
  while (pos < bytes.length) {
    const tag = readVarint(bytes, pos);
    if (!tag) return null;
    pos = tag.next;
    const wireType = Number(tag.value & 0x7n);
    const fieldNum = Number(tag.value >> 3n);
    if (fieldNum <= 0 || fieldNum > 536870911) return null;
    if (wireType === 0) {
      const v = readVarint(bytes, pos);
      if (!v) return null;
      pos = v.next;
      fields.push({
        fieldNumber: fieldNum, wireType: 0, wireTypeName: "varint",
        value: v.value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v.value) : v.value.toString(),
      });
    } else if (wireType === 1) {
      if (pos + 8 > bytes.length) return null;
      const u64 = new DataView(bytes.buffer, bytes.byteOffset + pos, 8).getBigUint64(0, true);
      const rawHex = bytesToHex(bytes.subarray(pos, pos + 8));
      pos += 8;
      fields.push({
        fieldNumber: fieldNum, wireType: 1, wireTypeName: "fixed64", rawHex,
        value: u64 <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(u64) : u64.toString(),
      });
    } else if (wireType === 2) {
      const lenVar = readVarint(bytes, pos);
      if (!lenVar) return null;
      pos = lenVar.next;
      const len = Number(lenVar.value);
      if (!Number.isSafeInteger(len) || len < 0 || pos + len > bytes.length) return null;
      const slice = bytes.subarray(pos, pos + len);
      pos += len;
      const rawHex = bytesToHex(slice);
      const utf8 = tryPrintableUtf8(slice);
      if (utf8 !== null) {
        fields.push({ fieldNumber: fieldNum, wireType: 2, wireTypeName: "length_delimited", value: utf8, utf8Text: utf8, rawHex });
      } else {
        const nested = slice.length > 1 ? decodeWireFields(slice, depth + 1) : null;
        if (nested && nested.length > 0) {
          fields.push({ fieldNumber: fieldNum, wireType: 2, wireTypeName: "length_delimited", value: `[nested:${nested.length}]`, rawHex, nested });
        } else {
          fields.push({ fieldNumber: fieldNum, wireType: 2, wireTypeName: "length_delimited", value: `hex:${rawHex}`, rawHex });
        }
      }
    } else if (wireType === 5) {
      if (pos + 4 > bytes.length) return null;
      const u32 = new DataView(bytes.buffer, bytes.byteOffset + pos, 4).getUint32(0, true);
      const rawHex = bytesToHex(bytes.subarray(pos, pos + 4));
      pos += 4;
      fields.push({ fieldNumber: fieldNum, wireType: 5, wireTypeName: "fixed32", value: u32, rawHex });
    } else {
      return null;
    }
  }
  return fields;
}

export function decodeProtobufSchemaless(bytes: Uint8Array): ProtobufWireField[] {
  return bytes.length === 0 ? [] : (decodeWireFields(bytes, 0) ?? []);
}
