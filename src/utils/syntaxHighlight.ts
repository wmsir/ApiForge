import type { CodeEditorLanguage, SyntaxToken, SyntaxTokenKind } from "../types/v090";

const JS_KEYWORDS = new Set([
  "const", "let", "var", "function", "return", "if", "else", "for", "while", "do", "switch",
  "case", "break", "continue", "try", "catch", "finally", "throw", "new", "class", "extends",
  "import", "export", "from", "default", "async", "await", "typeof", "instanceof", "in", "of",
  "this", "super", "yield", "void", "delete",
]);
const SQL_KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "IS", "LIKE", "ILIKE", "BETWEEN",
  "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "ON", "AS", "ORDER", "BY",
  "GROUP", "HAVING", "LIMIT", "OFFSET", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
  "CREATE", "ALTER", "DROP", "TABLE", "INDEX", "VIEW", "WITH", "DISTINCT", "UNION", "ALL",
  "CASE", "WHEN", "THEN", "ELSE", "END", "ASC", "DESC", "EXISTS", "COUNT", "SUM", "AVG",
  "MIN", "MAX", "PRAGMA", "EXPLAIN",
]);
const GQL_KEYWORDS = new Set([
  "query", "mutation", "subscription", "fragment", "on", "type", "input", "interface",
  "union", "enum", "scalar", "schema", "extend", "implements", "directive", "repeatable",
]);
const TEMPLATE_RE = /\{\{[^{}\r\n]+\}\}/g;

function pushToken(out: SyntaxToken[], kind: SyntaxTokenKind, text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) last.text += text;
  else out.push({ kind, text });
}

function pushWithTemplates(out: SyntaxToken[], baseKind: SyntaxTokenKind, text: string): void {
  if (!text.includes("{{")) { pushToken(out, baseKind, text); return; }
  TEMPLATE_RE.lastIndex = 0;
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = TEMPLATE_RE.exec(text)) !== null) {
    if (m.index > lastIdx) pushToken(out, baseKind, text.slice(lastIdx, m.index));
    pushToken(out, "templateVar", m[0]);
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) pushToken(out, baseKind, text.slice(lastIdx));
}

function scanQuoted(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === "\\" && i + 1 < line.length) { i += 2; continue; }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return line.length;
}

function matchTemplateAt(line: string, i: number): number {
  if (line[i] !== "{" || line[i + 1] !== "{") return -1;
  const close = line.indexOf("}}", i + 2);
  if (close < 0) return -1;
  const inner = line.slice(i + 2, close);
  return !inner || inner.includes("{") || inner.includes("}") ? -1 : close + 2;
}

function tokenizeJsonLine(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const tplEnd = matchTemplateAt(line, i);
    if (tplEnd > 0) { pushToken(out, "templateVar", line.slice(i, tplEnd)); i = tplEnd; continue; }
    const ch = line[i]!;
    if (ch === '"') {
      const end = scanQuoted(line, i, '"');
      const kind: SyntaxTokenKind = line.slice(end).trimStart().startsWith(":") ? "key" : "string";
      pushWithTemplates(out, kind, line.slice(i, end));
      i = end;
      continue;
    }
    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /\s/.test(line[j]!)) j++;
      pushToken(out, "plain", line.slice(i, j));
      i = j;
      continue;
    }
    if ("{}[]:,".includes(ch)) { pushToken(out, "punctuation", ch); i += 1; continue; }
    const rest = line.slice(i);
    const numM = rest.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (numM) { pushToken(out, "number", numM[0]); i += numM[0].length; continue; }
    const boolM = rest.match(/^(?:true|false)\b/);
    if (boolM) { pushToken(out, "boolean", boolM[0]); i += boolM[0].length; continue; }
    const nullM = rest.match(/^null\b/);
    if (nullM) { pushToken(out, "null", nullM[0]); i += nullM[0].length; continue; }
    pushToken(out, "plain", ch);
    i += 1;
  }
  return out;
}

function tokenizeCodeCommon(line: string, lang: "javascript" | "sql" | "graphql"): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const tplEnd = matchTemplateAt(line, i);
    if (tplEnd > 0) { pushToken(out, "templateVar", line.slice(i, tplEnd)); i = tplEnd; continue; }
    const ch = line[i]!;
    const next = line[i + 1] ?? "";
    if ((lang === "javascript" && ch === "/" && next === "/")
      || (lang === "sql" && ch === "-" && next === "-")
      || (lang === "graphql" && ch === "#")) {
      pushToken(out, "comment", line.slice(i));
      break;
    }
    if ((lang === "javascript" || lang === "sql") && ch === "/" && next === "*") {
      const endIdx = line.indexOf("*/", i + 2);
      const end = endIdx >= 0 ? endIdx + 2 : line.length;
      pushToken(out, "comment", line.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '"' || (lang !== "graphql" && ch === "'") || (lang === "javascript" && ch === "`")) {
      const end = scanQuoted(line, i, ch);
      pushWithTemplates(out, "string", line.slice(i, end));
      i = end;
      continue;
    }
    const rest = line.slice(i);
    if (lang === "graphql" && (ch === "@" || ch === "$")) {
      const m = rest.match(/^[@$][A-Za-z_][A-Za-z0-9_]*/);
      if (m) { pushToken(out, ch === "@" ? "attr" : "key", m[0]); i += m[0].length; continue; }
    }
    const numM = rest.match(/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/);
    if (numM && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]!))) {
      pushToken(out, "number", numM[0]);
      i += numM[0].length;
      continue;
    }
    const wordM = rest.match(/^[A-Za-z_$][A-Za-z0-9_$]*/);
    if (wordM) {
      const w = wordM[0];
      const low = w.toLowerCase();
      let kind: SyntaxTokenKind = "plain";
      if (low === "true" || low === "false") kind = "boolean";
      else if (low === "null" || (lang === "javascript" && w === "undefined")) kind = "null";
      else if (lang === "javascript" && JS_KEYWORDS.has(w)) kind = "keyword";
      else if (lang === "sql" && SQL_KEYWORDS.has(w.toUpperCase())) kind = "keyword";
      else if (lang === "graphql" && GQL_KEYWORDS.has(w)) kind = "keyword";
      else if (lang === "graphql" && line.slice(i + w.length).trimStart().startsWith(":")) kind = "key";
      pushToken(out, kind, w);
      i += w.length;
      continue;
    }
    const opM = rest.match(/^(?:===|!==|==|!=|<=|>=|=>|&&|\|\||\?\?|\?\.|<>|[+\-*/%=!<>&|^~?])/);
    if (opM) { pushToken(out, "operator", opM[0]); i += opM[0].length; continue; }
    if ("{}()[]:,.;".includes(ch)) { pushToken(out, "punctuation", ch); i += 1; continue; }
    pushToken(out, "plain", ch);
    i += 1;
  }
  return out;
}

function tokenizeXmlTag(out: SyntaxToken[], chunk: string): void {
  const headM = chunk.match(/^(<\/?)([A-Za-z_][A-Za-z0-9_.:-]*)/);
  if (!headM) { pushToken(out, "plain", chunk); return; }
  pushToken(out, "punctuation", headM[1]!);
  pushToken(out, "tag", headM[2]!);
  let k = headM[0].length;
  while (k < chunk.length) {
    const sub = chunk.slice(k);
    if (sub === "/>" || sub === ">") { pushToken(out, "punctuation", sub); break; }
    const wsM = sub.match(/^\s+/);
    if (wsM) { pushToken(out, "plain", wsM[0]); k += wsM[0].length; continue; }
    const attrM = sub.match(/^([A-Za-z_][A-Za-z0-9_.:-]*)(\s*)(=)(\s*)/);
    if (attrM) {
      pushToken(out, "attr", attrM[1]!);
      if (attrM[2]) pushToken(out, "plain", attrM[2]);
      pushToken(out, "operator", attrM[3]!);
      if (attrM[4]) pushToken(out, "plain", attrM[4]);
      k += attrM[0].length;
      continue;
    }
    if (chunk[k] === '"' || chunk[k] === "'") {
      const qEnd = scanQuoted(chunk, k, chunk[k]!);
      pushWithTemplates(out, "string", chunk.slice(k, qEnd));
      k = qEnd;
      continue;
    }
    pushToken(out, "plain", chunk[k]!);
    k += 1;
  }
}

function tokenizeXmlLine(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    if (line.startsWith("<!--", i)) {
      const endIdx = line.indexOf("-->", i + 4);
      const end = endIdx >= 0 ? endIdx + 3 : line.length;
      pushToken(out, "comment", line.slice(i, end));
      i = end;
      continue;
    }
    if (line.startsWith("<?", i) || line.startsWith("<!", i)) {
      const endIdx = line.indexOf(">", i + 2);
      const end = endIdx >= 0 ? endIdx + 1 : line.length;
      pushToken(out, "keyword", line.slice(i, end));
      i = end;
      continue;
    }
    if (line[i] === "<") {
      const closeIdx = line.indexOf(">", i + 1);
      const end = closeIdx >= 0 ? closeIdx + 1 : line.length;
      tokenizeXmlTag(out, line.slice(i, end));
      i = end;
      continue;
    }
    const nextLt = line.indexOf("<", i);
    const end = nextLt >= 0 ? nextLt : line.length;
    pushWithTemplates(out, "plain", line.slice(i, end));
    i = end;
  }
  return out;
}

function tokenizeYamlScalar(out: SyntaxToken[], raw: string): void {
  const lead = raw.match(/^\s*/)?.[0] ?? "";
  if (lead) pushToken(out, "plain", lead);
  const body = raw.slice(lead.length);
  if (!body) return;
  const trimmed = body.trimEnd();
  const trail = body.slice(trimmed.length);
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) pushWithTemplates(out, "string", trimmed);
  else if (/^(?:true|false|yes|no|on|off)$/i.test(trimmed)) pushToken(out, "boolean", trimmed);
  else if (/^(?:null|~)$/i.test(trimmed)) pushToken(out, "null", trimmed);
  else if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) pushToken(out, "number", trimmed);
  else pushWithTemplates(out, "string", trimmed);
  if (trail) pushToken(out, "plain", trail);
}

function tokenizeYamlLine(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let commentIdx = -1;
  let inQuote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuote) {
      if (ch === "\\" && inQuote === '"') { i++; continue; }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inQuote = ch; continue; }
    if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]!))) { commentIdx = i; break; }
  }
  const code = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
  const comment = commentIdx >= 0 ? line.slice(commentIdx) : "";
  if (/^\s*(?:---|\.\.\.)\s*$/.test(code)) {
    pushToken(out, "punctuation", code);
  } else {
    const kvM = code.match(/^(\s*)(-\s+)?([^:\s][^:]*?)(\s*:)(\s.*|$)/);
    if (kvM) {
      if (kvM[1]) pushToken(out, "plain", kvM[1]);
      if (kvM[2]) pushToken(out, "punctuation", kvM[2]);
      pushWithTemplates(out, "key", kvM[3]!);
      pushToken(out, "punctuation", kvM[4]!);
      if (kvM[5]) tokenizeYamlScalar(out, kvM[5]);
    } else {
      const listM = code.match(/^(\s*)(-\s+)(.*)$/);
      if (listM) {
        if (listM[1]) pushToken(out, "plain", listM[1]);
        pushToken(out, "punctuation", listM[2]!);
        tokenizeYamlScalar(out, listM[3]!);
      } else {
        tokenizeYamlScalar(out, code);
      }
    }
  }
  if (comment) pushToken(out, "comment", comment);
  return out;
}

export function tokenizeCodeLine(line: string, lang: CodeEditorLanguage): SyntaxToken[] {
  if (!line) return [];
  if (lang === "json") return tokenizeJsonLine(line);
  if (lang === "javascript" || lang === "sql" || lang === "graphql") return tokenizeCodeCommon(line, lang);
  if (lang === "xml") return tokenizeXmlLine(line);
  if (lang === "yaml") return tokenizeYamlLine(line);
  const out: SyntaxToken[] = [];
  pushWithTemplates(out, "plain", line);
  return out;
}

export function findMatchingBracket(text: string, cursor: number): { open: number; close: number } | null {
  if (!text || cursor < 0 || cursor > text.length) return null;
  const openToClose: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const closeToOpen: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  const pairs = new Map<number, number>();
  const stack: Array<{ ch: string; idx: number }> = [];
  let inQuote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuote) {
      if (ch === "\\" && i + 1 < text.length) { i++; continue; }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { inQuote = ch; continue; }
    if (ch in openToClose) stack.push({ ch, idx: i });
    else if (ch in closeToOpen) {
      const top = stack[stack.length - 1];
      if (top && top.ch === closeToOpen[ch]) {
        stack.pop();
        pairs.set(top.idx, i);
        pairs.set(i, top.idx);
      }
    }
  }
  for (const pos of [cursor, cursor - 1]) {
    if (pos >= 0 && pos < text.length && pairs.has(pos)) {
      const other = pairs.get(pos)!;
      return pos < other ? { open: pos, close: other } : { open: other, close: pos };
    }
  }
  return null;
}

export function validateJsonSyntax(text: string): { valid: boolean; error?: string; line?: number } {
  if (!text.trim()) return { valid: true };
  try { JSON.parse(text); return { valid: true }; } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid JSON";
    const lineM = msg.match(/\bline\s+(\d+)\b/i);
    if (lineM?.[1]) return { valid: false, error: msg, line: Number(lineM[1]) };
    const posM = msg.match(/\bposition\s+(\d+)\b/i);
    if (posM?.[1]) {
      const pos = Math.max(0, Math.min(text.length, Number(posM[1])));
      return { valid: false, error: msg, line: text.slice(0, pos).split("\n").length };
    }
    return { valid: false, error: msg, line: /unexpected end/i.test(msg) ? text.split("\n").length : 1 };
  }
}
