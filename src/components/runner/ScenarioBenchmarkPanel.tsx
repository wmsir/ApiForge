import {
  Activity, ArrowDown, ArrowUp, Check, Copy, Play, Plus, Square, Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import type { CollectionFile, EnvVariable } from "../../types/api";
import type { ScenarioBucket, ScenarioRunReport, ScenarioStage } from "../../types/v050";
import { methodBadgeClass } from "../../utils/format";
import {
  formatScenarioCsv, formatScenarioMarkdown, runScenarioBenchmark,
} from "../../utils/scenarioBenchmark";

export interface ScenarioBenchmarkPanelProps {
  dict: I18nDict;
  collection: CollectionFile | null;
  envVariables: EnvVariable[];
}

interface StepItem {
  id: string;
  checked: boolean;
}

const INP = "px-2 py-1 text-xs rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

const DEFAULT_STAGES: ScenarioStage[] = [
  { id: "st-1", label: "Warm-up", durationSec: 5, targetVus: 2 },
  { id: "st-2", label: "Peak", durationSec: 10, targetVus: 6 },
  { id: "st-3", label: "Cool-down", durationSec: 5, targetVus: 2 },
];

const CHART_W = 640;
const CHART_H = 196;
const PAD = { t: 16, r: 42, b: 26, l: 46 };

function buildPolyline(
  buckets: ScenarioBucket[],
  pick: (b: ScenarioBucket) => number,
  maxVal: number
): string {
  if (buckets.length === 0) return "";
  const plotW = CHART_W - PAD.l - PAD.r;
  const plotH = CHART_H - PAD.t - PAD.b;
  const safeMax = Math.max(1, maxVal);
  return buckets
    .map((b, i) => {
      const x = PAD.l + (buckets.length === 1 ? plotW / 2 : (i / (buckets.length - 1)) * plotW);
      const y = PAD.t + plotH - (Math.min(safeMax, Math.max(0, pick(b))) / safeMax) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function ScenarioBenchmarkPanel({ dict, collection, envVariables }: ScenarioBenchmarkPanelProps) {
  const [name, setName] = useState("Ramp-up Scenario");
  const [maxTotal, setMaxTotal] = useState(400);
  const [steps, setSteps] = useState<StepItem[]>([]);
  const [stages, setStages] = useState<ScenarioStage[]>(DEFAULT_STAGES);
  const [running, setRunning] = useState(false);
  const [buckets, setBuckets] = useState<ScenarioBucket[]>([]);
  const [report, setReport] = useState<ScenarioRunReport | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copiedKind, setCopiedKind] = useState<"md" | "csv" | null>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    const reqs = collection?.requests ?? [];
    setSteps(reqs.map((r) => ({ id: r.id, checked: true })));
  }, [collection?.id, collection?.requests.length]);

  useEffect(() => () => { cancelRef.current = true; }, []);

  const reqById = useMemo(
    () => new Map((collection?.requests ?? []).map((r) => [r.id, r])),
    [collection]
  );

  const selectedIds = useMemo(
    () => steps.filter((s) => s.checked && reqById.has(s.id)).map((s) => s.id),
    [steps, reqById]
  );

  const moveStep = (idx: number, dir: -1 | 1) => {
    const j = idx + dir;
    if (j < 0 || j >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      [next[idx], next[j]] = [next[j]!, next[idx]!];
      return next;
    });
  };

  const updateStage = (id: string, patch: Partial<ScenarioStage>) => {
    setStages((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const addStage = () => {
    setStages((prev) => [
      ...prev,
      { id: `st-${Date.now().toString(36)}`, label: `Stage ${prev.length + 1}`, durationSec: 10, targetVus: 4 },
    ]);
  };

  const handleStart = async () => {
    if (!collection || running || selectedIds.length === 0 || stages.length === 0) return;
    cancelRef.current = false;
    setRunning(true);
    setErrMsg(null);
    setBuckets([]);
    setReport(null);
    try {
      const res = await runScenarioBenchmark(
        { name: name.trim() || "Scenario", requestIds: selectedIds, stages, maxTotalRequests: Math.max(1, maxTotal) },
        collection,
        envVariables,
        {
          isCancelled: () => cancelRef.current,
          onBucket: (bucket) => setBuckets((prev) => [...prev, bucket]),
        }
      );
      setReport(res);
      if (res.buckets.length > 0) setBuckets(res.buckets);
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  const handleCopy = (kind: "md" | "csv") => {
    if (!report) return;
    const text = kind === "md" ? formatScenarioMarkdown(report) : formatScenarioCsv(report);
    void copyTextToClipboard(text).then(() => {
      setCopiedKind(kind);
      setTimeout(() => setCopiedKind(null), 1400);
    });
  };

  const chartData = useMemo(() => {
    const maxRps = Math.max(10, ...buckets.map((b) => b.rps));
    const maxLat = Math.max(50, ...buckets.map((b) => Math.max(b.p95Ms, b.p99Ms)));
    return {
      maxRps,
      maxLat,
      rpsLine: buildPolyline(buckets, (b) => b.rps, maxRps),
      p95Line: buildPolyline(buckets, (b) => b.p95Ms, maxLat),
      p99Line: buildPolyline(buckets, (b) => b.p99Ms, maxLat),
      errLine: buildPolyline(buckets, (b) => b.errorRate, 100),
    };
  }, [buckets]);

  const latest = buckets[buckets.length - 1] ?? null;
  const totalReq = report?.totalRequests ?? buckets.reduce((a, b) => a + b.total, 0);
  const totalErr = report?.totalErrors ?? buckets.reduce((a, b) => a + b.errors, 0);
  const errPct = totalReq > 0 ? ((totalErr / totalReq) * 100).toFixed(2) : "0.00";
  const avgRps = report ? report.avgRps.toFixed(1) : latest ? latest.rps.toFixed(1) : "0.0";
  const p95 = Math.round(report?.p95Ms ?? latest?.p95Ms ?? 0);
  const p99 = Math.round(report?.p99Ms ?? latest?.p99Ms ?? 0);
  const p50 = Math.round(report?.p50Ms ?? latest?.p50Ms ?? 0);

  if (!collection) {
    return (
      <div className="p-8 text-center text-xs text-slate-500">
        {tr(dict, "scenarioNoCol", "Select a collection with requests to run a ramp-up scenario benchmark.")}
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-y-auto text-xs">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <Activity className="w-4 h-4 text-indigo-400" />
          <span className="font-semibold text-slate-100">{tr(dict, "scenarioTitle", "Scenario Load Benchmark")}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} disabled={running} className={`${INP} w-44`} aria-label={tr(dict, "scenarioName", "Scenario Name")} />
          <label className="inline-flex items-center gap-1 text-slate-400">
            <span>{tr(dict, "scenarioMaxReq", "Max Req")}</span>
            <input type="number" min={1} max={10000} value={maxTotal} disabled={running} onChange={(e) => setMaxTotal(Math.max(1, Number(e.target.value) || 1))} className={`${INP} w-20 font-mono`} />
          </label>
        </div>
        <div className="flex items-center gap-1.5">
          {report && (
            <>
              <button type="button" onClick={() => handleCopy("md")} className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
                {copiedKind === "md" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{tr(dict, "scenarioCopyMd", "Copy Markdown")}</span>
              </button>
              <button type="button" onClick={() => handleCopy("csv")} className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
                {copiedKind === "csv" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{tr(dict, "scenarioCopyCsv", "Copy CSV")}</span>
              </button>
            </>
          )}
          {running ? (
            <button type="button" onClick={() => { cancelRef.current = true; }} className="px-3.5 py-1.5 rounded-md bg-rose-500 hover:bg-rose-600 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              <Square className="w-3.5 h-3.5" /><span>{tr(dict, "scenarioStop", "Stop")}</span>
            </button>
          ) : (
            <button type="button" disabled={selectedIds.length === 0 || stages.length === 0} onClick={() => void handleStart()} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              <Play className="w-3.5 h-3.5" /><span>{tr(dict, "scenarioStart", "Start Scenario")}</span>
            </button>
          )}
        </div>
      </div>

      {errMsg && <div className="mx-3 mt-3 px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px]">{errMsg}</div>}

      <div className="p-3 grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-200">{tr(dict, "scenarioChainTitle", "Request Chain")} ({selectedIds.length}/{steps.length})</span>
          </div>
          <div className="max-h-48 overflow-y-auto space-y-1">
            {steps.map((st, idx) => {
              const req = reqById.get(st.id);
              if (!req) return null;
              return (
                <div key={st.id} className="px-2 py-1.5 rounded-lg border border-slate-800 bg-slate-950/70 flex items-center gap-1.5">
                  <input type="checkbox" checked={st.checked} disabled={running} onChange={(e) => setSteps((p) => p.map((x, i) => (i === idx ? { ...x, checked: e.target.checked } : x)))} className="accent-indigo-500 cursor-pointer" />
                  <span className={`px-1 py-0.5 rounded font-mono text-[10px] font-bold shrink-0 ${methodBadgeClass(req.method)}`}>{req.method}</span>
                  <span className="flex-1 truncate text-slate-200">{req.name}</span>
                  <button type="button" disabled={running || idx === 0} onClick={() => moveStep(idx, -1)} aria-label={dict.moveStepUp} className="p-0.5 text-slate-500 hover:text-indigo-400 disabled:opacity-30 cursor-pointer"><ArrowUp className="w-3 h-3" /></button>
                  <button type="button" disabled={running || idx === steps.length - 1} onClick={() => moveStep(idx, 1)} aria-label={dict.moveStepDown} className="p-0.5 text-slate-500 hover:text-indigo-400 disabled:opacity-30 cursor-pointer"><ArrowDown className="w-3 h-3" /></button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-200">{tr(dict, "scenarioStagesTitle", "Ramp-Up Stages")}</span>
            <button type="button" disabled={running} onClick={addStage} className="px-2 py-1 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer">
              <Plus className="w-3 h-3" /><span>{tr(dict, "scenarioAddStage", "Add Stage")}</span>
            </button>
          </div>
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {stages.map((st) => (
              <div key={st.id} className="grid grid-cols-12 gap-1.5 items-center bg-slate-950/70 p-1.5 rounded-lg border border-slate-800">
                <input value={st.label} disabled={running} onChange={(e) => updateStage(st.id, { label: e.target.value })} className={`${INP} col-span-5`} placeholder="Stage label" />
                <label className="col-span-3 flex items-center gap-1 text-[10px] text-slate-400">
                  <span>Sec</span>
                  <input type="number" min={1} max={600} disabled={running} value={st.durationSec} onChange={(e) => updateStage(st.id, { durationSec: Math.max(1, Number(e.target.value) || 1) })} className={`${INP} w-full font-mono`} />
                </label>
                <label className="col-span-3 flex items-center gap-1 text-[10px] text-slate-400">
                  <span>VUs</span>
                  <input type="number" min={1} max={64} disabled={running} value={st.targetVus} onChange={(e) => updateStage(st.id, { targetVus: Math.max(1, Number(e.target.value) || 1) })} className={`${INP} w-full font-mono`} />
                </label>
                <button type="button" disabled={running || stages.length <= 1} onClick={() => setStages((p) => p.filter((x) => x.id !== st.id))} className="col-span-1 p-1 text-slate-500 hover:text-rose-400 disabled:opacity-30 cursor-pointer flex justify-center"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="px-3 pb-3 space-y-3">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {[
            { label: tr(dict, "scenarioKpiTotal", "Requests"), value: String(totalReq), accent: "text-slate-100" },
            { label: tr(dict, "scenarioKpiRps", "Avg RPS"), value: avgRps, accent: "text-indigo-400" },
            { label: "P50", value: `${p50} ms`, accent: "text-emerald-400" },
            { label: "P95", value: `${p95} ms`, accent: "text-amber-400" },
            { label: "P99", value: `${p99} ms`, accent: "text-rose-400" },
            { label: tr(dict, "scenarioKpiErr", "Error %"), value: `${errPct}%`, accent: totalErr > 0 ? "text-rose-400" : "text-emerald-400" },
          ].map((k) => (
            <div key={k.label} className="p-2.5 rounded-xl border border-slate-800 bg-slate-900">
              <div className="text-[10px] text-slate-400">{k.label}</div>
              <div className={`text-sm font-mono font-bold mt-0.5 ${k.accent}`}>{k.value}</div>
            </div>
          ))}
        </div>

        <div className="p-3 rounded-xl border border-slate-800 bg-slate-900 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-semibold text-slate-200">{tr(dict, "scenarioChartTitle", "Live Metrics Timeline")}</span>
            <div className="flex items-center gap-3 font-mono text-[10px] flex-wrap">
              <span className="inline-flex items-center gap-1 text-indigo-400"><i className="w-2.5 h-0.5 bg-indigo-400 inline-block" />RPS (max {Math.round(chartData.maxRps)})</span>
              <span className="inline-flex items-center gap-1 text-amber-400"><i className="w-2.5 h-0.5 bg-amber-400 inline-block" />P95 ms</span>
              <span className="inline-flex items-center gap-1 text-rose-400"><i className="w-2.5 h-0.5 bg-rose-400 inline-block" />P99 ms (max {Math.round(chartData.maxLat)})</span>
              <span className="inline-flex items-center gap-1 text-red-400"><i className="w-2.5 h-0.5 bg-red-500 inline-block" />Error % (0-100)</span>
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-2">
            {buckets.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-slate-500">{tr(dict, "scenarioChartEmpty", "Start a scenario run to plot live RPS, P95, P99, and Error %.")}</div>
            ) : (
              <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="w-full h-48 block">
                {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                  const y = PAD.t + (CHART_H - PAD.t - PAD.b) * (1 - frac);
                  return (
                    <g key={frac}>
                      <line x1={PAD.l} y1={y} x2={CHART_W - PAD.r} y2={y} stroke="var(--color-slate-800)" strokeDasharray="3 3" />
                      <text x={PAD.l - 6} y={y + 3} textAnchor="end" fontSize={9} fontFamily="monospace" fill="var(--color-slate-500)">{Math.round(chartData.maxLat * frac)}</text>
                      <text x={CHART_W - PAD.r + 6} y={y + 3} textAnchor="start" fontSize={9} fontFamily="monospace" fill="#f87171">{Math.round(frac * 100)}%</text>
                    </g>
                  );
                })}
                <polyline fill="none" stroke="var(--color-indigo-400)" strokeWidth={2.2} points={chartData.rpsLine} />
                <polyline fill="none" stroke="var(--color-amber-400)" strokeWidth={2} points={chartData.p95Line} />
                <polyline fill="none" stroke="var(--color-rose-400)" strokeWidth={2} points={chartData.p99Line} />
                <polyline fill="none" stroke="#ef4444" strokeWidth={1.8} strokeDasharray="4 2" points={chartData.errLine} />
                <text x={PAD.l} y={CHART_H - 6} fontSize={9} fontFamily="monospace" fill="var(--color-slate-500)">{buckets[0]?.sec ?? 0}s</text>
                <text x={CHART_W - PAD.r} y={CHART_H - 6} textAnchor="end" fontSize={9} fontFamily="monospace" fill="var(--color-slate-500)">{latest?.sec ?? 0}s</text>
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
