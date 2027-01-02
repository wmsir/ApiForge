import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { I18nDict } from "../../i18n";
import type { CodeEditorLanguage, SyntaxTokenKind } from "../../types/v090";
import { getEditorSuggestions, resolveHoverVarPreview, type EditorIntelliSenseContext } from "../../utils/editorIntelliSense";
import { tokenizeCodeLine, validateJsonSyntax } from "../../utils/syntaxHighlight";
import { IntelliSenseOverlay, type IntelliSenseItem } from "./IntelliSenseOverlay";

export interface CodeEditorProProps {
  dict: I18nDict;
  value: string;
  onChange: (next: string) => void;
  language: CodeEditorLanguage;
  placeholder?: string;
  minRows?: number;
  envVars?: Record<string, string>;
  dbTables?: Record<string, string[]>;
  graphqlFields?: string[];
  readOnly?: boolean;
  className?: string;
}

const LINE_H = 20;
const PAIRS: Readonly<Record<string, string>> = { "{": "}", "[": "]", "(": ")", '"': '"', "'": "'", "`": "`" };
const CLOSERS = new Set(Object.values(PAIRS));
const TOKEN_CLS: Record<SyntaxTokenKind, string> = {
  plain: "text-slate-200", key: "text-indigo-300", string: "text-emerald-400",
  number: "text-amber-400", boolean: "text-sky-400", null: "text-rose-400 italic",
  keyword: "text-violet-400", comment: "text-slate-500 italic", operator: "text-sky-300",
  punctuation: "text-slate-400", tag: "text-sky-400", attr: "text-amber-300",
  templateVar: "text-amber-300 bg-amber-500/20 rounded-xs",
};
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function toIntelliMode(lang: CodeEditorLanguage): EditorIntelliSenseContext["mode"] {
  return lang === "javascript" ? "script" : lang === "sql" || lang === "graphql" ? lang : "json";
}

function shouldTriggerIntelli(text: string, cursor: number, lang: CodeEditorLanguage): boolean {
  if (cursor < 0) return false;
  const before = text.slice(0, cursor);
  if (before.lastIndexOf("{{") > before.lastIndexOf("}}")) return true;
  if (lang === "javascript") return /(?:pm|CryptoJS)\.[A-Za-z0-9_.]*$/.test(before);
  if (lang === "sql") return /(?:[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]+)$/.test(before);
  if (lang === "graphql") return /[A-Za-z_][A-Za-z0-9_]+$/.test(before);
  return false;
}

function applyIntelliInsert(text: string, cursor: number, lang: CodeEditorLanguage, item: IntelliSenseItem) {
  const before = text.slice(0, cursor);
  let after = text.slice(cursor);
  const insert = item.insertText || item.label;
  let prefixEnd = cursor;
  const openBrace = before.lastIndexOf("{{");
  if (openBrace > before.lastIndexOf("}}")) {
    prefixEnd = openBrace + 2;
    if (insert.endsWith("}}") && after.startsWith("}}")) after = after.slice(2);
  } else if (lang === "javascript") {
    const m = before.match(/(?:pm|CryptoJS)(?:\.[A-Za-z0-9_]*)*$/);
    if (m) prefixEnd = cursor - m[0].length;
  } else if (lang === "sql" && /[A-Za-z_][A-Za-z0-9_]*\.([A-Za-z0-9_]*)$/.test(before)) {
    const colM = before.match(/\.([A-Za-z0-9_]*)$/);
    if (colM) prefixEnd = cursor - (colM[1]?.length ?? 0);
  } else {
    const wordM = before.match(/[A-Za-z0-9_$.-]+$/);
    if (wordM) prefixEnd = cursor - wordM[0].length;
  }
  const head = text.slice(0, prefixEnd);
  return { next: `${head}${insert}${after}`, nextCursor: head.length + insert.length };
}

function applyIndent(text: string, start: number, end: number, outdent: boolean) {
  if (!outdent && start === end) return { next: `${text.slice(0, start)}  ${text.slice(end)}`, selStart: start + 2, selEnd: start + 2 };
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const lineEndIdx = text.indexOf("\n", end);
  const blockEnd = lineEndIdx < 0 ? text.length : lineEndIdx;
  let firstDelta = 0;
  let totalDelta = 0;
  const updated = text.slice(lineStart, blockEnd).split("\n").map((ln, idx) => {
    const rm = outdent ? (ln.startsWith("  ") ? 2 : ln.startsWith("\t") || ln.startsWith(" ") ? 1 : 0) : -2;
    if (idx === 0) firstDelta = -rm;
    totalDelta -= rm;
    return outdent ? ln.slice(rm) : `  ${ln}`;
  });
  const selStart = Math.max(lineStart, start + firstDelta);
  return { next: `${text.slice(0, lineStart)}${updated.join("\n")}${text.slice(blockEnd)}`, selStart, selEnd: Math.max(selStart, end + totalDelta) };
}

function findMatchOffsets(text: string, query: string): number[] {
  if (!query) return [];
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  const hits: number[] = [];
  for (let pos = 0; pos <= hay.length - needle.length; ) {
    const idx = hay.indexOf(needle, pos);
    if (idx < 0) break;
    hits.push(idx);
    pos = idx + Math.max(1, needle.length);
  }
  return hits;
}

export function CodeEditorPro({
  dict, value, onChange, language, placeholder, minRows = 10,
  envVars = {}, dbTables, graphqlFields, readOnly = false, className = "",
}: CodeEditorProProps) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  const [cursor, setCursor] = useState(-1);
  const [autoClose, setAutoClose] = useState(true);
  const [intelliDismissed, setIntelliDismissed] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [matchIdx, setMatchIdx] = useState(0);

  const lines = useMemo(() => value.split("\n"), [value]);
  const tokenizedLines = useMemo(() => lines.map((line) => tokenizeCodeLine(line, language)), [lines, language]);
  const jsonStatus = useMemo(() => (language === "json" && value.trim().length > 0 ? validateJsonSyntax(value) : null), [language, value]);
  const caretPos = useMemo(() => {
    if (cursor < 0) return { line: -1, col: -1 };
    const pos = Math.min(cursor, value.length);
    return {
      line: value.slice(0, pos).split("\n").length - 1,
      col: pos - (value.lastIndexOf("\n", Math.max(0, pos - 1)) + 1) + 1,
    };
  }, [value, cursor]);

  const matches = useMemo(() => findMatchOffsets(value, findQuery), [value, findQuery]);
  useEffect(() => { setMatchIdx((prev) => (matches.length === 0 ? 0 : Math.min(prev, matches.length - 1))); }, [matches.length]);

  const suggestions = useMemo<IntelliSenseItem[]>(() => {
    if (readOnly || intelliDismissed || !shouldTriggerIntelli(value, cursor, language)) return [];
    return getEditorSuggestions(value, cursor, { envVars, mode: toIntelliMode(language), dbTables, graphqlFields }).slice(0, 12);
  }, [readOnly, intelliDismissed, value, cursor, language, envVars, dbTables, graphqlFields]);
  const hoverPreview = useMemo(() => (intelliDismissed || cursor < 0 ? null : resolveHoverVarPreview(value, cursor, envVars)), [intelliDismissed, value, cursor, envVars]);
  const intelliOpen = suggestions.length > 0 || Boolean(hoverPreview);

  const syncScroll = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    if (preRef.current) { preRef.current.scrollTop = ta.scrollTop; preRef.current.scrollLeft = ta.scrollLeft; }
    if (gutterRef.current) gutterRef.current.scrollTop = ta.scrollTop;
  }, []);

  const setCaret = useCallback((start: number, end = start) => {
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(start, end);
      setCursor(start);
      syncScroll();
    });
  }, [syncScroll]);

  const jumpToOffset = useCallback((offset: number, length = 0) => {
    const ta = taRef.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(offset, offset + length);
    ta.scrollTop = Math.max(0, (value.slice(0, offset).split("\n").length - 1) * LINE_H - ta.clientHeight / 3);
    setCursor(offset);
    syncScroll();
  }, [value, syncScroll]);

  const stepMatch = useCallback((delta: number) => {
    if (matches.length === 0) return;
    const nextIdx = (matchIdx + delta + matches.length) % matches.length;
    setMatchIdx(nextIdx);
    const offset = matches[nextIdx];
    if (offset !== undefined) jumpToOffset(offset, findQuery.length);
  }, [matches, matchIdx, findQuery.length, jumpToOffset]);

  const openFindBar = useCallback(() => {
    const ta = taRef.current;
    if (ta && ta.selectionStart !== ta.selectionEnd) {
      const sel = value.slice(ta.selectionStart, ta.selectionEnd);
      if (!sel.includes("\n") && sel.length <= 80) setFindQuery(sel);
    }
    setFindOpen(true);
    requestAnimationFrame(() => { findInputRef.current?.focus(); findInputRef.current?.select(); });
  }, [value]);

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") { e.preventDefault(); openFindBar(); return; }
    if (e.key === "Escape" && findOpen && !intelliOpen) { e.preventDefault(); setFindOpen(false); return; }
    if (intelliOpen && suggestions.length > 0 && ["Tab", "Enter", "ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); return; }
    if (readOnly) return;
    const start = e.currentTarget.selectionStart ?? 0;
    const end = e.currentTarget.selectionEnd ?? start;
    if (e.key === "Tab") {
      e.preventDefault();
      const res = applyIndent(value, start, end, e.shiftKey);
      onChange(res.next);
      setCaret(res.selStart, res.selEnd);
      return;
    }
    if (!autoClose || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Backspace" && start === end && start > 0 && PAIRS[value[start - 1] ?? ""] === value[start]) {
      e.preventDefault(); onChange(`${value.slice(0, start - 1)}${value.slice(start + 1)}`); setCaret(start - 1); return;
    }
    if (CLOSERS.has(e.key) && start === end && value[start] === e.key) { e.preventDefault(); setCaret(start + 1); return; }
    const close = PAIRS[e.key];
    if (!close) return;
    if (start !== end) {
      e.preventDefault(); onChange(`${value.slice(0, start)}${e.key}${value.slice(start, end)}${close}${value.slice(end)}`); setCaret(start + 1, end + 1);
    } else if (!value[start] || /[\s,}\])>;]/.test(value[start]!)) {
      e.preventDefault(); onChange(`${value.slice(0, start)}${e.key}${close}${value.slice(start)}`); setCaret(start + 1);
    }
  };

  const handleSelectIntelli = useCallback((item: IntelliSenseItem) => {
    const { next, nextCursor } = applyIntelliInsert(value, cursor >= 0 ? cursor : value.length, language, item);
    setIntelliDismissed(true);
    onChange(next);
    setCaret(nextCursor);
  }, [cursor, value, language, onChange, setCaret]);

  const jumpToJsonError = () => {
    if (!jsonStatus || jsonStatus.valid || !jsonStatus.line) return;
    const target = Math.max(1, Math.min(lines.length, jsonStatus.line));
    let offset = 0;
    for (let i = 0; i < target - 1; i++) offset += (lines[i]?.length ?? 0) + 1;
    jumpToOffset(offset);
  };

  const minHeightPx = Math.max(4, minRows) * LINE_H + 16;

  return (
    <div className={`relative flex flex-col rounded-lg border border-slate-700 bg-slate-950 focus-within:border-indigo-500 ${className}`}>
      <div className="px-2.5 py-1 border-b border-slate-800 bg-slate-900/70 rounded-t-lg flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[10px] uppercase text-slate-300">{language}</span>
          {jsonStatus && (
            <button
              type="button" onClick={jumpToJsonError} title={jsonStatus.error ?? tr(dict, "jsonValid", "Valid JSON")}
              className={`px-1.5 py-0.5 rounded border inline-flex items-center gap-1 text-[10px] font-medium cursor-pointer ${
                jsonStatus.valid ? "bg-emerald-950/60 text-emerald-400 border-emerald-500/30" : "bg-rose-950/60 text-rose-400 border-rose-500/40 hover:bg-rose-900/60"
              }`}
            >
              {jsonStatus.valid ? <CheckCircle2 className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
              <span className="truncate max-w-44">
                {jsonStatus.valid ? tr(dict, "jsonValid", "Valid JSON") : `${tr(dict, "jsonInvalid", "Invalid JSON")}${jsonStatus.line ? ` · L${jsonStatus.line}` : ""}`}
              </span>
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {caretPos.line >= 0 && <span className="font-mono text-[10px] text-slate-500 tabular-nums px-1">{`Ln ${caretPos.line + 1}, Col ${caretPos.col}`}</span>}
          {!readOnly && (
            <button type="button" aria-pressed={autoClose} onClick={() => setAutoClose((v) => !v)} title={tr(dict, "editorAutoClose", "Auto-close brackets and quotes")} className={`px-1.5 py-0.5 rounded border font-mono text-[10px] cursor-pointer ${autoClose ? "bg-indigo-950/70 text-indigo-300 border-indigo-500/40" : "bg-slate-950 text-slate-500 border-slate-800 hover:text-slate-300"}`}>{"{}"}</button>
          )}
          <button type="button" onClick={() => (findOpen ? setFindOpen(false) : openFindBar())} title={`${tr(dict, "editorFind", "Find")} (Ctrl+F)`} aria-label={tr(dict, "editorFind", "Find")} className={`p-1 rounded border cursor-pointer ${findOpen ? "bg-indigo-500 text-white border-indigo-500" : "bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200"}`}><Search className="w-3 h-3" /></button>
        </div>
      </div>

      {findOpen && (
        <div className="px-2.5 py-1.5 border-b border-slate-800 bg-slate-900 flex items-center gap-1.5 text-xs">
          <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <input
            ref={findInputRef} value={findQuery}
            onChange={(e) => { setFindQuery(e.target.value); setMatchIdx(0); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") { e.preventDefault(); setFindOpen(false); taRef.current?.focus(); return; }
              if (e.key === "Enter") { e.preventDefault(); if (e.nativeEvent.isComposing || e.keyCode === 229) return; stepMatch(e.shiftKey ? -1 : 1); }
            }}
            placeholder={tr(dict, "editorFindPlaceholder", "Find in editor...")}
            aria-label={tr(dict, "editorFindPlaceholder", "Find in editor...")}
            className="flex-1 min-w-0 px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-100 font-mono text-xs outline-none focus:border-indigo-500"
          />
          <span className="font-mono text-[11px] text-slate-400 tabular-nums px-1 shrink-0">
            {findQuery ? (matches.length > 0 ? `${matchIdx + 1} / ${matches.length}` : "0 / 0") : ""}
          </span>
          <button type="button" disabled={matches.length === 0} onClick={() => stepMatch(-1)} aria-label="Previous match" className="p-0.5 rounded border border-slate-700 text-slate-300 hover:text-white disabled:opacity-40 cursor-pointer"><ChevronUp className="w-3.5 h-3.5" /></button>
          <button type="button" disabled={matches.length === 0} onClick={() => stepMatch(1)} aria-label="Next match" className="p-0.5 rounded border border-slate-700 text-slate-300 hover:text-white disabled:opacity-40 cursor-pointer"><ChevronDown className="w-3.5 h-3.5" /></button>
          <button type="button" onClick={() => { setFindOpen(false); taRef.current?.focus(); }} aria-label={tr(dict, "close", "Close")} className="p-0.5 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-3.5 h-3.5" /></button>
        </div>
      )}

      <div className="relative flex flex-1 min-h-0 overflow-hidden rounded-b-lg" style={{ minHeight: `${minHeightPx}px` }}>
        <div ref={gutterRef} aria-hidden="true" className="w-11 shrink-0 pt-2 pb-6 bg-slate-900/60 border-e border-slate-800 overflow-hidden select-none text-end font-mono text-[11px] leading-[20px] tabular-nums">
          {lines.map((_, idx) => {
            const isErr = Boolean(jsonStatus && !jsonStatus.valid && jsonStatus.line === idx + 1);
            const cls = isErr ? "text-rose-400 bg-rose-500/15 font-semibold" : idx === caretPos.line ? "text-indigo-300 bg-indigo-500/15 font-semibold" : "text-slate-500";
            return <div key={idx} className={`pe-2 ${cls}`}>{idx + 1}</div>;
          })}
        </div>
        <div className="relative flex-1 min-w-0 overflow-hidden">
          <pre ref={preRef} aria-hidden="true" className="pointer-events-none absolute inset-0 m-0 overflow-hidden font-mono text-xs leading-[20px] whitespace-pre [tab-size:2]">
            <div className="min-w-full w-max px-3 pt-2 pb-6">
              {tokenizedLines.map((tokens, lineIdx) => (
                <div key={lineIdx} className={`min-h-[20px] ${lineIdx === caretPos.line ? "bg-indigo-500/10" : ""}`}>
                  {tokens.length === 0 ? "\u00A0" : tokens.map((tok, tIdx) => (
                    <span key={tIdx} className={TOKEN_CLS[tok.kind]}>{tok.text}</span>
                  ))}
                </div>
              ))}
            </div>
          </pre>
          <textarea
            ref={taRef} value={value} readOnly={readOnly} wrap="off" spellCheck={false}
            autoCapitalize="off" autoCorrect="off" placeholder={placeholder} aria-label={`${language} code editor`}
            style={{ caretColor: "var(--color-indigo-400, #818cf8)" }} onScroll={syncScroll}
            onChange={(e) => { setIntelliDismissed(false); setCursor(e.target.selectionStart ?? e.target.value.length); onChange(e.target.value); }}
            onClick={(e) => { setIntelliDismissed(false); setCursor(e.currentTarget.selectionStart ?? 0); }}
            onKeyUp={(e) => { if (e.key !== "Escape") setCursor(e.currentTarget.selectionStart ?? 0); }}
            onKeyDown={handleKeyDown}
            className="relative z-10 w-full h-full px-3 py-2 m-0 bg-transparent text-transparent placeholder:text-slate-500 selection:bg-indigo-500/35 font-mono text-xs leading-[20px] whitespace-pre overflow-auto outline-none resize-none [tab-size:2]"
          />
        </div>
      </div>

      <IntelliSenseOverlay dict={dict} open={intelliOpen} suggestions={suggestions} hoverPreview={hoverPreview} onSelect={handleSelectIntelli} onClose={() => setIntelliDismissed(true)} />
    </div>
  );
}
