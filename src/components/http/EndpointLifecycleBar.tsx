import { Boxes, Camera, Check, History, RotateCcw, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { HttpRequestSpec } from "../../types/api";
import type { EndpointLifecycleStatus, EndpointRevision } from "../../types/v050";

export interface EndpointLifecycleBarProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  status: EndpointLifecycleStatus;
  revisions: EndpointRevision[];
  onStatusChange: (status: EndpointLifecycleStatus) => void;
  onSaveSnapshot: (note: string) => void;
  onRestoreRevision: (revision: EndpointRevision) => void;
  onOpenSchemaModels: () => void;
  onOpenAiAssistant: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

const STATUS_META: Record<EndpointLifecycleStatus, { key: string; fb: string; cls: string; dot: string }> = {
  developing: { key: "lifecycleDeveloping", fb: "Developing", cls: "bg-indigo-950 text-indigo-300 border-indigo-500/40", dot: "bg-indigo-400" },
  testing: { key: "lifecycleTesting", fb: "Testing", cls: "bg-amber-950 text-amber-300 border-amber-500/40", dot: "bg-amber-400" },
  published: { key: "lifecyclePublished", fb: "Published", cls: "bg-emerald-950 text-emerald-300 border-emerald-500/40", dot: "bg-emerald-400" },
  deprecated: { key: "lifecycleDeprecated", fb: "Deprecated", cls: "bg-rose-950 text-rose-300 border-rose-500/40", dot: "bg-rose-400" },
};
const STATUS_ORDER: readonly EndpointLifecycleStatus[] = ["developing", "testing", "published", "deprecated"];

function bodySummary(req: HttpRequestSpec): string {
  const b = req.body;
  if (b.mode === "none") return "none";
  if (b.mode === "json" || b.mode === "raw") return `${b.mode} (${b.content.length}B)`;
  if (b.mode === "graphql") return `graphql (${b.query.length}B)`;
  return `${b.mode} (${b.fields.length})`;
}

function buildDiff(snap: HttpRequestSpec, curr: HttpRequestSpec) {
  const rows: [string, string, string][] = [
    ["Method", snap.method, curr.method],
    ["URL", snap.url || "-", curr.url || "-"],
    ["Params", String(snap.params.filter((p) => p.enabled).length), String(curr.params.filter((p) => p.enabled).length)],
    ["Headers", String(snap.headers.filter((h) => h.enabled).length), String(curr.headers.filter((h) => h.enabled).length)],
    ["Auth", snap.auth.type, curr.auth.type],
    ["Body", bodySummary(snap), bodySummary(curr)],
    ["Assertions", String(snap.assertions.length), String(curr.assertions.length)],
    ["Scripts", `${(snap.preRequestScript?.length ?? 0) + (snap.postResponseScript?.length ?? 0)}B`, `${(curr.preRequestScript?.length ?? 0) + (curr.postResponseScript?.length ?? 0)}B`],
  ];
  return rows.map(([label, before, after]) => ({ label, before, after, changed: before !== after }));
}

function fmtTs(ts: number): string {
  try { return new Date(ts).toLocaleString(undefined, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); }
  catch { return String(ts); }
}

export function EndpointLifecycleBar({
  dict, request, status, revisions, onStatusChange, onSaveSnapshot,
  onRestoreRevision, onOpenSchemaModels, onOpenAiAssistant,
}: EndpointLifecycleBarProps) {
  const [openHistory, setOpenHistory] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sorted = useMemo(() => [...revisions].sort((a, b) => b.timestampMs - a.timestampMs), [revisions]);
  const activeRev = useMemo(() => sorted.find((r) => r.id === selectedId) ?? sorted[0] ?? null, [sorted, selectedId]);
  const diffRows = useMemo(() => (activeRev ? buildDiff(activeRev.snapshot, request) : []), [activeRev, request]);

  useEffect(() => {
    if (!openHistory) return;
    const onDoc = (e: MouseEvent) => { if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpenHistory(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenHistory(false); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [openHistory]);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const triggerSave = (customNote?: string) => {
    onSaveSnapshot((customNote ?? note).trim() || `${request.method} ${request.name || "Snapshot"}`);
    setNote("");
    setJustSaved(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setJustSaved(false), 1400);
  };

  const meta = STATUS_META[status] ?? STATUS_META.developing;

  return (
    <div ref={wrapRef} className="relative flex items-center justify-between gap-2 flex-wrap px-3 py-1.5 border-b border-slate-800/80 bg-slate-950/60 text-[11px]">
      <div className="flex items-center gap-1.5 flex-wrap">
        <label className={`inline-flex items-center gap-1.5 h-6 px-2 rounded-full border font-semibold ${meta.cls}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
          <select aria-label={tr(dict, "lifecycleStatusLabel", "Endpoint Lifecycle Status")} value={status} onChange={(e) => onStatusChange(e.target.value as EndpointLifecycleStatus)} className="bg-transparent outline-none cursor-pointer text-[11px] font-semibold pr-1">
            {STATUS_ORDER.map((st) => (
              <option key={st} value={st} className="bg-slate-900 text-slate-100">{tr(dict, STATUS_META[st].key, STATUS_META[st].fb)}</option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => triggerSave("")} className="h-6 px-2 rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 hover:text-indigo-300 inline-flex items-center gap-1 cursor-pointer">
          {justSaved ? <Check className="w-3 h-3 text-emerald-400" /> : <Camera className="w-3 h-3 text-indigo-400" />}
          <span>{justSaved ? tr(dict, "lifecycleSaved", "Saved") : tr(dict, "lifecycleSaveSnapshot", "Save Snapshot")}</span>
        </button>
        <button type="button" aria-expanded={openHistory} onClick={() => setOpenHistory((v) => !v)} className={`h-6 px-2 rounded-md border inline-flex items-center gap-1 cursor-pointer ${openHistory ? "border-indigo-500 bg-indigo-950 text-indigo-200" : "border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60"}`}>
          <History className="w-3 h-3 text-indigo-400" />
          <span>{tr(dict, "lifecycleHistory", "History")} ({sorted.length})</span>
        </button>
      </div>

      <div className="flex items-center gap-1.5">
        <button type="button" onClick={onOpenSchemaModels} className="h-6 px-2 rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 hover:text-indigo-300 inline-flex items-center gap-1 cursor-pointer">
          <Boxes className="w-3 h-3 text-emerald-400" />
          <span>{tr(dict, "schemaModelsBtn", "Schema Models")}</span>
        </button>
        <button type="button" onClick={onOpenAiAssistant} className="h-6 px-2.5 rounded-md border border-indigo-500/50 bg-indigo-950/80 text-indigo-200 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-1 font-semibold cursor-pointer">
          <Sparkles className="w-3 h-3" />
          <span>{tr(dict, "aiAssistBtn", "AI Assistant")}</span>
        </button>
      </div>

      {openHistory && (
        <div className="absolute left-3 top-full mt-1.5 z-40 w-[min(92vw,640px)] rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col">
          <div className="px-3 py-2 border-b border-slate-800 bg-slate-950/70 flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-indigo-400" />
              <span>{tr(dict, "lifecycleHistoryTitle", "Endpoint Revision History")}</span>
            </span>
            <button type="button" aria-label={dict.close} onClick={() => setOpenHistory(false)} className="p-0.5 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-3.5 h-3.5" /></button>
          </div>
          <div className="px-3 py-2 border-b border-slate-800 flex items-center gap-1.5">
            <input value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") triggerSave(); }} placeholder={tr(dict, "lifecycleNotePh", "Revision note (optional)...")} aria-label={tr(dict, "lifecycleNotePh", "Revision note")} className="flex-1 h-7 px-2 rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
            <button type="button" onClick={() => triggerSave()} className="h-7 px-2.5 rounded bg-indigo-500 hover:bg-indigo-600 text-white font-semibold cursor-pointer">{tr(dict, "lifecycleSaveSnapshot", "Save Snapshot")}</button>
          </div>
          {sorted.length === 0 ? (
            <div className="p-6 text-center text-slate-500">{tr(dict, "lifecycleNoRevisions", "No snapshots yet. Save a snapshot to track endpoint changes.")}</div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-12 max-h-72 divide-y sm:divide-y-0 sm:divide-x divide-slate-800">
              <div className="sm:col-span-5 overflow-y-auto p-2 space-y-1 bg-slate-950/40">
                {sorted.map((rev) => (
                  <button key={rev.id} type="button" onClick={() => setSelectedId(rev.id)} className={`w-full text-left p-2 rounded-lg border cursor-pointer space-y-0.5 ${activeRev?.id === rev.id ? "border-indigo-500 bg-indigo-950/60" : "border-slate-800 bg-slate-900/70 hover:border-slate-700"}`}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-slate-100 truncate">{rev.note || tr(dict, "lifecycleUntitledRev", "Snapshot")}</span>
                      <span className="text-[10px] font-mono text-slate-400 shrink-0">{fmtTs(rev.timestampMs)}</span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 truncate">{rev.snapshot.method} {rev.snapshot.url || "/"} · {rev.author || "local"}</div>
                  </button>
                ))}
              </div>
              <div className="sm:col-span-7 overflow-y-auto p-2.5 space-y-2">
                {activeRev && (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{tr(dict, "lifecycleDiffSummary", "Snapshot vs Current")}</span>
                      <button type="button" onClick={() => { onRestoreRevision(activeRev); setOpenHistory(false); }} className="h-6 px-2.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                        <RotateCcw className="w-3 h-3" /><span>{tr(dict, "lifecycleRestoreBtn", "Restore")}</span>
                      </button>
                    </div>
                    <table className="w-full text-[10px] font-mono border-collapse">
                      <thead><tr className="text-slate-500 border-b border-slate-800 text-left"><th className="py-1 pr-2">Field</th><th className="py-1 pr-2">Snapshot</th><th className="py-1">Current</th></tr></thead>
                      <tbody>
                        {diffRows.map((row) => (
                          <tr key={row.label} className={`border-b last:border-b-0 border-slate-800/70 ${row.changed ? "bg-amber-950/30" : ""}`}>
                            <td className="py-1 pr-2 text-slate-400">{row.label}</td>
                            <td className={`py-1 pr-2 truncate max-w-28 ${row.changed ? "text-amber-300" : "text-slate-300"}`} title={row.before}>{row.before}</td>
                            <td className={`py-1 truncate max-w-28 ${row.changed ? "text-emerald-300" : "text-slate-300"}`} title={row.after}>{row.after}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
