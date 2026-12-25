import { AlertTriangle, FileDiff, FolderOpen, GitCompareArrows, RotateCcw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { CollectionFile } from "../../types/api";
import type { SpecDiffReport, SpecDiffSeverity } from "../../types/v028";
import { methodBadgeClass } from "../../utils/format";
import { diffCollectionAgainstSpec } from "../../utils/specDiff";

export interface SpecDiffViewProps {
  dict: I18nDict;
  collection: CollectionFile;
  onNotify: (msg: string) => void;
}

type FilterMode = "all" | SpecDiffSeverity;

const SEVERITIES: readonly SpecDiffSeverity[] = ["breaking", "added", "removed", "modified", "unchanged"];

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

function severityStyle(sev: SpecDiffSeverity): string {
  switch (sev) {
    case "breaking": return "bg-rose-950 text-rose-300 border-rose-500/50";
    case "removed": return "bg-rose-950/70 text-rose-400 border-rose-500/30";
    case "added": return "bg-emerald-950 text-emerald-400 border-emerald-500/40";
    case "modified": return "bg-amber-950 text-amber-300 border-amber-500/40";
    case "unchanged": return "bg-slate-800 text-slate-400 border-slate-700";
  }
}

function severityLabel(dict: I18nDict, sev: SpecDiffSeverity): string {
  switch (sev) {
    case "breaking": return tr(dict, "specDiffBreaking", "Breaking");
    case "added": return tr(dict, "specDiffAdded", "Added");
    case "removed": return tr(dict, "specDiffRemoved", "Removed");
    case "modified": return tr(dict, "specDiffModified", "Modified");
    case "unchanged": return tr(dict, "specDiffUnchanged", "Unchanged");
  }
}

export function SpecDiffView({ dict, collection, onNotify }: SpecDiffViewProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [rawSpec, setRawSpec] = useState("");
  const [report, setReport] = useState<SpecDiffReport | null>(null);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [error, setError] = useState<string | null>(null);

  const handleLoadFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      setRawSpec(await file.text());
      setError(null);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setError(msg);
      onNotify(msg);
    }
  };

  const handleCompare = () => {
    if (!rawSpec.trim()) return;
    try {
      setReport(diffCollectionAgainstSpec(collection, rawSpec));
      setFilter("all");
      setError(null);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setError(msg);
      setReport(null);
      onNotify(msg);
    }
  };

  const filteredItems = useMemo(() => {
    if (!report) return [];
    return filter === "all" ? report.items : report.items.filter((i) => i.severity === filter);
  }, [report, filter]);

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <FileDiff className="w-4 h-4 text-indigo-400" />
            <span>{tr(dict, "specDiffTitle", "API Spec Diff")}</span>
            <span className="text-[11px] font-normal text-slate-400">({collection.name})</span>
          </div>
          <p className="text-[11px] text-slate-400">
            {tr(dict, "specDiffHint", "Compare this collection against an OpenAPI, Swagger, or Postman specification to spot breaking changes.")}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <input ref={fileRef} type="file" accept=".json,.yaml,.yml" className="hidden" onChange={(e) => { void handleLoadFile(e.target.files?.[0]); e.target.value = ""; }} />
          <button type="button" onClick={() => fileRef.current?.click()} className="h-7 px-2.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
            <FolderOpen className="w-3.5 h-3.5 text-indigo-400" />
            <span>{tr(dict, "specDiffUpload", "Load Spec File")}</span>
          </button>
          {(rawSpec || report) && (
            <button type="button" onClick={() => { setRawSpec(""); setReport(null); setError(null); }} className="h-7 px-2 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-100 inline-flex items-center gap-1 cursor-pointer">
              <RotateCcw className="w-3 h-3" />
              <span>{tr(dict, "specDiffClear", "Clear")}</span>
            </button>
          )}
        </div>
      </div>

      <textarea
        rows={6}
        value={rawSpec}
        onChange={(e) => { setRawSpec(e.target.value); if (error) setError(null); }}
        placeholder={tr(dict, "specDiffPlaceholder", "Paste OpenAPI 3.0, Swagger 2.0, or Postman v2.1 JSON / YAML here...")}
        aria-label={tr(dict, "specDiffTitle", "API Spec Diff")}
        className="w-full p-2.5 font-mono text-[11px] rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-y"
      />

      <div className="flex items-center justify-between gap-2 flex-wrap">
        {report ? (
          <span className="text-[11px] text-slate-400 font-mono">
            {tr(dict, "specDiffFormat", "Detected format")}: <strong className="text-indigo-300">{report.sourceFormat}</strong>
          </span>
        ) : <span />}
        <button type="button" disabled={!rawSpec.trim()} onClick={handleCompare} className="h-8 px-3.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
          <GitCompareArrows className="w-3.5 h-3.5" />
          <span>{tr(dict, "specDiffCompare", "Compare Spec")}</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 font-mono text-[11px] break-all">
          {error}
        </div>
      )}

      {report && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setFilter("all")}
              className={`px-2 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
                filter === "all" ? "bg-indigo-500 text-white border-indigo-500" : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/50"
              }`}
            >
              {tr(dict, "specDiffAll", "All")} ({report.items.length})
            </button>
            {SEVERITIES.map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setFilter(sev)}
                className={`px-2 py-1 rounded-md border text-[11px] font-mono font-medium cursor-pointer ${
                  filter === sev ? `ring-1 ring-indigo-400 ${severityStyle(sev)}` : `${severityStyle(sev)} opacity-85 hover:opacity-100`
                }`}
              >
                {severityLabel(dict, sev)}: {report.summary[sev] ?? 0}
              </button>
            ))}
          </div>

          {filteredItems.length === 0 ? (
            <div className="p-6 text-center text-slate-500 border border-dashed border-slate-800 rounded-lg">
              {report.items.length === 0
                ? tr(dict, "specDiffEmptyResult", "No endpoints found to compare.")
                : tr(dict, "specDiffNoMatches", "No endpoints match the selected filter.")}
            </div>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-0.5">
              {filteredItems.map((item) => (
                <div key={item.key} className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(item.method)}`}>
                        {item.method}
                      </span>
                      <span className="font-mono text-slate-100 truncate">{item.path}</span>
                      {item.name && <span className="text-[11px] text-slate-400 truncate">· {item.name}</span>}
                    </div>
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold inline-flex items-center gap-1 shrink-0 ${severityStyle(item.severity)}`}>
                      {item.severity === "breaking" && <AlertTriangle className="w-3 h-3" />}
                      <span>{severityLabel(dict, item.severity)}</span>
                    </span>
                  </div>
                  {item.details.length > 0 && (
                    <ul className="space-y-0.5 pl-4 list-disc text-[11px] text-slate-300 font-mono">
                      {item.details.map((d, idx) => <li key={`${item.key}-${idx}`} className="break-words">{d}</li>)}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
