import { Download, Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fmt, formatDecimalLocale, formatNumberLocale, type I18nDict, type Locale } from "../../i18n";
import { resolveEffectiveRequest } from "../../hooks/workbenchHelpers";
import {
  cancelBenchmark,
  extractErrorMessage,
  runBenchmark,
  saveTextWithDialog,
} from "../../services/tauriBridge";
import type {
  BenchmarkProgress,
  BenchmarkReport,
  CollectionFile,
  EnvVariable,
  HttpRequestSpec,
} from "../../types/api";
import { formatBenchmarkJson, formatBenchmarkMarkdown } from "../../utils/benchmarkReport";
import { formatMs } from "../../utils/format";
import { ProGateBanner } from "../ProGateBanner";
import { ScenarioBenchmarkPanel } from "../runner/ScenarioBenchmarkPanel";

interface BenchmarkWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  isPro: boolean;
  activeCollection?: CollectionFile | null;
  activeRequest: HttpRequestSpec;
  envVariables: EnvVariable[];
  onUnlockPro: (notice?: string) => void;
  onNotify: (msg: string) => void;
}

export function BenchmarkWorkbench({
  dict,
  locale,
  isPro,
  activeCollection,
  activeRequest,
  envVariables,
  onUnlockPro,
  onNotify,
}: BenchmarkWorkbenchProps) {
  const [concurrency, setConcurrency] = useState(8);
  const [totalRequests, setTotalRequests] = useState(100);
  const [benchMode, setBenchMode] = useState<"single" | "scenario">("single");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BenchmarkProgress | null>(null);
  const [report, setReport] = useState<BenchmarkReport | null>(null);
  const mountedRef = useRef(true);
  const activeRunIdRef = useRef<string | null>(null);
  const cancelRequestedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelRequestedRef.current = true;
      if (activeRunIdRef.current) {
        void cancelBenchmark(activeRunIdRef.current);
      }
    };
  }, []);

  const handleStart = async () => {
    if (!isPro) {
      onNotify(dict.proActionPrompt);
      onUnlockPro(dict.proActionPrompt);
      return;
    }
    activeRunIdRef.current = null;
    cancelRequestedRef.current = false;
    setRunning(true);
    setProgress(null);
    setReport(null);
    try {
      const effectiveReq = resolveEffectiveRequest(activeRequest, activeCollection);
      const res = await runBenchmark(
        {
          request: effectiveReq,
          concurrency: Math.max(1, Math.min(64, concurrency)),
          totalRequests: Math.max(1, Math.min(2000, totalRequests)),
          envVariables,
        },
        (p) => {
          activeRunIdRef.current = p.runId;
          if (cancelRequestedRef.current) {
            void cancelBenchmark(p.runId);
          }
          if (mountedRef.current) setProgress(p);
        }
      );
      if (mountedRef.current) setReport(res);
    } catch (err) {
      if (mountedRef.current) onNotify(extractErrorMessage(err));
    } finally {
      activeRunIdRef.current = null;
      if (mountedRef.current) setRunning(false);
    }
  };

  const handleCancel = async () => {
    cancelRequestedRef.current = true;
    const runId = activeRunIdRef.current ?? progress?.runId;
    if (runId) {
      await cancelBenchmark(runId);
    }
  };

  const pct = progress ? Math.min(100, Math.round((progress.completed / progress.total) * 100)) : 0;
  const errorRate =
    report && report.completed > 0
      ? formatDecimalLocale((report.failed / report.completed) * 100, 2, 2, locale)
      : formatDecimalLocale(0, 2, 2, locale);

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 overflow-y-auto">
      {!isPro && <ProGateBanner dict={dict} onUnlock={onUnlockPro} />}

      <div className="p-4 border-b border-slate-800 bg-slate-900/70 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-3 flex-wrap">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">{dict.benchTitle}</h2>
              <p className="text-xs font-mono text-slate-400 mt-0.5">
                {dict.benchTarget}: <span className="text-indigo-400 font-bold">{activeRequest.method}</span>{" "}
                {activeRequest.url}
              </p>
            </div>
            <div className="flex items-center bg-slate-950 p-0.5 rounded-md border border-slate-800 text-[11px]">
              <button type="button" onClick={() => setBenchMode("single")} className={`px-2.5 py-1 rounded cursor-pointer ${benchMode === "single" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
                {(dict as Record<string, string>).benchModeSingle || "Single Endpoint"}
              </button>
              <button type="button" onClick={() => setBenchMode("scenario")} className={`px-2.5 py-1 rounded cursor-pointer ${benchMode === "scenario" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
                {(dict as Record<string, string>).benchModeScenario || "Multi-Step Stages & Chart"}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <label className="text-xs text-slate-400 flex items-center gap-1.5">
              <span>{dict.benchConcurrency}</span>
              <input
                type="number"
                min={1}
                max={64}
                value={concurrency}
                disabled={running}
                onChange={(e) => setConcurrency(Number(e.target.value) || 1)}
                className="w-18 px-2 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
              />
            </label>
            <label className="text-xs text-slate-400 flex items-center gap-1.5">
              <span>{dict.benchTotal}</span>
              <input
                type="number"
                min={1}
                max={2000}
                value={totalRequests}
                disabled={running}
                onChange={(e) => setTotalRequests(Number(e.target.value) || 1)}
                className="w-20 px-2 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
              />
            </label>

            {running ? (
              <button
                type="button"
                onClick={handleCancel}
                className="px-3.5 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>{dict.benchCancel}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStart}
                className="px-3.5 py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{dict.benchStart}</span>
              </button>
            )}
          </div>
        </div>

        {(running || progress) && (
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] font-mono text-slate-400">
              <span>
                {formatNumberLocale(progress?.completed ?? 0, locale)} /{" "}
                {formatNumberLocale(progress?.total ?? totalRequests, locale)} ({pct}%)
              </span>
              <span>
                {progress
                  ? `${formatDecimalLocale(progress.currentQps, 0, 2, locale)} req/s`
                  : dict.benchStarting}
              </span>
            </div>
            <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-indigo-500 transition-all duration-150"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {benchMode === "scenario" ? (
        <div className="p-4">
          <ScenarioBenchmarkPanel dict={dict} collection={activeCollection ?? null} envVariables={envVariables} />
        </div>
      ) : (
      <div className="p-4 space-y-4">
        {report ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {[
                { label: dict.benchQps, value: formatDecimalLocale(report.qps, 0, 2, locale), accent: "text-indigo-400" },
                { label: "P50", value: formatMs(report.p50Ms, locale), accent: "text-emerald-400" },
                { label: "P95", value: formatMs(report.p95Ms, locale), accent: "text-amber-400" },
                { label: "P99", value: formatMs(report.p99Ms, locale), accent: "text-rose-400" },
                {
                  label: dict.benchAvgMin,
                  value: `${formatMs(report.avgMs, locale)} / ${formatMs(report.minMs, locale)}`,
                  accent: "text-sky-400",
                },
                {
                  label: dict.benchErrorRate,
                  value: `${errorRate}% (${formatNumberLocale(report.failed, locale)})`,
                  accent: report.failed > 0 ? "text-rose-400" : "text-emerald-400",
                },
              ].map((kpi) => (
                <div
                  key={kpi.label}
                  className="p-3 rounded-xl border border-slate-800 bg-slate-900 space-y-1"
                >
                  <div className="text-[11px] text-slate-400">{kpi.label}</div>
                  <div className={`text-base font-mono font-bold ${kpi.accent}`}>{kpi.value}</div>
                </div>
              ))}
            </div>

            <div className="p-4 rounded-xl border border-slate-800 bg-slate-900 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-xs font-semibold text-slate-200">{dict.benchHistogram}</div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const md = formatBenchmarkMarkdown(activeRequest, report, envVariables);
                      const saved = await saveTextWithDialog(`benchmark-${Date.now()}.md`, md);
                      if (saved) onNotify(fmt(dict.toastSavedFile, { file: saved }));
                    }}
                    className="px-2 py-1 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3 text-indigo-400" />
                    <span>{dict.benchExportMd}</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const js = formatBenchmarkJson(activeRequest, report, envVariables);
                      const saved = await saveTextWithDialog(`benchmark-${Date.now()}.json`, js);
                      if (saved) onNotify(fmt(dict.toastSavedFile, { file: saved }));
                    }}
                    className="px-2 py-1 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3 text-emerald-400" />
                    <span>{dict.benchExportJson}</span>
                  </button>
                </div>
              </div>
              <div className="space-y-2">
                {Object.entries(report.statusHistogram).map(([code, count]) => {
                  const width = Math.max(
                    4,
                    Math.round((count / Math.max(1, report.completed)) * 100)
                  );
                  const isOk = code.startsWith("2") || code.startsWith("3");
                  return (
                    <div key={code} className="flex items-center gap-3 text-xs font-mono">
                      <span className="w-24 text-slate-300">{code}</span>
                      <div className="flex-1 h-4 rounded bg-slate-950 overflow-hidden border border-slate-800">
                        <div
                          className={`h-full ${isOk ? "bg-emerald-500" : "bg-rose-500"}`}
                          style={{ width: `${width}%` }}
                        />
                      </div>
                      <span className="w-16 text-end text-slate-400">
                        {formatNumberLocale(count, locale)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="py-12 text-center text-xs text-slate-500">{dict.benchEmptyHint}</div>
        )}
      </div>
      )}
    </div>
  );
}
