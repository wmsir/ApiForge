import { ArrowDown, ArrowUp, ListChecks, Play, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import * as api from "../../services/tauriBridge";
import type {
  CollectionFile,
  CollectionRunProgress,
  CollectionRunReport,
  EnvVariable,
} from "../../types/api";
import { createBatchQueue } from "../../utils/batchQueue";
import { methodBadgeClass } from "../../utils/format";
import {
  aggregateIterationReports, mergeRowIntoEnvVars, type RunnerDataset,
} from "../../utils/runnerDataset";
import { RunnerDatasetBar } from "./RunnerDatasetBar";
import { RunnerResultsPanel } from "./RunnerResultsPanel";

interface RunnerWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  collections: CollectionFile[];
  activeCollectionId: string;
  envVariables: EnvVariable[];
  onRefreshEnvs: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function RunnerWorkbench({
  dict,
  locale,
  collections,
  activeCollectionId,
  envVariables,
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
    try {
      for (let iter = 0; iter < totalIters; iter++) {
        if (cancelRequestedRef.current) break;
        const row = dataset ? dataset.rows[iter % dataset.rows.length] : undefined;
        const iterVars = dataset || totalIters > 1 ? mergeRowIntoEnvVars(envVariables, row, iter) : envVariables;
        const res = await api.runCollection({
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
        <div className="flex items-center gap-2">
          <ListChecks className="w-4 h-4 text-indigo-400" />
          <h2 className="text-sm font-semibold text-slate-100">{dict.runnerTitle}</h2>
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

          <label className="flex items-center gap-1.5 text-xs text-slate-300">
            <span className="text-slate-400">{dict.runnerDelayMs}</span>
            <input
              type="number"
              min={0}
              max={30000}
              value={delayMs}
              onChange={(e) => setDelayMs(Math.max(0, Number(e.target.value) || 0))}
              className="w-20 h-8 px-2 font-mono text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100"
            />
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
        </div>
      </div>

      <RunnerDatasetBar
        dict={dict}
        iterations={iterations}
        onIterationsChange={setIterations}
        dataset={dataset}
        onDatasetChange={setDataset}
        disabled={running}
      />

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="lg:col-span-4 flex flex-col min-h-0 bg-slate-900/40">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs">
            <span className="font-medium text-slate-300">
              {dict.runnerSteps} ({checkedIds.length}/{collection?.requests.length ?? 0})
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCheckedIds(collection?.requests.map((r) => r.id) ?? [])}
                className="text-[11px] text-indigo-400 hover:underline cursor-pointer"
              >
                {dict.runnerSelectAll}
              </button>
              <button
                type="button"
                onClick={() => setCheckedIds([])}
                className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                {dict.runnerSelectNone}
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {orderedRequests.map((req, idx) => {
              const checked = checkedSet.has(req.id);
              const exCount = (req.extractors ?? []).filter((e) => e.enabled).length;
              const asCount = req.assertions.filter((a) => a.enabled).length;
              return (
                <div
                  key={req.id}
                  className={`p-2 rounded-lg border flex items-center gap-2 text-xs transition-colors ${
                    checked
                      ? "border-indigo-500/40 bg-slate-950/90"
                      : "border-slate-800 bg-slate-950/40 opacity-60"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleReq(req.id)}
                    className="accent-indigo-500 cursor-pointer"
                  />
                  <span className="text-[10px] font-mono text-slate-500 w-4">{idx + 1}</span>
                  <span className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(req.method)}`}>
                    {req.method}
                  </span>
                  <div className="min-w-0 flex-1" onClick={() => toggleReq(req.id)}>
                    <div className="font-medium text-slate-200 truncate">{req.name}</div>
                    <div className="text-[10px] font-mono text-slate-500 truncate">{req.url}</div>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0 text-[10px] font-mono">
                    {asCount > 0 && <span className="px-1 py-0.5 rounded bg-slate-800 text-slate-300">A:{asCount}</span>}
                    {exCount > 0 && <span className="px-1 py-0.5 rounded bg-indigo-950 text-indigo-400">E:{exCount}</span>}
                    <button type="button" disabled={running || idx === 0} onClick={() => moveStep(idx, -1)} title={dict.moveStepUp} aria-label={dict.moveStepUp} className="p-0.5 text-slate-500 hover:text-indigo-400 disabled:opacity-30 cursor-pointer">
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button type="button" disabled={running || idx === orderedRequests.length - 1} onClick={() => moveStep(idx, 1)} title={dict.moveStepDown} aria-label={dict.moveStepDown} className="p-0.5 text-slate-500 hover:text-indigo-400 disabled:opacity-30 cursor-pointer">
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <RunnerResultsPanel
          dict={dict}
          locale={locale}
          running={running}
          progress={progress}
          report={report}
          reportFormat={reportFormat}
          onReportFormatChange={setReportFormat}
          onCopyReport={() => void handleCopyReport()}
          onSaveReport={() => void handleSaveReport()}
        />
      </div>
    </div>
  );
}
