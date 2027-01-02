import { BarChart3, Clock, GitBranch, ListChecks, Play, Square, Table2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { UseMonitorSchedulerResult } from "../../hooks/useMonitorScheduler";
import type { I18nDict, Locale } from "../../i18n";
import * as api from "../../services/tauriBridge";
import type {
  CollectionFile, CollectionRunProgress, CollectionRunReport, EnvVariable,
} from "../../types/api";
import type { DdtGridDataset } from "../../types/v080";
import { createBatchQueue } from "../../utils/batchQueue";
import {
  aggregateIterationReports, mergeRowIntoEnvVars, type RunnerDataset,
} from "../../utils/runnerDataset";
import { runScriptedCollection } from "../../utils/scriptedRunner";
import { CiPipelineAndTrendsPanel } from "./CiPipelineAndTrendsPanel";
import { DdtGridEditor } from "./DdtGridEditor";
import { MonitorsPanel } from "./MonitorsPanel";
import { RunnerDatasetBar } from "./RunnerDatasetBar";
import { RunnerResultsPanel } from "./RunnerResultsPanel";
import { RunnerStepList } from "./RunnerStepList";
import { TestFlowBuilder } from "./TestFlowBuilder";

interface RunnerWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  collections: CollectionFile[];
  activeCollectionId: string;
  envVariables: EnvVariable[];
  globalVars?: EnvVariable[];
  monitorScheduler: UseMonitorSchedulerResult;
  onRefreshEnvs: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function RunnerWorkbench({
  dict,
  locale,
  collections,
  activeCollectionId,
  envVariables,
  globalVars = [],
  monitorScheduler,
  onRefreshEnvs,
  onNotify,
}: RunnerWorkbenchProps) {
  const [selectedColId, setSelectedColId] = useState(
    activeCollectionId || collections[0]?.id || ""
  );
  const collection = useMemo(
    () => collections.find((c) => c.id === selectedColId) ?? collections[0] ?? null,
    [collections, selectedColId]
  );

  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [stepOrder, setStepOrder] = useState<string[]>([]);
  const [delayMs, setDelayMs] = useState(0);
  const [stopOnFailure, setStopOnFailure] = useState(false);
  const [persistVars, setPersistVars] = useState(true);
  const [iterations, setIterations] = useState(1);
  const [dataset, setDataset] = useState<RunnerDataset | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<CollectionRunProgress | null>(null);
  const [report, setReport] = useState<CollectionRunReport | null>(null);
  const [reportFormat, setReportFormat] = useState<"markdown" | "junit">("markdown");
  const [runnerMode, setRunnerMode] = useState<"list" | "flow" | "monitors" | "ddt" | "ci">("list");
  const [ddtGrid, setDdtGrid] = useState<DdtGridDataset>({ name: "Dataset", columns: ["userId", "role"], rows: [{ userId: "101", role: "admin" }] });
  const cancelRequestedRef = useRef(false);

  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds]);
  const prevColIdRef = useRef<string | null>(null);
  const prevKnownIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!collection) {
      prevColIdRef.current = null;
      prevKnownIdsRef.current = new Set();
      setCheckedIds([]);
      setStepOrder([]);
      return;
    }
    const reqIds = collection.requests.map((r) => r.id);
    const nextSet = new Set(reqIds);
    if (prevColIdRef.current !== collection.id) {
      prevColIdRef.current = collection.id;
      prevKnownIdsRef.current = nextSet;
      setCheckedIds(reqIds);
      setStepOrder(reqIds);
      return;
    }
    const prevKnown = prevKnownIdsRef.current;
    const added = reqIds.filter((id) => !prevKnown.has(id));
    prevKnownIdsRef.current = nextSet;
    setStepOrder((prev) => {
      const kept = prev.filter((id) => nextSet.has(id));
      const keptSet = new Set(kept);
      return [...kept, ...reqIds.filter((id) => !keptSet.has(id))];
    });
    setCheckedIds((prev) => {
      const kept = prev.filter((id) => nextSet.has(id));
      const keptSet = new Set(kept);
      const next = [...kept, ...added.filter((id) => !keptSet.has(id))];
      if (next.length === prev.length && next.every((id, i) => id === prev[i])) return prev;
      return next;
    });
  }, [collection]);

  const orderedRequests = useMemo(() => {
    if (!collection) return [];
    const byId = new Map(collection.requests.map((r) => [r.id, r]));
    const list = stepOrder.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => Boolean(r));
    return list.length === collection.requests.length ? list : collection.requests;
  }, [collection, stepOrder]);

  const moveStep = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= orderedRequests.length) return;
    const ids = orderedRequests.map((r) => r.id);
    const tmp = ids[idx]!;
    ids[idx] = ids[target]!;
    ids[target] = tmp;
    setStepOrder(ids);
  };

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    const progressQueue = createBatchQueue<CollectionRunProgress>((batch) => {
      const latest = batch[batch.length - 1];
      if (latest) setProgress(latest);
    });
    void api.subscribeRunnerProgress((p) => progressQueue.push(p)).then((u) => {
      if (active) unlisten = u;
      else u();
    });
    return () => {
      active = false;
      progressQueue.dispose();
      unlisten?.();
    };
  }, []);

  const toggleReq = (id: string) => {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRun = async () => {
    if (!collection || checkedIds.length === 0) return;
    cancelRequestedRef.current = false;
    setRunning(true);
    setProgress(null);
    setReport(null);
    const totalIters = Math.max(1, Math.min(50, iterations));
    const reports: CollectionRunReport[] = [];
    const selectedReqs = orderedRequests.filter((r) => checkedSet.has(r.id));
    const hasScripts = selectedReqs.some(
      (r) => Boolean(r.preRequestScript?.trim()) || Boolean(r.postResponseScript?.trim())
    );
    try {
      for (let iter = 0; iter < totalIters; iter++) {
        if (cancelRequestedRef.current) break;
        const row = dataset ? dataset.rows[iter % dataset.rows.length] : undefined;
        const iterVars = dataset || totalIters > 1 ? mergeRowIntoEnvVars(envVariables, row, iter) : envVariables;
        const res = hasScripts
          ? await runScriptedCollection({
              collectionId: collection.id,
              collectionName: collection.name,
              requests: orderedRequests,
              selectedRequestIds: checkedIds,
              envVariables: iterVars,
              globalVars,
              delayMs,
              stopOnFailure,
              collectionAuth: collection.auth ?? null,
              collectionHeaders: collection.headers ?? null,
              isCancelled: () => cancelRequestedRef.current,
              onProgress: setProgress,
            })
          : await api.runCollection({
              collectionId: collection.id,
              collectionName: collection.name,
              requests: orderedRequests,
              selectedRequestIds: checkedIds,
              envVariables: iterVars,
              delayMs,
              stopOnFailure,
              persistExtractedVars: persistVars && iter === totalIters - 1,
              collectionAuth: collection.auth ?? null,
              collectionHeaders: collection.headers ?? null,
            });
        reports.push(res);
        setReport(aggregateIterationReports(reports));
        if (res.cancelled || (stopOnFailure && res.failedSteps > 0)) break;
      }
      if (persistVars) await onRefreshEnvs();
    } catch (err: unknown) {
      onNotify(api.extractErrorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  const handleCancel = async () => {
    cancelRequestedRef.current = true;
    await api.cancelCollectionRun(progress?.runId);
  };

  const reportContent = report
    ? reportFormat === "markdown"
      ? report.markdownReport
      : report.junitXml
    : "";

  const handleCopyReport = async () => {
    if (!reportContent) return;
    await api.copyTextToClipboard(reportContent);
    onNotify(dict.copied);
  };

  const handleSaveReport = async () => {
    if (!report || !reportContent) return;
    const ext = reportFormat === "markdown" ? "md" : "xml";
    const stem = report.collectionName.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "report";
    const saved = await api.saveTextWithDialog(`${stem}-run-report.${ext}`, reportContent);
    if (saved) onNotify(`${dict.exportSaved}: ${saved}`);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <ListChecks className="w-4 h-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-slate-100">{dict.runnerTitle}</h2>
          </div>
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800 text-xs">
            <button type="button" onClick={() => setRunnerMode("list")} className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${runnerMode === "list" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              <ListChecks className="w-3.5 h-3.5" /><span>{dict.runnerModeList}</span>
            </button>
            <button type="button" onClick={() => setRunnerMode("flow")} className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${runnerMode === "flow" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              <GitBranch className="w-3.5 h-3.5" /><span>{dict.runnerModeFlow}</span>
            </button>
            <button type="button" onClick={() => setRunnerMode("monitors")} className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${runnerMode === "monitors" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              <Clock className="w-3.5 h-3.5" /><span>{dict.runnerModeMonitors}</span>
            </button>
            <button type="button" onClick={() => setRunnerMode("ddt")} className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${runnerMode === "ddt" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              <Table2 className="w-3.5 h-3.5" /><span>{(dict as Record<string, string>).runnerModeDdt || "DDT Grid"}</span>
            </button>
            <button type="button" onClick={() => setRunnerMode("ci")} className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1 cursor-pointer ${runnerMode === "ci" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              <BarChart3 className="w-3.5 h-3.5" /><span>{(dict as Record<string, string>).runnerModeCi || "CI & Trends"}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            aria-label={dict.runnerSelectCollection}
            value={collection?.id ?? ""}
            onChange={(e) => setSelectedColId(e.target.value)}
            className="h-8 px-2.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          >
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.requests.length})
              </option>
            ))}
          </select>

          {runnerMode === "list" && (
            <>
              <label className="flex items-center gap-1.5 text-xs text-slate-300">
                <span className="text-slate-400">{dict.runnerDelayMs}</span>
                <input type="number" min={0} max={30000} value={delayMs} onChange={(e) => setDelayMs(Math.max(0, Number(e.target.value) || 0))} className="w-20 h-8 px-2 font-mono text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100" />
              </label>
              <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                <input type="checkbox" checked={stopOnFailure} onChange={(e) => setStopOnFailure(e.target.checked)} className="accent-indigo-500" />
                <span>{dict.runnerStopOnFailure}</span>
              </label>
              <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                <input type="checkbox" checked={persistVars} onChange={(e) => setPersistVars(e.target.checked)} className="accent-indigo-500" />
                <span>{dict.runnerPersistVars}</span>
              </label>
              {running ? (
                <button type="button" onClick={() => void handleCancel()} className="h-8 px-3.5 rounded-md bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer">
                  <Square className="w-3.5 h-3.5" /><span>{dict.runnerCancel}</span>
                </button>
              ) : (
                <button type="button" disabled={!collection || checkedIds.length === 0} onClick={() => void handleRun()} className="h-8 px-3.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer">
                  <Play className="w-3.5 h-3.5" /><span>{dict.runnerRun}</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {runnerMode === "flow" ? (
        <TestFlowBuilder dict={dict} locale={locale} collection={collection} envVariables={envVariables} globalVars={globalVars} onNotify={onNotify} />
      ) : runnerMode === "monitors" ? (
        <MonitorsPanel dict={dict} locale={locale} collections={collections} scheduler={monitorScheduler} onNotify={onNotify} />
      ) : runnerMode === "ddt" ? (
        <div className="flex-1 overflow-y-auto p-3 min-h-0">
          <DdtGridEditor
            dict={dict}
            dataset={ddtGrid}
            onChange={(next) => {
              setDdtGrid(next);
              setDataset({ sourceName: next.name, format: "json", columns: next.columns, rows: next.rows });
              setIterations(Math.max(1, next.rows.length));
            }}
            onDebugSingleRow={(row, idx) => {
              setDataset({ sourceName: `${ddtGrid.name}#${idx + 1}`, format: "json", columns: ddtGrid.columns, rows: [row] });
              setIterations(1);
              setRunnerMode("list");
              onNotify(`Loaded DDT row #${idx + 1} into runner`);
            }}
            onNotify={onNotify}
          />
        </div>
      ) : runnerMode === "ci" ? (
        <div className="flex-1 overflow-y-auto p-3 min-h-0">
          <CiPipelineAndTrendsPanel dict={dict} collectionName={collection?.name} collectionPath={collection?.fileName} onNotify={onNotify} />
        </div>
      ) : (
        <>
          <RunnerDatasetBar dict={dict} iterations={iterations} onIterationsChange={setIterations} dataset={dataset} onDatasetChange={setDataset} disabled={running} />
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
            <RunnerStepList dict={dict} requests={orderedRequests} checkedSet={checkedSet} running={running} onToggleReq={toggleReq} onSelectAll={() => setCheckedIds(collection?.requests.map((r) => r.id) ?? [])} onSelectNone={() => setCheckedIds([])} onMoveStep={moveStep} />
            <RunnerResultsPanel dict={dict} locale={locale} running={running} progress={progress} report={report} reportFormat={reportFormat} onReportFormatChange={setReportFormat} onCopyReport={() => void handleCopyReport()} onSaveReport={() => void handleSaveReport()} onNotify={onNotify} />
          </div>
        </>
      )}
    </div>
  );
}
