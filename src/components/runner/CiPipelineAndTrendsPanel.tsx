import { Activity, Check, Copy, Download, RotateCcw, Terminal, TrendingUp } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import type { CiPipelineTarget, RunHistoryPoint } from "../../types/v080";
import { CI_PIPELINE_TARGETS, generateCiPipeline } from "../../utils/ciPipelineGen";
import { computeRunTrendStats, loadRunHistory } from "../../utils/trashAndBatchOps";

export interface CiPipelineAndTrendsPanelProps {
  dict: I18nDict;
  collectionName?: string;
  collectionPath?: string;
  envName?: string;
  history?: RunHistoryPoint[];
  onReplayFailed?: (point: RunHistoryPoint) => void;
  onNotify?: (msg: string) => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

const INP =
  "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const W = 620;
const H = 148;
const PAD = { t: 14, r: 44, b: 22, l: 40 };

function slugifyPath(name?: string): string {
  const slug = (name || "api-suite").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `collections/${slug || "api-suite"}.apiforge.json`;
}

function buildPoints(list: RunHistoryPoint[], pick: (p: RunHistoryPoint) => number, maxVal: number) {
  const plotW = W - PAD.l - PAD.r;
  const plotH = H - PAD.t - PAD.b;
  const safeMax = Math.max(1, maxVal);
  return list.map((pt, i) => ({
    x: PAD.l + (list.length === 1 ? plotW / 2 : (i / (list.length - 1)) * plotW),
    y: PAD.t + plotH - (Math.min(safeMax, Math.max(0, pick(pt))) / safeMax) * plotH,
  }));
}

function formatShortTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "-";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function CiPipelineAndTrendsPanel({
  dict, collectionName, collectionPath, envName, history, onReplayFailed, onNotify,
}: CiPipelineAndTrendsPanelProps) {
  const [target, setTarget] = useState<CiPipelineTarget>("cloud_ci_yaml");
  const [pathInput, setPathInput] = useState(collectionPath?.trim() || slugifyPath(collectionName));
  const [envInput, setEnvInput] = useState(envName ?? "");
  const [branch, setBranch] = useState("main");
  const [failOnError, setFailOnError] = useState(true);
  const [includeJunit, setIncludeJunit] = useState(true);
  const [includeHtml, setIncludeHtml] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (collectionPath?.trim()) setPathInput(collectionPath.trim());
    else if (collectionName?.trim()) setPathInput(slugifyPath(collectionName));
  }, [collectionName, collectionPath]);

  useEffect(() => {
    if (envName !== undefined) setEnvInput(envName);
  }, [envName]);

  const points = useMemo(
    () => [...(history ?? loadRunHistory())].sort((a, b) => a.timestampMs - b.timestampMs),
    [history]
  );
  const recentAsc = useMemo(() => points.slice(-24), [points]);
  const recentDesc = useMemo(() => [...points].reverse().slice(0, 15), [points]);
  const stats = useMemo(() => computeRunTrendStats(points), [points]);

  const chart = useMemo(() => {
    const maxLat = Math.max(50, ...recentAsc.map((p) => p.p95LatencyMs));
    const passPts = buildPoints(recentAsc, (p) => p.passRatePct, 100);
    const latPts = buildPoints(recentAsc, (p) => p.p95LatencyMs, maxLat);
    return {
      maxLat,
      passPts,
      latPts,
      passPolyline: passPts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" "),
      latPolyline: latPts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" "),
    };
  }, [recentAsc]);

  const pipeline = useMemo(
    () =>
      generateCiPipeline(target, {
        collectionPath: pathInput,
        collectionName: collectionName || "API Regression Suite",
        envName: envInput.trim() || undefined,
        failOnError,
        includeJunit,
        includeHtml,
        branch: branch.trim() || "main",
      }),
    [target, pathInput, collectionName, envInput, failOnError, includeJunit, includeHtml, branch]
  );

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(pipeline.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
      onNotify?.(tr(dict, "ciCopied", `Copied ${pipeline.filename}`));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const handleSave = async () => {
    try {
      const baseName = pipeline.filename.split("/").pop() || pipeline.filename;
      const saved = await saveTextWithDialog(baseName, pipeline.content);
      if (saved) onNotify?.(`${tr(dict, "ciSaved", "Saved CI pipeline")}: ${saved}`);
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const kpis = [
    {
      label: tr(dict, "runTrendsLatestPass", "Latest Pass Rate"),
      val: `${stats.latestPassRatePct}%`,
      sub: `${stats.passRateDeltaPct >= 0 ? "+" : ""}${stats.passRateDeltaPct}%`,
      accent: stats.latestPassRatePct >= 95 ? "text-emerald-400" : "text-amber-400",
    },
    {
      label: tr(dict, "runTrendsAvgPass", "Avg Pass Rate"),
      val: `${stats.avgPassRatePct}%`,
      sub: `${stats.totalFailedRuns} ${tr(dict, "runTrendsFailedRuns", "with failures")}`,
      accent: "text-slate-100",
    },
    {
      label: tr(dict, "runTrendsLatestP95", "Latest p95"),
      val: `${stats.latestP95LatencyMs} ms`,
      sub: `avg ${stats.avgP95LatencyMs} ms`,
      accent: "text-amber-400",
    },
    {
      label: tr(dict, "runTrendsPeakP95", "Peak p95"),
      val: `${stats.maxP95LatencyMs} ms`,
      sub: `min ${stats.minP95LatencyMs} ms`,
      accent: "text-indigo-400",
    },
  ];

  return (
    <div className="space-y-3 text-xs min-w-0">
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-slate-100">{tr(dict, "runTrendsTitle", "Run History Trends")}</h3>
            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">
              {stats.runCount} {tr(dict, "runTrendsRuns", "runs")}
            </span>
          </div>
          <div className="flex items-center gap-3 font-mono text-[10px]">
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <i className="w-2.5 h-0.5 bg-emerald-400 inline-block" />{tr(dict, "runTrendsPassRate", "Pass Rate %")}
            </span>
            <span className="inline-flex items-center gap-1 text-amber-400">
              <i className="w-2.5 h-0.5 bg-amber-400 inline-block" />{tr(dict, "runTrendsP95", "p95 Latency (ms)")}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {kpis.map((k) => (
            <div key={k.label} className="p-2 rounded-lg border border-slate-800 bg-slate-950/70">
              <div className="text-[10px] text-slate-400">{k.label}</div>
              <div className={`text-sm font-mono font-bold mt-0.5 ${k.accent}`}>{k.val}</div>
              <div className="text-[10px] font-mono text-slate-500">{k.sub}</div>
            </div>
          ))}
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950 p-2">
          {recentAsc.length === 0 ? (
            <div className="h-32 flex items-center justify-center text-slate-500 gap-1.5">
              <Activity className="w-3.5 h-3.5" />
              <span>{tr(dict, "runTrendsEmpty", "Run a collection to record pass rate and p95 latency trends.")}</span>
            </div>
          ) : (
            <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-36 block" role="img" aria-label={tr(dict, "runTrendsChartAria", "Pass rate and p95 latency sparkline")}>
              {[0, 0.5, 1].map((frac) => {
                const y = PAD.t + (H - PAD.t - PAD.b) * (1 - frac);
                return (
                  <g key={frac}>
                    <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="var(--color-slate-800)" strokeDasharray="3 3" />
                    <text x={PAD.l - 5} y={y + 3} textAnchor="end" fontSize={9} fontFamily="monospace" fill="#34d399">{Math.round(frac * 100)}%</text>
                    <text x={W - PAD.r + 5} y={y + 3} textAnchor="start" fontSize={9} fontFamily="monospace" fill="#fbbf24">{Math.round(chart.maxLat * frac)}ms</text>
                  </g>
                );
              })}
              <polyline fill="none" stroke="#34d399" strokeWidth={2.2} points={chart.passPolyline} />
              <polyline fill="none" stroke="#fbbf24" strokeWidth={1.8} strokeDasharray="4 2" points={chart.latPolyline} />
              {chart.passPts.map((pt, i) => <circle key={`p-${i}`} cx={pt.x} cy={pt.y} r={2.6} fill="#34d399" />)}
              {chart.latPts.map((pt, i) => <circle key={`l-${i}`} cx={pt.x} cy={pt.y} r={2.2} fill="#fbbf24" />)}
              <text x={PAD.l} y={H - 5} fontSize={9} fontFamily="monospace" fill="var(--color-slate-500)">{formatShortTime(recentAsc[0]!.timestampMs)}</text>
              <text x={W - PAD.r} y={H - 5} textAnchor="end" fontSize={9} fontFamily="monospace" fill="var(--color-slate-500)">{formatShortTime(recentAsc[recentAsc.length - 1]!.timestampMs)}</text>
            </svg>
          )}
        </div>

        {recentDesc.length > 0 && (
          <div className="overflow-auto max-h-44 rounded-lg border border-slate-800">
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 bg-slate-900 border-b border-slate-800 text-[10px] text-slate-400">
                <tr>
                  <th className="px-2.5 py-1.5 text-start font-medium">{tr(dict, "runTrendsColTime", "Time")}</th>
                  <th className="px-2.5 py-1.5 text-start font-medium">{tr(dict, "runTrendsColSuite", "Collection")}</th>
                  <th className="px-2.5 py-1.5 text-end font-medium">{tr(dict, "runTrendsColSteps", "Steps")}</th>
                  <th className="px-2.5 py-1.5 text-end font-medium">{tr(dict, "runTrendsColPass", "Pass %")}</th>
                  <th className="px-2.5 py-1.5 text-end font-medium">p95</th>
                  <th className="px-2.5 py-1.5 text-end font-medium" />
                </tr>
              </thead>
              <tbody className="font-mono text-[11px]">
                {recentDesc.map((pt) => (
                  <tr key={pt.id} className="border-b border-slate-800/70 hover:bg-slate-900/50">
                    <td className="px-2.5 py-1.5 text-slate-400 whitespace-nowrap">{formatShortTime(pt.timestampMs)}</td>
                    <td className="px-2.5 py-1.5 text-slate-200 font-sans truncate max-w-[170px]">
                      {pt.collectionName}
                      {pt.envName && <span className="ml-1.5 px-1.5 py-0.2 rounded bg-slate-800 text-indigo-300 font-mono text-[10px]">{pt.envName}</span>}
                    </td>
                    <td className="px-2.5 py-1.5 text-end text-slate-300">{pt.passedSteps}/{pt.totalSteps}</td>
                    <td className="px-2.5 py-1.5 text-end">
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] ${pt.passRatePct >= 95 ? "bg-emerald-950/70 text-emerald-300 border-emerald-500/30" : pt.passRatePct >= 70 ? "bg-amber-950/70 text-amber-300 border-amber-500/30" : "bg-rose-950/70 text-rose-300 border-rose-500/30"}`}>
                        {pt.passRatePct}%
                      </span>
                    </td>
                    <td className="px-2.5 py-1.5 text-end text-amber-300">{pt.p95LatencyMs} ms</td>
                    <td className="px-2.5 py-1.5 text-end whitespace-nowrap">
                      {pt.failedSteps > 0 ? (
                        <button
                          type="button"
                          disabled={!onReplayFailed}
                          onClick={() => onReplayFailed?.(pt)}
                          className="px-2 py-0.5 rounded bg-rose-950/80 border border-rose-500/40 text-rose-300 hover:bg-rose-500 hover:text-white disabled:opacity-40 font-sans text-[10px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RotateCcw className="w-3 h-3" /><span>{tr(dict, "runTrendsReplayFailed", "Replay Failed")}</span>
                        </button>
                      ) : (
                        <span className="text-[10px] font-sans text-emerald-500">OK</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Terminal className="w-4 h-4 text-indigo-400" />
            <h3 className="text-sm font-semibold text-slate-100">{tr(dict, "ciGenTitle", "CI/CD Pipeline Generator")}</h3>
          </div>
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800 flex-wrap">
            {CI_PIPELINE_TARGETS.map((item) => (
              <button
                key={item.target}
                type="button"
                onClick={() => setTarget(item.target)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${target === item.target ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-400">{tr(dict, "ciCollectionPath", "Collection Path")}</span>
            <input value={pathInput} onChange={(e) => setPathInput(e.target.value)} className={INP} />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-400">{tr(dict, "ciEnvName", "Environment")}</span>
            <input value={envInput} onChange={(e) => setEnvInput(e.target.value)} placeholder="staging" className={INP} />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-400">{tr(dict, "ciBranch", "Branch")}</span>
            <input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" className={INP} />
          </label>
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-4 flex-wrap text-slate-300">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={failOnError} onChange={(e) => setFailOnError(e.target.checked)} className="accent-indigo-500" />
              <span>{tr(dict, "ciFailOnError", "Fail on Error")}</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={includeJunit} onChange={(e) => setIncludeJunit(e.target.checked)} className="accent-indigo-500" />
              <span>{tr(dict, "ciJunitFlag", "JUnit XML Report")}</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={includeHtml} onChange={(e) => setIncludeHtml(e.target.checked)} className="accent-indigo-500" />
              <span>{tr(dict, "ciHtmlFlag", "HTML Report")}</span>
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" onClick={() => void handleCopy()} className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{tr(dict, "copy", "Copy")}</span>
            </button>
            <button type="button" onClick={() => void handleSave()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              <Download className="w-3.5 h-3.5" /><span>{tr(dict, "save", "Save")}</span>
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
          <div className="px-3 py-1.5 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 text-[11px]">
            <span className="font-mono text-indigo-300 truncate">{pipeline.filename}</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-mono text-[10px] uppercase">{pipeline.language}</span>
          </div>
          <pre className="p-3 overflow-x-auto max-h-60 font-mono text-[11px] leading-relaxed text-slate-200 select-text">
            <code>{pipeline.content}</code>
          </pre>
        </div>
      </section>
    </div>
  );
}
