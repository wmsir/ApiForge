import { CheckCircle2, Copy, Download, GitCompare, ListChecks, XCircle } from "lucide-react";
import { useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { CollectionRunProgress, CollectionRunReport } from "../../types/api";
import { formatMs, methodBadgeClass, statusBadgeClass } from "../../utils/format";
import { RunnerIterationCompare } from "./RunnerIterationCompare";

interface RunnerResultsPanelProps {
  dict: I18nDict;
  locale: Locale;
  running: boolean;
  progress: CollectionRunProgress | null;
  report: CollectionRunReport | null;
  reportFormat: "markdown" | "junit";
  onReportFormatChange: (fmt: "markdown" | "junit") => void;
  onCopyReport: () => void;
  onSaveReport: () => void;
  onNotify?: (msg: string) => void;
}

export function RunnerResultsPanel({
  dict,
  locale,
  running,
  progress,
  report,
  reportFormat,
  onReportFormatChange,
  onCopyReport,
  onSaveReport,
  onNotify,
}: RunnerResultsPanelProps) {
  const [viewMode, setViewMode] = useState<"steps" | "compare">("steps");
  const tr = (k: string, fb: string) => (dict as Record<string, string>)[k] || fb;
  return (
    <div className="lg:col-span-8 flex flex-col min-h-0 bg-slate-950/40">
      {running && (
        <div className="p-4 border-b border-slate-800 text-xs text-indigo-300 flex items-center justify-between">
          <span>
            {dict.runnerRunning}{" "}
            {progress
              ? `[${progress.stepIndex + 1}/${progress.totalSteps}] ${progress.requestName}`
              : ""}
          </span>
          {progress && <span className="font-mono">{formatMs(progress.durationMs, locale)}</span>}
        </div>
      )}

      {!report && !running && (
        <div className="flex-1 flex items-center justify-center p-6 text-xs text-slate-500 text-center">
          {dict.runnerNoResult}
        </div>
      )}

      {report && (
        <>
          <div className="p-3 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap text-xs font-mono">
              <span className="px-2 py-1 rounded bg-emerald-950 text-emerald-400 border border-emerald-500/30">
                {dict.runnerPassed}: {report.passedSteps}/{report.totalSteps}
              </span>
              <span className="px-2 py-1 rounded bg-rose-950 text-rose-400 border border-rose-500/30">
                {dict.runnerFailed}: {report.failedSteps}
              </span>
              <span className="px-2 py-1 rounded bg-slate-800 text-slate-200">
                {dict.runnerAssertions}: {report.passedAssertions}/{report.totalAssertions}
              </span>
              <span className="px-2 py-1 rounded bg-slate-800 text-slate-200">
                {dict.runnerDuration}: {formatMs(report.totalDurationMs, locale)}
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="inline-flex rounded border border-slate-700 bg-slate-950 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setViewMode("steps")}
                  className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${
                    viewMode === "steps" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <ListChecks className="w-3 h-3" />
                  <span>{tr("runnerStepsView", "Steps")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("compare")}
                  className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${
                    viewMode === "compare" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <GitCompare className="w-3 h-3" />
                  <span>{tr("runnerCompareTitle", "Compare & HTML")}</span>
                </button>
              </div>
              <select
                value={reportFormat}
                onChange={(e) => onReportFormatChange(e.target.value as "markdown" | "junit")}
                className="h-7 px-2 text-xs rounded border border-slate-700 bg-slate-950 text-slate-200"
              >
                <option value="markdown">{dict.runnerExportMd}</option>
                <option value="junit">{dict.runnerExportJunit}</option>
              </select>
              <button
                type="button"
                onClick={onCopyReport}
                className="h-7 px-2.5 text-xs rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                <span>{dict.runnerCopyReport}</span>
              </button>
              <button
                type="button"
                onClick={onSaveReport}
                className="h-7 px-2.5 text-xs rounded bg-indigo-500 hover:bg-indigo-600 text-white font-medium flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>{dict.runnerSaveReport}</span>
              </button>
            </div>
          </div>

          {viewMode === "compare" ? (
            <div className="flex-1 overflow-y-auto p-3">
              <RunnerIterationCompare dict={dict} report={report} onNotify={onNotify} />
            </div>
          ) : (
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {report.steps.map((s) => (
              <div
                key={`${s.requestId}-${s.stepIndex}`}
                className={`p-3 rounded-lg border space-y-2 ${
                  s.passed
                    ? "border-emerald-500/30 bg-emerald-950/20"
                    : "border-rose-500/30 bg-rose-950/20"
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    {s.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                    )}
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${methodBadgeClass(s.method)}`}
                    >
                      {s.method}
                    </span>
                    <span className="font-semibold text-slate-100">{s.requestName}</span>
                    <span className="font-mono text-[11px] text-slate-400 truncate">
                      {s.resolvedUrl}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[11px]">
                    {s.status !== null && (
                      <span className={`px-1.5 py-0.5 rounded border ${statusBadgeClass(s.status)}`}>
                        {s.status}
                      </span>
                    )}
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">
                      {formatMs(s.durationMs, locale)}
                    </span>
                  </div>
                </div>

                {s.error && (
                  <div className="text-[11px] font-mono text-rose-300 bg-rose-950/60 px-2 py-1 rounded">
                    {s.error}
                  </div>
                )}

                {s.extractedVars.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap text-[11px] font-mono">
                    {s.extractedVars.map((ex) => (
                      <span
                        key={ex.extractorId}
                        className={`px-2 py-0.5 rounded border ${
                          ex.matched
                            ? "bg-indigo-950 text-indigo-300 border-indigo-500/30"
                            : "bg-slate-900 text-slate-400 border-slate-700"
                        }`}
                      >
                        {ex.targetVar} = {ex.matched ? ex.value : dict.extractNoMatch}
                      </span>
                    ))}
                  </div>
                )}

                {s.assertions.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap text-[11px] font-mono">
                    {s.assertions.map((a) => (
                      <span
                        key={a.ruleId}
                        className={`px-2 py-0.5 rounded border ${
                          a.passed
                            ? "bg-emerald-950/60 text-emerald-300 border-emerald-500/30"
                            : "bg-rose-950/60 text-rose-300 border-rose-500/30"
                        }`}
                      >
                        {a.passed ? "✓" : "✗"} {a.kind} ({a.actual})
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          )}
        </>
      )}
    </div>
  );
}
