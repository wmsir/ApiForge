import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight, Folder, List, Star, StickyNote } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { ProxyTrafficEntry } from "../../types/api";
import type { ProxyContextAction } from "../../types/v090";
import type { ProxyFilterPreset, ProxyHighlightColor, ProxyHighlightRule } from "../../types/v100";
import { formatMs, methodBadgeClass, statusBadgeClass } from "../../utils/format";
import {
  deleteFilterPreset, loadFilterPresets, loadHighlightRules, loadProxyNotes,
  matchProxyHighlight, saveFilterPreset, saveHighlightRules, saveProxyNote,
} from "../../utils/proxyHighlightPresets";
import { ProxyHighlightNotesBar } from "./ProxyHighlightNotesBar";
import { ProxyTrafficContextMenu } from "./ProxyTrafficContextMenu";
import {
  extractEntryHost, filterProxyEntriesAdvanced, ProxyWaterfallAndFocusBar,
  WaterfallTimingBar, type ProxyHighlightFilter,
} from "./ProxyWaterfallAndFocusBar";

interface ProxyTrafficListProps {
  dict: I18nDict;
  locale: Locale;
  entries: ProxyTrafficEntry[];
  selectedId: string | null;
  bookmarks: Set<string>;
  onSelect: (id: string) => void;
  onToggleBookmark: (id: string) => void;
  onContextAction?: (action: ProxyContextAction, entry: ProxyTrafficEntry) => void;
}

const METHODS = ["ALL", "GET", "POST", "PUT", "DELETE", "CONNECT"] as const;
const STATUS_GROUPS = ["ALL", "2xx", "3xx", "4xx", "5xx"] as const;
const TYPES = ["ALL", "JSON", "HTML", "JS", "OTHER"] as const;

const HL_ROW_CLS: Record<ProxyHighlightColor, string> = {
  rose: "border-s-2 border-s-rose-400 bg-rose-950/25",
  amber: "border-s-2 border-s-amber-400 bg-amber-950/25",
  emerald: "border-s-2 border-s-emerald-400 bg-emerald-950/25",
  sky: "border-s-2 border-s-sky-400 bg-sky-950/25",
  violet: "border-s-2 border-s-violet-400 bg-violet-950/25",
  indigo: "border-s-2 border-s-indigo-400 bg-indigo-950/25",
};

function tagStyle(tag: string): string {
  if (tag === "blocked") return "bg-rose-950 text-rose-300 border-rose-500/40";
  if (tag === "rewritten" || tag === "map-local" || tag === "map-remote") return "bg-indigo-950 text-indigo-300 border-indigo-500/40";
  if (tag === "mirrored" || tag === "reverse-proxy") return "bg-emerald-950 text-emerald-300 border-emerald-500/40";
  if (tag === "breakpoint" || tag === "throttled") return "bg-amber-950 text-amber-300 border-amber-500/40";
  return "bg-slate-800 text-slate-300 border-slate-700";
}

function entryHost(e: ProxyTrafficEntry): string {
  if (e.host) return e.host;
  try { return new URL(e.url).host; } catch { return e.url.split("/")[0] || "unknown"; }
}

export function ProxyTrafficList({
  dict,
  locale,
  entries,
  selectedId,
  bookmarks,
  onSelect,
  onToggleBookmark,
  onContextAction,
}: ProxyTrafficListProps) {
  const [ctxMenu, setCtxMenu] = useState<{ entry: ProxyTrafficEntry; x: number; y: number } | null>(null);
  const [methodFilter, setMethodFilter] = useState<(typeof METHODS)[number]>("ALL");
  const [statusFilter, setStatusFilter] = useState<(typeof STATUS_GROUPS)[number]>("ALL");
  const [typeFilter, setTypeFilter] = useState<(typeof TYPES)[number]>("ALL");
  const [processFilter, setProcessFilter] = useState("ALL");
  const [onlyBookmarked, setOnlyBookmarked] = useState(false);
  const [viewMode, setViewMode] = useState<"flat" | "tree">("flat");
  const [collapsedHosts, setCollapsedHosts] = useState<Set<string>>(() => new Set());
  const [focusEnabled, setFocusEnabled] = useState(false);
  const [focusedHosts, setFocusedHosts] = useState<string[]>([]);
  const [bodyQuery, setBodyQuery] = useState("");
  const [highlight, setHighlight] = useState<ProxyHighlightFilter>({ onlyErrors: false, onlySlow: false, onlyLarge: false });
  const [hlRules, setHlRules] = useState<ProxyHighlightRule[]>(() => loadHighlightRules());
  const [presets, setPresets] = useState<ProxyFilterPreset[]>(() => loadFilterPresets());
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>(() => loadProxyNotes());

  const processOptions = useMemo(() => {
    const set = new Set<string>();
    for (const e of entries) if (e.processName) set.add(e.processName);
    return Array.from(set).sort();
  }, [entries]);

  const filtered = useMemo(() => {
    const base = entries.filter((e) => {
      if (onlyBookmarked && !bookmarks.has(e.id)) return false;
      if (processFilter !== "ALL" && (e.processName || "") !== processFilter) return false;
      if (methodFilter !== "ALL" && e.method.toUpperCase() !== methodFilter) return false;
      if (statusFilter !== "ALL") {
        const cls = Math.floor(e.status / 100);
        if (`${cls}xx` !== statusFilter) return false;
      }
      if (typeFilter !== "ALL") {
        const ct = (e.contentType || "").toLowerCase();
        if (typeFilter === "JSON" && !ct.includes("json")) return false;
        if (typeFilter === "HTML" && !ct.includes("html")) return false;
        if (typeFilter === "JS" && !ct.includes("javascript") && !ct.includes("ecmascript")) return false;
        if (typeFilter === "OTHER" && (ct.includes("json") || ct.includes("html") || ct.includes("javascript"))) return false;
      }
      return true;
    });
    return filterProxyEntriesAdvanced(base, { focusEnabled, focusedHosts, bodyQuery, highlight });
  }, [entries, onlyBookmarked, bookmarks, processFilter, methodFilter, statusFilter, typeFilter, focusEnabled, focusedHosts, bodyQuery, highlight]);

  const groupedByHost = useMemo(() => {
    const map = new Map<string, ProxyTrafficEntry[]>();
    for (const e of filtered) {
      const h = entryHost(e);
      const list = map.get(h) ?? [];
      list.push(e);
      map.set(h, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const listRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: filtered.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 40,
    overscan: 12,
  });

  const renderRow = (entry: ProxyTrafficEntry, style?: React.CSSProperties) => {
    const isSelected = selectedId === entry.id;
    const starred = bookmarks.has(entry.id);
    const hl = matchProxyHighlight(entry, hlRules);
    const note = notes[entry.id];
    return (
      <div
        key={entry.id}
        style={style}
        onClick={() => onSelect(entry.id)}
        onContextMenu={(ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          onSelect(entry.id);
          setCtxMenu({ entry, x: ev.clientX, y: ev.clientY });
        }}
        className={`h-9 px-2 rounded-md flex items-center gap-1.5 text-xs cursor-pointer ${
          isSelected
            ? "bg-indigo-950 text-indigo-200 border border-indigo-500/40"
            : `hover:bg-slate-800/70 text-slate-300 border border-transparent ${hl ? HL_ROW_CLS[hl.color] : ""}`
        }`}
      >
        <button
          type="button"
          onClick={(ev) => { ev.stopPropagation(); onToggleBookmark(entry.id); }}
          aria-label={dict.proxyBookmarks}
          className={`p-0.5 cursor-pointer shrink-0 ${starred ? "text-amber-400" : "text-slate-600 hover:text-slate-300"}`}
        >
          <Star className={`w-3 h-3 ${starred ? "fill-amber-400" : ""}`} />
        </button>
        <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(entry.method)}`}>
          {entry.method}
        </span>
        <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${statusBadgeClass(entry.status)}`}>
          {entry.status}
        </span>
        <span className="font-mono truncate flex-1">{entry.url}</span>
        {note && <span title={note} className="text-amber-400 shrink-0"><StickyNote className="w-3 h-3" /></span>}
        {entry.processName && (
          <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-sky-300 shrink-0 max-w-24 truncate">
            {entry.processName}
          </span>
        )}
        {(entry.tags ?? []).slice(0, 2).map((t) => (
          <span key={t} className={`text-[9px] font-mono uppercase px-1 py-0.5 rounded border shrink-0 ${tagStyle(t)}`}>
            {t}
          </span>
        ))}
        <div className="w-14 shrink-0 hidden sm:block">
          <WaterfallTimingBar durationMs={entry.durationMs} protocol={entry.protocol} sizeBytes={entry.sizeBytes} compact />
        </div>
        <span className="font-mono text-[10px] text-slate-500 shrink-0">
          {formatMs(entry.durationMs, locale)}
        </span>
      </div>
    );
  };

  return (
    <div className="flex flex-col min-h-0 bg-slate-950/30">
      <div className="px-2 py-1.5 border-b border-slate-800 flex items-center gap-1.5 flex-wrap text-[11px]">
        <div className="flex items-center gap-0.5 bg-slate-950 p-0.5 rounded border border-slate-800">
          {METHODS.map((m) => (
            <button key={m} type="button" onClick={() => setMethodFilter(m)} className={`px-1.5 py-0.5 rounded font-mono cursor-pointer ${methodFilter === m ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-200"}`}>{m}</button>
          ))}
        </div>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as (typeof STATUS_GROUPS)[number])} className="px-1.5 py-0.5 rounded border border-slate-800 bg-slate-950 text-slate-300 font-mono outline-none">
          {STATUS_GROUPS.map((s) => <option key={s} value={s} className="bg-slate-900">{s}</option>)}
        </select>
        <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as (typeof TYPES)[number])} className="px-1.5 py-0.5 rounded border border-slate-800 bg-slate-950 text-slate-300 font-mono outline-none">
          {TYPES.map((t) => <option key={t} value={t} className="bg-slate-900">{t}</option>)}
        </select>
        {processOptions.length > 0 && (
          <select value={processFilter} onChange={(e) => setProcessFilter(e.target.value)} className="px-1.5 py-0.5 rounded border border-slate-800 bg-slate-950 text-sky-300 font-mono outline-none max-w-28">
            <option value="ALL" className="bg-slate-900">App: ALL</option>
            {processOptions.map((p) => <option key={p} value={p} className="bg-slate-900">{p}</option>)}
          </select>
        )}
        <button type="button" onClick={() => setOnlyBookmarked((v) => !v)} className={`px-1.5 py-0.5 rounded border inline-flex items-center gap-1 cursor-pointer ${onlyBookmarked ? "border-amber-500/50 bg-amber-950/60 text-amber-300" : "border-slate-800 bg-slate-950 text-slate-400"}`}><Star className="w-3 h-3" /><span>{bookmarks.size}</span></button>
        <button type="button" onClick={() => setViewMode((v) => (v === "flat" ? "tree" : "flat"))} title={dict.proxyDomainTree} className="ms-auto px-1.5 py-0.5 rounded border border-slate-800 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
          {viewMode === "flat" ? <Folder className="w-3 h-3 text-indigo-400" /> : <List className="w-3 h-3 text-indigo-400" />}
          <span>{viewMode === "flat" ? dict.proxyDomainTree : dict.proxyFlatList}</span>
        </button>
      </div>

      <ProxyWaterfallAndFocusBar
        dict={dict}
        entries={entries}
        focusEnabled={focusEnabled}
        onToggleFocusEnabled={() => setFocusEnabled((v) => !v)}
        focusedHosts={focusedHosts}
        onToggleFocusHost={(host) => setFocusedHosts((prev) => prev.includes(host) ? prev.filter((h) => h !== host) : [...prev, host])}
        onClearFocusedHosts={() => setFocusedHosts([])}
        bodyQuery={bodyQuery}
        onBodyQueryChange={setBodyQuery}
        highlight={highlight}
        onHighlightChange={setHighlight}
        selectedHost={selectedId ? (() => { const s = entries.find((e) => e.id === selectedId); return s ? extractEntryHost(s) : null; })() : null}
      />

      <ProxyHighlightNotesBar
        dict={dict}
        rules={hlRules}
        onRulesChange={(next) => { setHlRules(next); saveHighlightRules(next); }}
        presets={presets}
        activePresetId={activePresetId}
        onApplyPreset={(pr) => {
          const toggleOff = activePresetId === pr.id;
          setActivePresetId(toggleOff ? null : pr.id);
          setMethodFilter((toggleOff ? "ALL" : pr.methodFilter || "ALL") as (typeof METHODS)[number]);
          setStatusFilter((toggleOff ? "ALL" : pr.statusFilter || "ALL") as (typeof STATUS_GROUPS)[number]);
          setTypeFilter((toggleOff ? "ALL" : pr.typeFilter || "ALL") as (typeof TYPES)[number]);
          setBodyQuery(toggleOff ? "" : (pr.bodyQuery ?? ""));
          setHighlight({ onlyErrors: !toggleOff && Boolean(pr.onlyErrors), onlySlow: !toggleOff && Boolean(pr.onlySlow), onlyLarge: !toggleOff && Boolean(pr.onlyLarge) });
        }}
        onSaveCurrentAsPreset={(name) => {
          const next = saveFilterPreset({ id: `pr-${Date.now().toString(36)}`, name, methodFilter, statusFilter, typeFilter, bodyQuery, ...highlight });
          setPresets(next);
        }}
        onDeletePreset={(id) => { setPresets(deleteFilterPreset(id)); if (activePresetId === id) setActivePresetId(null); }}
        selectedEntryId={selectedId}
        selectedEntryNote={selectedId ? (notes[selectedId] ?? "") : ""}
        onSaveEntryNote={(eid, text) => setNotes(saveProxyNote(eid, text))}
      />

      <div ref={listRef} className="flex-1 overflow-y-auto p-2">
        {filtered.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-500">{dict.proxyEmpty}</div>
        ) : viewMode === "flat" ? (
          <div style={{ height: `${virtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
            {virtualizer.getVirtualItems().map((row) => {
              const entry = filtered[row.index];
              if (!entry) return null;
              return renderRow(entry, {
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${row.start}px)`,
              });
            })}
          </div>
        ) : (
          <div className="space-y-1.5">
            {groupedByHost.map(([host, items]) => {
              const collapsed = collapsedHosts.has(host);
              return (
                <div key={host} className="rounded-lg border border-slate-800/80 bg-slate-900/30">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedHosts((prev) => {
                        const next = new Set(prev);
                        if (next.has(host)) next.delete(host);
                        else next.add(host);
                        return next;
                      })
                    }
                    className="w-full px-2 py-1.5 flex items-center gap-1.5 text-xs font-mono text-slate-200 hover:bg-slate-800/40 cursor-pointer"
                  >
                    {collapsed ? <ChevronRight className="w-3.5 h-3.5 text-slate-500" /> : <ChevronDown className="w-3.5 h-3.5 text-slate-500" />}
                    <span className="font-semibold truncate">{host}</span>
                    <span className="ms-auto text-[10px] text-slate-500">{items.length}</span>
                  </button>
                  {!collapsed && <div className="px-1 pb-1 space-y-0.5">{items.map((e) => renderRow(e))}</div>}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {ctxMenu && (
        <ProxyTrafficContextMenu
          dict={dict}
          entry={ctxMenu.entry}
          x={ctxMenu.x}
          y={ctxMenu.y}
          onAction={(action, target) => {
            if (action === "focus_host") {
              const host = extractEntryHost(target);
              if (host) {
                setFocusEnabled(true);
                setFocusedHosts((prev) => (prev.includes(host) ? prev : [...prev, host]));
              }
            } else {
              onContextAction?.(action, target);
            }
          }}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
