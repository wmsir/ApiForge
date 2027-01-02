import { AlertCircle, ArrowLeftRight, CheckCircle2, Download, FileCode2, GitCompare, Layers, XCircle } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import type { AssertionResult, CollectionRunReport, CollectionRunStepResult } from "../../types/api";
import { formatBytes, formatMs, methodBadgeClass, statusBadgeClass } from "../../utils/format";
import { generateHtmlTestReport } from "../../utils/htmlReportExport";

export interface RunnerIterationCompareProps {
  dict: I18nDict;
  report: CollectionRunReport;
  onNotify?: (msg: string) => void;
}

interface ParsedStep { step: CollectionRunStepResult; iteration: number; baseName: string; label: string; }
interface IterationGroup { iteration: number; steps: ParsedStep[]; passed: number; failed: number; totalDurationMs: number; }

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const FOCUS = "focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-1";

function parseReportSteps(steps: CollectionRunStepResult[]): ParsedStep[] {
  const seen = new Map<string, number>();
  return steps.map((step) => {
    const m = /^\[#(\d+)\]\s*(.*)$/.exec(step.requestName);
    const iteration = m ? Number(m[1]) || 1 : (seen.get(step.requestId) ?? 0) + 1;
    if (!m) seen.set(step.requestId, iteration);
    const baseName = m ? (m[2] ?? "").trim() || step.requestName : step.requestName;
    return { step, iteration, baseName, label: `#${step.stepIndex + 1} [Iter ${iteration}] ${step.method} ${baseName}` };
  });
}

function groupByIteration(parsed: ParsedStep[]): IterationGroup[] {
  const map = new Map<number, ParsedStep[]>();
  for (const item of parsed) {
    const bucket = map.get(item.iteration);
    if (bucket) bucket.push(item);
    else map.set(item.iteration, [item]);
  }
  return Array.from(map.entries()).sort((a, b) => a[0] - b[0]).map(([iteration, items]) => ({
    iteration,
    steps: items,
    passed: items.filter((i) => i.step.passed).length,
    failed: items.filter((i) => !i.step.passed).length,
    totalDurationMs: items.reduce((acc, i) => acc + i.step.durationMs, 0),
  }));
}

function formatDeltaMs(delta: number): string {
  const rounded = Math.round(delta * 100) / 100;
  return rounded === 0 ? "0 ms" : `${rounded > 0 ? "+" : ""}${formatMs(rounded)}`;
}

function deltaToneClass(delta: number): string {
  if (delta > 0) return "text-amber-300 bg-amber-950/70 border-amber-500/40";
  if (delta < 0) return "text-emerald-300 bg-emerald-950/70 border-emerald-500/40";
  return "text-slate-300 bg-slate-800 border-slate-700";
}

function statusPillClass(status: number | null): string {
  return status !== null ? statusBadgeClass(status) : "text-rose-300 border-rose-500/40 bg-rose-950";
}

function mergeAssertions(left: AssertionResult[], right: AssertionResult[]) {
  const map = new Map<string, { key: string; kind: string; target: string; left?: AssertionResult; right?: AssertionResult }>();
  const keyOf = (a: AssertionResult, idx: number) => `${a.kind}:${a.target}:${a.expected}:${idx}`;
  left.forEach((a, i) => map.set(keyOf(a, i), { key: keyOf(a, i), kind: a.kind, target: a.target, left: a }));
  right.forEach((a, i) => {
    const k = keyOf(a, i);
    const ex = map.get(k);
    if (ex) ex.right = a;
    else map.set(k, { key: k, kind: a.kind, target: a.target, right: a });
  });
  return Array.from(map.values());
}

function renderAssertionCell(res?: AssertionResult) {
  if (!res) return "—";
  return (
    <span className={`inline-flex items-center gap-1 ${res.passed ? "text-emerald-300" : "text-rose-300"}`}>
      {res.passed ? <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" /> : <XCircle className="w-3.5 h-3.5" aria-hidden="true" />}
      <span>{res.passed ? "PASS" : "FAIL"} ({res.actual})</span>
    </span>
  );
}

export function RunnerIterationCompare({ dict, report, onNotify }: RunnerIterationCompareProps) {
  const leftSelectId = useId();
  const rightSelectId = useId();
  const themeSelectId = useId();
  const iterTableId = useId();
  const assertTableId = useId();

  const parsedSteps = useMemo(() => parseReportSteps(report.steps), [report.steps]);
  const iterGroups = useMemo(() => groupByIteration(parsedSteps), [parsedSteps]);

  const [mode, setMode] = useState<"steps" | "iterations">(iterGroups.length > 1 ? "iterations" : "steps");
  const [leftIdx, setLeftIdx] = useState(0);
  const [rightIdx, setRightIdx] = useState(() => (report.steps.length > 1 ? 1 : 0));
  const [leftIter, setLeftIter] = useState(() => iterGroups[0]?.iteration ?? 1);
  const [rightIter, setRightIter] = useState(() => iterGroups[1]?.iteration ?? iterGroups[0]?.iteration ?? 1);
  const [htmlTheme, setHtmlTheme] = useState<"dark" | "light">("dark");
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setMode(iterGroups.length > 1 ? "iterations" : "steps");
    setLeftIdx(0);
    setRightIdx(report.steps.length > 1 ? 1 : 0);
    setLeftIter(iterGroups[0]?.iteration ?? 1);
    setRightIter(iterGroups[1]?.iteration ?? iterGroups[0]?.iteration ?? 1);
  }, [report.runId, report.steps.length, iterGroups.length]);

  const safeLeftStep = parsedSteps[Math.min(leftIdx, Math.max(0, parsedSteps.length - 1))] ?? null;
  const safeRightStep = parsedSteps[Math.min(rightIdx, Math.max(0, parsedSteps.length - 1))] ?? null;
  const leftGroup = iterGroups.find((g) => g.iteration === leftIter) ?? iterGroups[0] ?? null;
  const rightGroup = iterGroups.find((g) => g.iteration === rightIter) ?? iterGroups[1] ?? iterGroups[0] ?? null;

  const iterPairs = useMemo(() => {
    if (!leftGroup || !rightGroup) return [];
    return Array.from({ length: Math.max(leftGroup.steps.length, rightGroup.steps.length) }, (_, i) => ({
      idx: i, left: leftGroup.steps[i], right: rightGroup.steps[i],
    }));
  }, [leftGroup, rightGroup]);

  const assertionDiffs = useMemo(
    () => (safeLeftStep && safeRightStep ? mergeAssertions(safeLeftStep.step.assertions, safeRightStep.step.assertions) : []),
    [safeLeftStep, safeRightStep]
  );

  const handleExportHtml = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const html = generateHtmlTestReport(report, { theme: htmlTheme });
      const stem = report.collectionName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "collection-report";
      const saved = await saveTextWithDialog(`${stem}-report.html`, html);
      if (saved) onNotify?.(tr(dict, "runnerHtmlSaved", `Saved HTML report: ${saved}`));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  const handleSwap = () => {
    if (mode === "iterations") { setLeftIter(rightIter); setRightIter(leftIter); }
    else { setLeftIdx(rightIdx); setRightIdx(leftIdx); }
  };

  const renderSelectors = () => {
    const isIter = mode === "iterations";
    const options = isIter
      ? iterGroups.map((g) => ({ value: g.iteration, text: `Iter #${g.iteration} (${g.passed}/${g.steps.length} pass · ${formatMs(g.totalDurationMs)})` }))
      : parsedSteps.map((p, idx) => ({ value: idx, text: p.label }));
    return (
      <div className="flex items-center gap-2 flex-wrap">
        <label htmlFor={leftSelectId} className="text-[11px] text-slate-400">{tr(dict, "runnerBaseline", "Run A")}</label>
        <select id={leftSelectId} value={isIter ? leftIter : leftIdx} onChange={(e) => (isIter ? setLeftIter(Number(e.target.value)) : setLeftIdx(Number(e.target.value)))} className={`h-7 px-2 text-xs font-mono rounded border border-slate-700 bg-slate-900 text-slate-100 max-w-[260px] ${FOCUS}`}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}
        </select>
        <button type="button" onClick={handleSwap} aria-label={tr(dict, "splitSwap", "Swap A and B")} className={`h-7 px-2 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500 cursor-pointer ${FOCUS}`}><ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" /></button>
        <label htmlFor={rightSelectId} className="text-[11px] text-slate-400">{tr(dict, "runnerTarget", "Run B")}</label>
        <select id={rightSelectId} value={isIter ? rightIter : rightIdx} onChange={(e) => (isIter ? setRightIter(Number(e.target.value)) : setRightIdx(Number(e.target.value)))} className={`h-7 px-2 text-xs font-mono rounded border border-slate-700 bg-slate-900 text-slate-100 max-w-[260px] ${FOCUS}`}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.text}</option>)}
        </select>
      </div>
    );
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-950/90 text-slate-100 flex flex-col min-h-0 overflow-hidden">
      <div className="px-3.5 py-2.5 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <GitCompare className="w-4 h-4 text-indigo-400 shrink-0" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-slate-100">{tr(dict, "runnerCompareTitle", "Iteration & Step Run Compare")}</h3>
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-md border border-slate-800 text-[11px]">
            <button type="button" aria-pressed={mode === "steps"} onClick={() => setMode("steps")} className={`px-2 py-0.5 rounded cursor-pointer ${FOCUS} ${mode === "steps" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              {tr(dict, "runnerCompareStepsTab", "Step vs Step")}
            </button>
            <button type="button" aria-pressed={mode === "iterations"} onClick={() => setMode("iterations")} className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${FOCUS} ${mode === "iterations" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              <Layers className="w-3 h-3" aria-hidden="true" /><span>{tr(dict, "runnerCompareItersTab", "Iterations")} ({iterGroups.length})</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <label htmlFor={themeSelectId} className="sr-only">{tr(dict, "runnerHtmlTheme", "HTML report theme")}</label>
          <select id={themeSelectId} value={htmlTheme} onChange={(e) => setHtmlTheme(e.target.value as "dark" | "light")} className={`h-7 px-2 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 ${FOCUS}`}>
            <option value="dark">{tr(dict, "themeDark", "Dark")}</option>
            <option value="light">{tr(dict, "themeLight", "Light")}</option>
          </select>
          <button type="button" disabled={exporting} onClick={() => void handleExportHtml()} className={`h-7 px-3 text-xs font-semibold rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white inline-flex items-center gap-1.5 cursor-pointer ${FOCUS}`}>
            {exporting ? <FileCode2 className="w-3.5 h-3.5 animate-pulse" aria-hidden="true" /> : <Download className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>{tr(dict, "runnerExportHtml", "Export HTML Report")}</span>
          </button>
        </div>
      </div>

      {report.steps.length === 0 ? (
        <div className="p-6 text-center text-xs text-slate-500">{tr(dict, "runnerCompareEmpty", "No executed steps in this report to compare.")}</div>
      ) : (
        <div className="p-3 space-y-3 overflow-y-auto max-h-[56vh]">
          {renderSelectors()}
          {mode === "iterations" ? (
            <div tabIndex={0} role="region" aria-labelledby={iterTableId} className={`overflow-auto rounded-lg border border-slate-800 ${FOCUS}`}>
              <table className="w-full text-xs border-collapse">
                <caption id={iterTableId} className="sr-only">{tr(dict, "runnerIterCompareCaption", "Side-by-side iteration step comparison")}</caption>
                <thead className="bg-slate-900 text-slate-400 text-[11px]">
                  <tr>
                    <th scope="col" className="px-2.5 py-2 text-left border-b border-slate-800">{tr(dict, "runnerSteps", "Step")}</th>
                    <th scope="col" className="px-2.5 py-2 text-left border-b border-slate-800">Iter #{leftGroup?.iteration}</th>
                    <th scope="col" className="px-2.5 py-2 text-left border-b border-slate-800">Iter #{rightGroup?.iteration}</th>
                    <th scope="col" className="px-2.5 py-2 text-right border-b border-slate-800">{tr(dict, "runnerDurationDelta", "Duration Δ")}</th>
                    <th scope="col" className="px-2.5 py-2 text-left border-b border-slate-800">{tr(dict, "runnerAssertions", "Assertions")}</th>
                    <th scope="col" className="px-2.5 py-2 text-left border-b border-slate-800">{tr(dict, "runnerErrorDiff", "Error Diff")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 font-mono">
                  {iterPairs.map(({ idx, left, right }) => {
                    const l = left?.step;
                    const r = right?.step;
                    const delta = (r?.durationMs ?? 0) - (l?.durationMs ?? 0);
                    const lPass = l ? l.assertions.filter((a) => a.passed).length : 0;
                    const rPass = r ? r.assertions.filter((a) => a.passed).length : 0;
                    return (
                      <tr key={idx} className="hover:bg-slate-900/50">
                        <th scope="row" className="px-2.5 py-2 text-left font-normal">
                          <div className="flex items-center gap-1.5">
                            <span className={`text-[10px] px-1.5 py-0.5 rounded border ${methodBadgeClass((l ?? r)?.method ?? "GET")}`}>{(l ?? r)?.method}</span>
                            <span className="font-sans font-medium text-slate-100 truncate max-w-[200px]">{(left ?? right)?.baseName}</span>
                          </div>
                        </th>
                        <td className="px-2.5 py-2">{l ? <span className={`px-1.5 py-0.5 rounded border text-[11px] ${statusPillClass(l.status)}`}>{l.status ?? "ERR"} · {formatMs(l.durationMs)}</span> : "—"}</td>
                        <td className="px-2.5 py-2">{r ? <span className={`px-1.5 py-0.5 rounded border text-[11px] ${statusPillClass(r.status)}`}>{r.status ?? "ERR"} · {formatMs(r.durationMs)}</span> : "—"}</td>
                        <td className="px-2.5 py-2 text-right"><span className={`px-1.5 py-0.5 rounded border text-[11px] ${deltaToneClass(delta)}`}>{formatDeltaMs(delta)}</span></td>
                        <td className="px-2.5 py-2 text-[11px] text-slate-300">{l ? `${lPass}/${l.assertions.length}` : "—"} → {r ? `${rPass}/${r.assertions.length}` : "—"}</td>
                        <td className="px-2.5 py-2 text-[11px] font-sans">
                          {l?.error === r?.error ? <span className="text-slate-500">{l?.error ? tr(dict, "runnerSameError", "Same error") : "—"}</span> : <span className={r?.error ? "text-rose-300" : "text-emerald-300"}>{r?.error ? `+ ${r.error}` : tr(dict, "runnerErrorFixed", "Resolved")}</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : safeLeftStep && safeRightStep && (() => {
            const a = safeLeftStep.step;
            const b = safeRightStep.step;
            const durDelta = b.durationMs - a.durationMs;
            const sizeDelta = b.sizeBytes - a.sizeBytes;
            const aPass = a.assertions.filter((x) => x.passed).length;
            const bPass = b.assertions.filter((x) => x.passed).length;
            return (
              <div className="space-y-3">
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 text-xs font-mono">
                  <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1">
                    <div className="text-[10px] font-sans uppercase text-slate-400">{tr(dict, "status", "HTTP Status")}</div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`px-1.5 py-0.5 rounded border ${statusPillClass(a.status)}`}>{a.status ?? "ERR"}</span>
                      <span className="text-slate-500">→</span>
                      <span className={`px-1.5 py-0.5 rounded border ${statusPillClass(b.status)}`}>{b.status ?? "ERR"}</span>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1">
                    <div className="text-[10px] font-sans uppercase text-slate-400">{tr(dict, "runnerDurationDelta", "Duration Δ")}</div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-slate-300">{formatMs(a.durationMs)} → {formatMs(b.durationMs)}</span>
                      <span className={`px-1.5 py-0.5 rounded border text-[11px] ${deltaToneClass(durDelta)}`}>{formatDeltaMs(durDelta)}</span>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1">
                    <div className="text-[10px] font-sans uppercase text-slate-400">{tr(dict, "runnerAssertions", "Assertions")}</div>
                    <div className="text-slate-200">{aPass}/{a.assertions.length} → {bPass}/{b.assertions.length}</div>
                  </div>
                  <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1">
                    <div className="text-[10px] font-sans uppercase text-slate-400">{tr(dict, "runnerSizeDelta", "Response Size")}</div>
                    <div className="text-slate-200">{formatBytes(a.sizeBytes)} → {formatBytes(b.sizeBytes)} <span className="text-slate-400">({sizeDelta >= 0 ? "+" : ""}{sizeDelta} B)</span></div>
                  </div>
                </div>

                {(a.error || b.error) && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                    {([["Run A Error", a.error], ["Run B Error", b.error]] as const).map(([heading, errText]) => (
                      <div key={heading} className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1">
                        <div className="text-[10px] uppercase text-slate-400 flex items-center gap-1"><AlertCircle className="w-3 h-3 text-rose-400" aria-hidden="true" />{heading}</div>
                        <div className={`font-mono text-[11px] break-all ${errText ? "text-rose-300" : "text-emerald-400"}`}>{errText ?? tr(dict, "runnerNoError", "None")}</div>
                      </div>
                    ))}
                  </div>
                )}

                {assertionDiffs.length > 0 && (
                  <div tabIndex={0} role="region" aria-labelledby={assertTableId} className={`overflow-auto rounded-lg border border-slate-800 ${FOCUS}`}>
                    <table className="w-full text-xs border-collapse font-mono">
                      <caption id={assertTableId} className="sr-only">{tr(dict, "runnerAssertionsDiffCaption", "Assertions side-by-side comparison")}</caption>
                      <thead className="bg-slate-900 text-slate-400 text-[11px] font-sans">
                        <tr>
                          <th scope="col" className="px-2.5 py-1.5 text-left border-b border-slate-800">Assertion</th>
                          <th scope="col" className="px-2.5 py-1.5 text-left border-b border-slate-800">Run A</th>
                          <th scope="col" className="px-2.5 py-1.5 text-left border-b border-slate-800">Run B</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80">
                        {assertionDiffs.map((row) => (
                          <tr key={row.key}>
                            <th scope="row" className="px-2.5 py-1.5 text-left font-normal text-slate-200">{row.kind} <span className="text-slate-500">{row.target}</span></th>
                            <td className="px-2.5 py-1.5">{renderAssertionCell(row.left)}</td>
                            <td className="px-2.5 py-1.5">{renderAssertionCell(row.right)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      )}
    </section>
  );
}
