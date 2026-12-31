import { AlertCircle, Check, Copy, Sparkles, Variable } from "lucide-react";
import { useEffect, useState } from "react";
import type { I18nDict } from "../../i18n";

export type IntelliSenseKind =
  | "variable"
  | "dynamic"
  | "header"
  | "keyword"
  | "table"
  | "column"
  | "field"
  | "snippet"
  | "graphql"
  | "script"
  | "method"
  | (string & {});

export interface IntelliSenseItem {
  label: string;
  insertText: string;
  kind: IntelliSenseKind;
  detail?: string;
  previewValue?: string;
}

export interface HoverVarInfo {
  name: string;
  value: string;
  found: boolean;
  scope?: string;
}

export interface IntelliSenseOverlayProps {
  dict: I18nDict;
  open: boolean;
  suggestions: IntelliSenseItem[];
  hoverPreview?: HoverVarInfo | null;
  selectedIndex?: number;
  position?: { top: number; left: number };
  onSelect: (item: IntelliSenseItem) => void;
  onClose: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

const KIND_BADGE: Record<string, { tag: string; cls: string }> = {
  variable: { tag: "VAR", cls: "bg-indigo-950 text-indigo-300 border-indigo-500/40" },
  dynamic: { tag: "DYN", cls: "bg-purple-950 text-purple-300 border-purple-500/40" },
  header: { tag: "HDR", cls: "bg-sky-950 text-sky-300 border-sky-500/40" },
  keyword: { tag: "KEY", cls: "bg-amber-950 text-amber-300 border-amber-500/40" },
  table: { tag: "TBL", cls: "bg-emerald-950 text-emerald-300 border-emerald-500/40" },
  column: { tag: "COL", cls: "bg-teal-950 text-teal-300 border-teal-500/40" },
  field: { tag: "FLD", cls: "bg-cyan-950 text-cyan-300 border-cyan-500/40" },
  snippet: { tag: "SNP", cls: "bg-slate-800 text-slate-300 border-slate-600/50" },
  graphql: { tag: "GQL", cls: "bg-pink-950 text-pink-300 border-pink-500/40" },
  method: { tag: "FN", cls: "bg-violet-950 text-violet-300 border-violet-500/40" },
  script: { tag: "JS", cls: "bg-amber-950 text-amber-300 border-amber-500/40" },
};

export function IntelliSenseOverlay({
  dict, open, suggestions, hoverPreview, selectedIndex = 0, position, onSelect, onClose,
}: IntelliSenseOverlayProps) {
  const [activeIdx, setActiveIdx] = useState(selectedIndex);
  const [copiedVar, setCopiedVar] = useState(false);

  useEffect(() => {
    setActiveIdx(Math.min(selectedIndex, Math.max(0, suggestions.length - 1)));
  }, [selectedIndex, suggestions.length]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (suggestions.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % suggestions.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
      } else if (e.key === "Enter" || e.key === "Tab") {
        const picked = suggestions[activeIdx];
        if (picked) {
          e.preventDefault();
          onSelect(picked);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, suggestions, activeIdx, onSelect, onClose]);

  if (!open || (suggestions.length === 0 && !hoverPreview)) return null;

  const posStyle = position
    ? { top: `${position.top}px`, left: `${position.left}px` }
    : undefined;

  const copyHoverValue = () => {
    if (!hoverPreview?.found) return;
    void navigator.clipboard?.writeText(hoverPreview.value);
    setCopiedVar(true);
    window.setTimeout(() => setCopiedVar(false), 1200);
  };

  return (
    <div
      style={posStyle}
      className={`${position ? "fixed" : "absolute left-0 top-full mt-1"} z-50 w-80 max-w-[92vw] rounded-xl border border-slate-700 bg-slate-950/95 backdrop-blur-sm shadow-2xl overflow-hidden text-xs text-slate-100`}
    >
      {hoverPreview && (
        <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/80 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] font-semibold text-indigo-300 inline-flex items-center gap-1 truncate">
              <Variable className="w-3.5 h-3.5 shrink-0" />
              <span>{`{{${hoverPreview.name}}}`}</span>
            </span>
            <div className="flex items-center gap-1 shrink-0">
              {hoverPreview.scope && (
                <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 font-mono text-[10px]">
                  {hoverPreview.scope}
                </span>
              )}
              {hoverPreview.found && (
                <button
                  type="button"
                  onMouseDown={(e) => { e.preventDefault(); copyHoverValue(); }}
                  className="p-0.5 text-slate-400 hover:text-indigo-300 cursor-pointer"
                  title={tr(dict, "copyBody", "Copy")}
                >
                  {copiedVar ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                </button>
              )}
            </div>
          </div>
          {hoverPreview.found ? (
            <div className="font-mono text-[11px] text-emerald-300 break-all line-clamp-2">
              {hoverPreview.value || tr(dict, "intelliEmptyVal", "(empty string)")}
            </div>
          ) : (
            <div className="text-[11px] text-amber-300 inline-flex items-center gap-1">
              <AlertCircle className="w-3 h-3 shrink-0" />
              <span>{tr(dict, "intelliUnresolvedVar", "Unresolved variable in active environment")}</span>
            </div>
          )}
        </div>
      )}

      {suggestions.length > 0 && (
        <div className="max-h-56 overflow-y-auto py-1">
          {suggestions.slice(0, 40).map((item, idx) => {
            const badge = KIND_BADGE[item.kind] ?? { tag: "SNP", cls: "bg-slate-800 text-slate-300 border-slate-600/50" };
            const active = idx === activeIdx;
            return (
              <button
                key={`${item.kind}-${item.label}-${idx}`}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(item);
                }}
                className={`w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 cursor-pointer ${
                  active ? "bg-indigo-600/30 text-white" : "text-slate-200 hover:bg-slate-900"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`px-1.5 py-0.2 rounded border font-mono text-[9px] font-semibold shrink-0 ${badge.cls}`}>
                    {badge.tag}
                  </span>
                  <span className="font-mono text-[11px] truncate">{item.label}</span>
                </div>
                <span className="font-mono text-[10px] text-slate-400 truncate max-w-[120px] shrink-0">
                  {item.previewValue ?? item.detail ?? ""}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="px-2.5 py-1 border-t border-slate-800 bg-slate-900/60 flex items-center justify-between text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <Sparkles className="w-3 h-3 text-indigo-400" />
          <span>{tr(dict, "intelliHintSelect", "Enter / Tab to insert")}</span>
        </span>
        <span>Esc</span>
      </div>
    </div>
  );
}
