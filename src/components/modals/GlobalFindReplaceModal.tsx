import { AlertCircle, ArrowUpRight, CheckSquare, Replace, Search, Square, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { CollectionFile } from "../../types/api";
import type { GlobalSearchMatch, GlobalSearchOptions, GlobalSearchScope } from "../../types/v100";
import { methodBadgeClass } from "../../utils/format";
import { applyGlobalReplacements, searchAcrossCollections } from "../../utils/globalFindReplace";

export interface GlobalFindReplaceModalProps {
  dict: I18nDict;
  collections: CollectionFile[];
  onJumpToRequest: (collectionId: string, requestId: string) => void;
  onApplyUpdatedCollections: (updated: CollectionFile[], replacedCount: number) => Promise<void>;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const ALL_SCOPES: readonly GlobalSearchScope[] = ["url", "headers", "params", "body", "scripts", "assertions"];
const SCOPE_META: Record<GlobalSearchScope, { key: string; fb: string; badge: string }> = {
  url: { key: "globalFindScopeUrl", fb: "URL", badge: "border-sky-500/40 bg-sky-950/60 text-sky-300" },
  headers: { key: "globalFindScopeHeaders", fb: "Headers", badge: "border-violet-500/40 bg-violet-950/60 text-violet-300" },
  params: { key: "globalFindScopeParams", fb: "Params", badge: "border-cyan-500/40 bg-cyan-950/60 text-cyan-300" },
  body: { key: "globalFindScopeBody", fb: "Body", badge: "border-amber-500/40 bg-amber-950/60 text-amber-300" },
  scripts: { key: "globalFindScopeScripts", fb: "Scripts", badge: "border-emerald-500/40 bg-emerald-950/60 text-emerald-300" },
  assertions: { key: "globalFindScopeAssertions", fb: "Assertions", badge: "border-rose-500/40 bg-rose-950/60 text-rose-300" },
};
const TOGGLE_ON = "border-indigo-500 bg-indigo-500/20 text-indigo-300";
const TOGGLE_OFF = "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200";
const INPUT_CLS = "flex-1 min-w-0 pl-8 pr-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

function toggleInSet<T>(prev: Set<T>, item: T): Set<T> {
  const next = new Set(prev);
  if (next.has(item)) next.delete(item); else next.add(item);
  return next;
}

function renderHighlightedSnippet(snippet: string, query: string, caseSensitive: boolean, useRegex: boolean): ReactNode {
  if (!query) return snippet;
  try {
    const pattern = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(pattern, caseSensitive ? "g" : "gi");
    const parts: ReactNode[] = [];
    let lastIndex = 0;
    for (let guard = 0, hit = re.exec(snippet); hit !== null && guard < 40; guard += 1, hit = re.exec(snippet)) {
      const text = hit[0] ?? "";
      if (!text) { re.lastIndex += 1; continue; }
      if (hit.index > lastIndex) parts.push(snippet.slice(lastIndex, hit.index));
      parts.push(<mark key={`${hit.index}-${guard}`} className="bg-amber-500/30 text-amber-200 rounded-xs px-0.5 font-semibold">{text}</mark>);
      lastIndex = hit.index + text.length;
    }
    if (lastIndex < snippet.length) parts.push(snippet.slice(lastIndex));
    return parts.length > 0 ? parts : snippet;
  } catch {
    return snippet;
  }
}

export function GlobalFindReplaceModal({
  dict, collections, onJumpToRequest, onApplyUpdatedCollections, onNotify, onClose,
}: GlobalFindReplaceModalProps) {
  const titleId = useId();
  const backdropDownRef = useRef(false);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [activeScopes, setActiveScopes] = useState<Set<GlobalSearchScope>>(() => new Set(ALL_SCOPES));
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [lastReplaced, setLastReplaced] = useState<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !applying) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [applying, onClose]);

  const regexError = useMemo(() => {
    if (!useRegex || !query) return null;
    try { new RegExp(query, caseSensitive ? "g" : "gi"); return null; }
    catch (err) { return err instanceof Error ? err.message : tr(dict, "globalFindInvalidRegex", "Invalid regular expression"); }
  }, [useRegex, query, caseSensitive, dict]);

  const options = useMemo<GlobalSearchOptions>(
    () => ({ query, caseSensitive, useRegex, scopes: ALL_SCOPES.filter((s) => activeScopes.has(s)) }),
    [query, caseSensitive, useRegex, activeScopes],
  );

  const matches = useMemo<GlobalSearchMatch[]>(() => {
    if (!query || regexError || (options.scopes?.length ?? 0) === 0) return [];
    try { return searchAcrossCollections(collections, options); } catch { return []; }
  }, [collections, options, query, regexError]);

  useEffect(() => { setSelectedIds(new Set(matches.map((m) => m.id))); }, [matches]);

  const stats = useMemo(() => {
    const colIds = new Set<string>();
    const reqKeys = new Set<string>();
    let occurrences = 0, selectedRows = 0, selectedOccurrences = 0;
    for (const m of matches) {
      colIds.add(m.collectionId);
      reqKeys.add(`${m.collectionId}:${m.requestId}`);
      occurrences += m.matchCount;
      if (selectedIds.has(m.id)) { selectedRows += 1; selectedOccurrences += m.matchCount; }
    }
    return { collections: colIds.size, requests: reqKeys.size, occurrences, selectedRows, selectedOccurrences };
  }, [matches, selectedIds]);

  const handleReplace = async () => {
    if (!query || regexError || stats.selectedRows === 0 || applying) return;
    setApplying(true);
    setApplyError(null);
    setLastReplaced(null);
    try {
      const visibleSelected = new Set(matches.filter((m) => selectedIds.has(m.id)).map((m) => m.id));
      const res = applyGlobalReplacements(collections, matches, visibleSelected, replacement, options);
      await onApplyUpdatedCollections(res.updatedCollections, res.replacedOccurrences);
      setLastReplaced(res.replacedOccurrences);
      onNotify?.(tr(dict, "globalFindReplacedMsg", "Replaced {count} occurrence(s)").replace("{count}", String(res.replacedOccurrences)));
    } catch (err) {
      const msg = extractErrorMessage(err);
      setApplyError(msg);
      onNotify?.(msg);
    } finally {
      setApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onPointerDown={(e) => { backdropDownRef.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (backdropDownRef.current && e.target === e.currentTarget && !applying) onClose(); backdropDownRef.current = false; }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-4xl rounded-xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[86vh] text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Replace className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">{tr(dict, "globalFindTitle", "Global Find & Replace")}</h3>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">
              {collections.length} {tr(dict, "globalFindCollectionsUnit", "collections")}
            </span>
          </div>
          <button type="button" onClick={onClose} aria-label={tr(dict, "close", "Close")} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-4 py-3 border-b border-slate-800 bg-slate-950/60 space-y-2.5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <div className="relative flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 pointer-events-none" />
              <input
                autoFocus value={query} onChange={(e) => { setQuery(e.target.value); setLastReplaced(null); }}
                placeholder={tr(dict, "globalFindSearchPh", "Find across all collections...")}
                aria-label={tr(dict, "globalFindSearchPh", "Find across all collections...")}
                className={INPUT_CLS}
              />
              <button type="button" aria-pressed={caseSensitive} onClick={() => setCaseSensitive((v) => !v)} title={tr(dict, "globalFindCaseSensitive", "Match Case")} className={`px-2 py-1.5 rounded-md border font-mono text-[11px] font-semibold cursor-pointer ${caseSensitive ? TOGGLE_ON : TOGGLE_OFF}`}>Aa</button>
              <button type="button" aria-pressed={useRegex} onClick={() => setUseRegex((v) => !v)} title={tr(dict, "globalFindUseRegex", "Use Regular Expression")} className={`px-2 py-1.5 rounded-md border font-mono text-[11px] font-semibold cursor-pointer ${useRegex ? TOGGLE_ON : TOGGLE_OFF}`}>.*</button>
            </div>
            <div className="relative flex items-center">
              <Replace className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 pointer-events-none" />
              <input
                value={replacement} onChange={(e) => { setReplacement(e.target.value); setLastReplaced(null); }}
                placeholder={tr(dict, "globalFindReplacePh", "Replace with...")}
                aria-label={tr(dict, "globalFindReplacePh", "Replace with...")}
                className={`w-full ${INPUT_CLS}`}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-slate-400 mr-0.5">{tr(dict, "globalFindScopesLabel", "Scopes")}:</span>
              {ALL_SCOPES.map((scope) => {
                const active = activeScopes.has(scope);
                const meta = SCOPE_META[scope];
                return (
                  <button key={scope} type="button" aria-pressed={active} onClick={() => { setLastReplaced(null); setActiveScopes((p) => toggleInSet(p, scope)); }} className={`px-2 py-0.5 rounded-md border text-[11px] font-medium cursor-pointer ${active ? "border-indigo-500/60 bg-indigo-950/80 text-indigo-300" : "border-slate-800 bg-slate-900 text-slate-500 hover:text-slate-300"}`}>
                    {tr(dict, meta.key, meta.fb)}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-1.5 text-[11px]">
              <button type="button" disabled={matches.length === 0} onClick={() => setSelectedIds(new Set(matches.map((m) => m.id)))} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 cursor-pointer">{tr(dict, "globalFindSelectAll", "Select All")}</button>
              <button type="button" disabled={selectedIds.size === 0} onClick={() => setSelectedIds(new Set())} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 cursor-pointer">{tr(dict, "globalFindDeselectAll", "Deselect All")}</button>
            </div>
          </div>

          <div aria-live="polite" className="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
            <span className="text-slate-400">
              {!query
                ? tr(dict, "globalFindTypeHint", "Enter a search term to scan URLs, headers, params, bodies, scripts, and assertions.")
                : regexError
                  ? tr(dict, "globalFindInvalidRegex", "Invalid regular expression")
                  : `${stats.occurrences} ${tr(dict, "globalFindMatchesUnit", "match(es)")} · ${stats.requests} ${tr(dict, "globalFindRequestsUnit", "request(s)")} · ${stats.collections} ${tr(dict, "globalFindCollectionsUnit", "collection(s)")}`}
            </span>
            {lastReplaced !== null && (
              <span className="text-emerald-400">{tr(dict, "globalFindReplacedMsg", "Replaced {count} occurrence(s)").replace("{count}", String(lastReplaced))}</span>
            )}
          </div>
        </div>

        {(regexError || applyError) && (
          <div role="alert" className="mx-4 mt-2.5 p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/70 text-rose-300 text-xs font-mono flex items-center gap-2 break-all">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" /><span>{regexError ?? applyError}</span>
          </div>
        )}

        <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 space-y-1.5">
          {!query ? (
            <div className="py-12 text-center text-slate-500">{tr(dict, "globalFindEmptyPrompt", "Start typing above to find and batch-replace text across workspace collections.")}</div>
          ) : matches.length === 0 ? (
            <div className="py-12 text-center text-slate-500">{tr(dict, "globalFindNoMatches", "No matching entries found in the selected scopes.")}</div>
          ) : matches.map((m) => {
            const checked = selectedIds.has(m.id);
            const meta = SCOPE_META[m.scope];
            return (
              <div key={m.id} className={`p-2.5 rounded-lg border flex items-start gap-2.5 transition-colors ${checked ? "border-indigo-500/45 bg-indigo-950/25" : "border-slate-800 bg-slate-950/60 hover:border-slate-700"}`}>
                <button type="button" role="checkbox" aria-checked={checked} aria-label={`${m.collectionName} / ${m.requestName} (${m.fieldLabel})`} onClick={() => setSelectedIds((p) => toggleInSet(p, m.id))} className="mt-0.5 text-slate-400 hover:text-indigo-300 shrink-0 cursor-pointer">
                  {checked ? <CheckSquare className="w-4 h-4 text-indigo-400" /> : <Square className="w-4 h-4 text-slate-600" />}
                </button>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className={`px-1.5 py-0.2 rounded border font-mono text-[10px] font-bold shrink-0 ${methodBadgeClass(m.method)}`}>{m.method}</span>
                    <span className="text-[11px] text-slate-400 truncate max-w-44">{m.collectionName}</span>
                    <span className="text-slate-600">/</span>
                    <span className="font-semibold text-slate-100 truncate max-w-60">{m.requestName}</span>
                    <span className={`px-1.5 py-0.2 rounded border font-mono text-[10px] shrink-0 ${meta.badge}`}>{tr(dict, meta.key, meta.fb)}</span>
                    <span className="font-mono text-[10px] text-slate-400 truncate">{m.fieldLabel}</span>
                    {m.matchCount > 1 && <span className="px-1.5 py-0.2 rounded bg-slate-800 font-mono text-[10px] text-indigo-300">×{m.matchCount}</span>}
                  </div>
                  <div className="font-mono text-[11px] text-slate-300 bg-slate-950/90 border border-slate-800/80 rounded px-2 py-1 break-all">
                    {renderHighlightedSnippet(m.previewSnippet, query, caseSensitive, useRegex)}
                  </div>
                </div>
                <button type="button" onClick={() => { onJumpToRequest(m.collectionId, m.requestId); onClose(); }} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 hover:text-indigo-300 inline-flex items-center gap-1 shrink-0 cursor-pointer">
                  <span>{tr(dict, "globalFindJumpBtn", "Jump")}</span><ArrowUpRight className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <span className="font-mono text-[11px] text-slate-400">
            {tr(dict, "globalFindSelectedSummary", "Selected")}: <span className="text-indigo-300 font-semibold">{stats.selectedRows}</span> / {matches.length}
            {stats.selectedOccurrences > 0 ? ` (${stats.selectedOccurrences}×)` : ""}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" disabled={applying} onClick={onClose} className="px-3 py-1.5 rounded-md border border-slate-700 text-slate-300 hover:border-slate-500 disabled:opacity-40 cursor-pointer">{tr(dict, "close", "Close")}</button>
            <button type="button" disabled={!query || Boolean(regexError) || stats.selectedRows === 0 || applying} onClick={() => void handleReplace()} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              <Replace className="w-3.5 h-3.5" />
              <span>{applying ? tr(dict, "globalFindReplacing", "Replacing...") : `${tr(dict, "globalFindReplaceBtn", "Replace Selected")} (${stats.selectedRows})`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
