import { ArrowLeftRight, CheckCircle2, Columns2, GitCompare, List, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { KeyValueItem } from "../../types/api";
import { formatBytes, formatMs, parseAndFormatJson, statusBadgeClass } from "../../utils/format";
import { computeLineDiff, type DiffLine } from "../../utils/textDiff";

export interface SplitCompareSnapshot {
  id?: string;
  label: string;
  envName?: string;
  method?: string;
  url?: string;
  status: number;
  statusText?: string;
  durationMs: number;
  sizeBytes: number;
  body: string;
  headers?: KeyValueItem[];
}

export interface SplitCompareDrawerProps {
  dict: I18nDict;
  locale?: Locale;
  open: boolean;
  left: SplitCompareSnapshot | null;
  right: SplitCompareSnapshot | null;
  snapshots?: SplitCompareSnapshot[];
  onSelectLeft?: (snapshot: SplitCompareSnapshot) => void;
  onSelectRight?: (snapshot: SplitCompareSnapshot) => void;
  onSwap?: () => void;
  onClose: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

interface SideRow {
  leftLine?: DiffLine;
  rightLine?: DiffLine;
}

function buildSideBySideRows(lines: DiffLine[]): SideRow[] {
  const rows: SideRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i]!;
    if (cur.type === "unchanged") {
      rows.push({ leftLine: cur, rightLine: cur });
      i++;
      continue;
    }
    const removed: DiffLine[] = [];
    const added: DiffLine[] = [];
    while (i < lines.length && lines[i]!.type === "removed") {
      removed.push(lines[i]!);
      i++;
    }
    while (i < lines.length && lines[i]!.type === "added") {
      added.push(lines[i]!);
      i++;
    }
    const pairCount = Math.max(removed.length, added.length);
    for (let k = 0; k < pairCount; k++) {
      rows.push({ leftLine: removed[k], rightLine: added[k] });
    }
  }
  return rows;
}

export function SplitCompareDrawer({
  dict, locale, open, left, right, snapshots = [], onSelectLeft, onSelectRight, onSwap, onClose,
}: SplitCompareDrawerProps) {
  const [viewMode, setViewMode] = useState<"split" | "unified">("split");
  const [prettyJson, setPrettyJson] = useState(true);
  const [changesOnly, setChangesOnly] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const leftText = useMemo(
    () => (!left ? "" : prettyJson ? parseAndFormatJson(left.body).formatted : left.body),
    [left, prettyJson],
  );
  const rightText = useMemo(
    () => (!right ? "" : prettyJson ? parseAndFormatJson(right.body).formatted : right.body),
    [right, prettyJson],
  );

  const diff = useMemo(() => computeLineDiff(leftText, rightText), [leftText, rightText]);
  const filteredLines = useMemo(
    () => (changesOnly ? diff.lines.filter((l) => l.type !== "unchanged") : diff.lines),
    [diff.lines, changesOnly],
  );
  const splitRows = useMemo(() => buildSideBySideRows(filteredLines), [filteredLines]);

  if (!open) return null;

  const latencyDelta = left && right ? Math.round((right.durationMs - left.durationMs) * 100) / 100 : 0;
  const sizeDelta = left && right ? right.sizeBytes - left.sizeBytes : 0;
  const statusChanged = Boolean(left && right && left.status !== right.status);

  const renderSelect = (
    current: SplitCompareSnapshot | null,
    onSelect?: (s: SplitCompareSnapshot) => void,
    placeholder?: string,
  ) => (
    <select
      value={current?.id ?? current?.label ?? ""}
      onChange={(e) => {
        const picked = snapshots.find((s) => (s.id ?? s.label) === e.target.value);
        if (picked && onSelect) onSelect(picked);
      }}
      className="px-2 py-1 text-xs rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 max-w-[220px]"
    >
      {!current && <option value="">{placeholder}</option>}
      {snapshots.map((s) => {
        const key = s.id ?? s.label;
        return (
          <option key={key} value={key} className="bg-slate-900">
            {s.label}{s.envName ? ` (${s.envName})` : ""} · {s.status}
          </option>
        );
      })}
    </select>
  );

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-6xl h-[85vh] rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl flex flex-col overflow-hidden text-xs text-slate-100">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <GitCompare className="w-4 h-4 text-indigo-400" />
            <span className="font-semibold text-sm">{tr(dict, "splitCompareTitle", "Side-by-Side Response Compare")}</span>
            {snapshots.length > 0 && onSelectLeft && renderSelect(left, onSelectLeft, tr(dict, "splitPickLeft", "Left Snapshot"))}
            {onSwap && (
              <button
                type="button"
                onClick={onSwap}
                title={tr(dict, "splitSwap", "Swap Left / Right")}
                className="p-1.5 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500 cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
              </button>
            )}
            {snapshots.length > 0 && onSelectRight && renderSelect(right, onSelectRight, tr(dict, "splitPickRight", "Right Snapshot"))}
          </div>

          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-300 cursor-pointer">
              <input type="checkbox" checked={prettyJson} onChange={(e) => setPrettyJson(e.target.checked)} className="accent-indigo-500" />
              <span>{tr(dict, "splitPrettyJson", "Pretty JSON")}</span>
            </label>
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-300 cursor-pointer">
              <input type="checkbox" checked={changesOnly} onChange={(e) => setChangesOnly(e.target.checked)} className="accent-indigo-500" />
              <span>{tr(dict, "splitChangesOnly", "Changes Only")}</span>
            </label>
            <div className="inline-flex rounded-md border border-slate-700 overflow-hidden">
              <button
                type="button"
                onClick={() => setViewMode("split")}
                className={`px-2 py-1 inline-flex items-center gap-1 cursor-pointer ${viewMode === "split" ? "bg-indigo-500 text-white" : "bg-slate-900 text-slate-400"}`}
              >
                <Columns2 className="w-3 h-3" /><span>{tr(dict, "splitModeSide", "Split")}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("unified")}
                className={`px-2 py-1 inline-flex items-center gap-1 cursor-pointer ${viewMode === "unified" ? "bg-indigo-500 text-white" : "bg-slate-900 text-slate-400"}`}
              >
                <List className="w-3 h-3" /><span>{tr(dict, "splitModeUnified", "Unified")}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={tr(dict, "close", "Close")}
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {left && right && (
          <div className="px-4 py-2 border-b border-slate-800 bg-slate-900/50 flex items-center justify-between gap-2 flex-wrap font-mono text-[11px]">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-slate-400">{left.label}:</span>
              <span className={`px-1.5 py-0.5 rounded border ${statusBadgeClass(left.status)}`}>{left.status}</span>
              <span className="text-slate-300">{formatMs(left.durationMs, locale)}</span>
              <span className="text-slate-400">{formatBytes(left.sizeBytes, locale)}</span>
              <span className="text-slate-600">→</span>
              <span className="text-slate-400">{right.label}:</span>
              <span className={`px-1.5 py-0.5 rounded border ${statusBadgeClass(right.status)}`}>{right.status}</span>
              <span className="text-slate-300">{formatMs(right.durationMs, locale)}</span>
              <span className="text-slate-400">{formatBytes(right.sizeBytes, locale)}</span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className={`px-2 py-0.5 rounded border ${statusChanged ? "border-amber-500/40 bg-amber-950/60 text-amber-300" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
                Status: {statusChanged ? `${left.status} → ${right.status}` : "Match"}
              </span>
              <span className={`px-2 py-0.5 rounded border ${latencyDelta > 0 ? "border-rose-500/40 bg-rose-950/50 text-rose-300" : "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"}`}>
                Δ Time: {latencyDelta >= 0 ? "+" : ""}{latencyDelta} ms
              </span>
              <span className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-sky-300">
                Δ Size: {sizeDelta >= 0 ? "+" : "-"}{formatBytes(Math.abs(sizeDelta), locale)}
              </span>
              <span className="px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-950 text-emerald-400">+{diff.added}</span>
              <span className="px-2 py-0.5 rounded border border-rose-500/30 bg-rose-950 text-rose-400">-{diff.removed}</span>
            </div>
          </div>
        )}

        {!left || !right ? (
          <div className="flex-1 flex items-center justify-center text-slate-400 p-6">
            {tr(dict, "splitNeedTwo", "Select both Left and Right response snapshots to compare.")}
          </div>
        ) : diff.identical ? (
          <div className="flex-1 flex items-center justify-center gap-2 text-emerald-400 p-6">
            <CheckCircle2 className="w-4 h-4" />
            <span>{tr(dict, "splitIdentical", "Both response bodies are identical.")}</span>
          </div>
        ) : viewMode === "split" ? (
          <div className="flex-1 overflow-auto font-mono text-[11px] leading-5">
            {splitRows.slice(0, 3000).map((row, idx) => (
              <div key={idx} className="grid grid-cols-2 border-b border-slate-900/80">
                <div className={`px-2 py-0.5 flex gap-2 border-r border-slate-800 whitespace-pre-wrap break-all ${row.leftLine?.type === "removed" ? "bg-rose-950/50 text-rose-200" : "text-slate-300"}`}>
                  <span className="w-9 shrink-0 text-right text-slate-500 select-none">{row.leftLine?.oldLineNum ?? ""}</span>
                  <span className="w-3 shrink-0 select-none text-rose-400">{row.leftLine?.type === "removed" ? "-" : ""}</span>
                  <span className="flex-1">{row.leftLine?.text ?? ""}</span>
                </div>
                <div className={`px-2 py-0.5 flex gap-2 whitespace-pre-wrap break-all ${row.rightLine?.type === "added" ? "bg-emerald-950/50 text-emerald-200" : "text-slate-300"}`}>
                  <span className="w-9 shrink-0 text-right text-slate-500 select-none">{row.rightLine?.newLineNum ?? ""}</span>
                  <span className="w-3 shrink-0 select-none text-emerald-400">{row.rightLine?.type === "added" ? "+" : ""}</span>
                  <span className="flex-1">{row.rightLine?.text ?? ""}</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex-1 overflow-auto font-mono text-[11px] leading-5">
            {filteredLines.slice(0, 3000).map((line, idx) => (
              <div
                key={idx}
                className={`px-3 py-0.5 flex gap-2 whitespace-pre-wrap break-all ${
                  line.type === "added"
                    ? "bg-emerald-950/50 text-emerald-200"
                    : line.type === "removed"
                      ? "bg-rose-950/50 text-rose-200"
                      : "text-slate-300"
                }`}
              >
                <span className="w-9 shrink-0 text-right text-slate-500 select-none">{line.oldLineNum ?? ""}</span>
                <span className="w-9 shrink-0 text-right text-slate-500 select-none">{line.newLineNum ?? ""}</span>
                <span className="w-3 shrink-0 select-none">{line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}</span>
                <span className="flex-1">{line.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
