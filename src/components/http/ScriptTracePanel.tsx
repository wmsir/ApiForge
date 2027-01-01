import {
  Activity, ArrowRight, CheckCircle2, Clock, GitCompare, Search, Terminal, XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { ScriptVarDiff } from "../../types/v080";

export interface ScriptTraceTestItem {
  name: string;
  passed: boolean;
  error?: string;
}

export interface ScriptTracePanelProps {
  dict: I18nDict;
  logs?: string[];
  tests?: ScriptTraceTestItem[];
  varDiffs?: ScriptVarDiff[];
  preDurationMs?: number;
  postDurationMs?: number;
}

type LogLevel = "error" | "warn" | "info" | "log";

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function parseLogEntry(raw: string): { level: LogLevel; text: string } {
  const m = raw.match(/^\s*\[?(error|warn|warning|info|debug|log)\]?[:\s-]+(.*)$/i);
  if (!m) return { level: "log", text: raw };
  const tag = (m[1] ?? "log").toLowerCase();
  const level: LogLevel = tag === "error" ? "error" : tag.startsWith("warn") ? "warn" : tag === "info" ? "info" : "log";
  return { level, text: (m[2] ?? raw).trim() };
}

const LEVEL_BADGE: Record<LogLevel, string> = {
  error: "border-rose-500/40 bg-rose-950/70 text-rose-300",
  warn: "border-amber-500/40 bg-amber-950/70 text-amber-300",
  info: "border-sky-500/40 bg-sky-950/70 text-sky-300",
  log: "border-slate-700 bg-slate-900 text-slate-300",
};

function scopeBadgeClass(scope: string): string {
  switch (scope.toLowerCase()) {
    case "environment": return "border-indigo-500/40 bg-indigo-950/70 text-indigo-300";
    case "globals": return "border-violet-500/40 bg-violet-950/70 text-violet-300";
    case "collection": return "border-sky-500/40 bg-sky-950/70 text-sky-300";
    default: return "border-slate-700 bg-slate-900 text-slate-300";
  }
}

export function ScriptTracePanel({
  dict, logs = [], tests = [], varDiffs = [], preDurationMs, postDurationMs,
}: ScriptTracePanelProps) {
  const [logFilter, setLogFilter] = useState<"all" | LogLevel>("all");
  const [logSearch, setLogSearch] = useState("");
  const [testFilter, setTestFilter] = useState<"all" | "passed" | "failed">("all");

  const parsedLogs = useMemo(() => logs.map((line, i) => ({ id: i, ...parseLogEntry(line) })), [logs]);
  const visibleLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return parsedLogs.filter((entry) => {
      if (logFilter !== "all" && entry.level !== logFilter) return false;
      return !q || entry.text.toLowerCase().includes(q);
    });
  }, [parsedLogs, logFilter, logSearch]);

  const passedCount = useMemo(() => tests.filter((t) => t.passed).length, [tests]);
  const failedCount = tests.length - passedCount;
  const visibleTests = useMemo(() => {
    if (testFilter === "passed") return tests.filter((t) => t.passed);
    if (testFilter === "failed") return tests.filter((t) => !t.passed);
    return tests;
  }, [tests, testFilter]);

  const preMs = typeof preDurationMs === "number" && Number.isFinite(preDurationMs) ? Math.max(0, preDurationMs) : null;
  const postMs = typeof postDurationMs === "number" && Number.isFinite(postDurationMs) ? Math.max(0, postDurationMs) : null;
  const totalScriptMs = (preMs ?? 0) + (postMs ?? 0);
  const prePct = totalScriptMs > 0 && preMs !== null ? Math.round((preMs / totalScriptMs) * 100) : 50;

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 bg-slate-950 text-slate-100 text-xs">
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
            <Activity className="w-3.5 h-3.5 text-indigo-400" />
            <span>{tr(dict, "scriptTraceTimeline", "Execution Trace Timeline")}</span>
          </span>
          <span className="font-mono text-[11px] text-slate-400 inline-flex items-center gap-1">
            <Clock className="w-3 h-3" />
            <span>{tr(dict, "scriptTraceTotal", "Script Total")}: {totalScriptMs} ms</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-2">
          <div className="rounded-lg border border-amber-500/35 bg-amber-950/20 p-2.5 space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-amber-300">{tr(dict, "traceStagePre", "1. Pre-Request")}</span>
              <span className="font-mono text-[10px] text-amber-200">{preMs !== null ? `${preMs} ms` : "—"}</span>
            </div>
            <div className="text-[11px] text-slate-400">
              {preMs !== null ? tr(dict, "traceExecuted", "Executed before request dispatch") : tr(dict, "traceIdle", "No timing recorded")}
            </div>
          </div>

          <ArrowRight className="w-4 h-4 text-slate-600 hidden md:block" />

          <div className="rounded-lg border border-indigo-500/35 bg-indigo-950/25 p-2.5 space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-indigo-300">{tr(dict, "traceStageHttp", "2. HTTP Exchange")}</span>
              <span className="px-1.5 py-0.2 rounded bg-indigo-950 border border-indigo-500/40 font-mono text-[10px] text-indigo-300">WIRE</span>
            </div>
            <div className="text-[11px] text-slate-400">
              {tr(dict, "traceHttpDesc", "Request dispatched & response captured")}
            </div>
          </div>

          <ArrowRight className="w-4 h-4 text-slate-600 hidden md:block" />

          <div className={`rounded-lg border p-2.5 space-y-1 ${failedCount > 0 ? "border-rose-500/40 bg-rose-950/25" : "border-emerald-500/35 bg-emerald-950/20"}`}>
            <div className="flex items-center justify-between">
              <span className={`font-semibold ${failedCount > 0 ? "text-rose-300" : "text-emerald-300"}`}>
                {tr(dict, "traceStagePost", "3. Post-Response")}
              </span>
              <span className="font-mono text-[10px] text-slate-200">{postMs !== null ? `${postMs} ms` : "—"}</span>
            </div>
            <div className="text-[11px] text-slate-400">
              {tests.length > 0
                ? `${passedCount}/${tests.length} ${tr(dict, "assertionsPassed", "assertions passed")}`
                : tr(dict, "tracePostReady", "Post-response hooks & tests")}
            </div>
          </div>
        </div>

        {totalScriptMs > 0 && (
          <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden flex">
            <div className="bg-amber-400" style={{ width: `${prePct}%` }} title={`Pre-Request: ${preMs ?? 0} ms`} />
            <div className="bg-emerald-400 flex-1" title={`Post-Response: ${postMs ?? 0} ms`} />
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-200">{tr(dict, "scriptTraceAssertions", "Assertion Summary")}</span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-950 border border-emerald-500/40 font-mono text-[10px] text-emerald-300">
              {passedCount} {tr(dict, "passed", "Passed")}
            </span>
            {failedCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-rose-950 border border-rose-500/40 font-mono text-[10px] text-rose-300">
                {failedCount} {tr(dict, "failed", "Failed")}
              </span>
            )}
          </div>
          {tests.length > 0 && (
            <div className="flex items-center gap-1">
              {(["all", "passed", "failed"] as const).map((f) => (
                <button key={f} type="button" onClick={() => setTestFilter(f)} className={`px-2 py-0.5 rounded border text-[10px] capitalize cursor-pointer ${testFilter === f ? "border-indigo-500/60 bg-indigo-950 text-indigo-300" : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"}`}>{f}</button>
              ))}
            </div>
          )}
        </div>
        {visibleTests.length === 0 ? (
          <div className="text-slate-500 py-2">{tr(dict, "scriptTraceNoTests", "No script assertions recorded for this execution.")}</div>
        ) : (
          <div className="space-y-1.5">
            {visibleTests.map((t, idx) => (
              <div key={`${t.name}-${idx}`} className={`px-2.5 py-1.5 rounded-lg border flex items-start gap-2 ${t.passed ? "border-emerald-500/25 bg-emerald-950/20" : "border-rose-500/35 bg-rose-950/30"}`}>
                {t.passed ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" /> : <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />}
                <div className="min-w-0 flex-1">
                  <div className={t.passed ? "text-slate-200" : "text-rose-200 font-medium"}>{t.name}</div>
                  {t.error && <div className="font-mono text-[11px] text-rose-300/90 mt-0.5 break-all">{t.error}</div>}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
            <GitCompare className="w-3.5 h-3.5 text-indigo-400" />
            <span>{tr(dict, "scriptTraceVarDiffs", "Variable Mutation Diff")}</span>
          </span>
          <span className="font-mono text-[10px] text-slate-400">{varDiffs.length} {tr(dict, "changes", "changes")}</span>
        </div>
        {varDiffs.length === 0 ? (
          <div className="text-slate-500 py-2">{tr(dict, "scriptTraceNoDiffs", "No environment or collection variables were mutated.")}</div>
        ) : (
          <div className="rounded-lg border border-slate-800 overflow-x-auto">
            <table className="w-full text-[11px] font-mono border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/70 text-slate-400 font-sans">
                  <th className="px-2.5 py-1.5 text-start font-medium">{tr(dict, "scope", "Scope")}</th>
                  <th className="px-2.5 py-1.5 text-start font-medium">{tr(dict, "key", "Key")}</th>
                  <th className="px-2.5 py-1.5 text-start font-medium">{tr(dict, "beforeAfter", "Before → After")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {varDiffs.map((d, idx) => (
                  <tr key={`${d.scope}-${d.key}-${idx}`} className="bg-slate-950/40">
                    <td className="px-2.5 py-1.5 whitespace-nowrap">
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] ${scopeBadgeClass(d.scope)}`}>{d.scope}</span>
                    </td>
                    <td className="px-2.5 py-1.5 text-indigo-300 font-semibold break-all">{d.key}</td>
                    <td className="px-2.5 py-1.5 break-all">
                      <span className={d.before === null ? "text-slate-500 italic" : "text-rose-300 line-through"}>
                        {d.before === null ? "(unset)" : d.before}
                      </span>
                      <span className="mx-1.5 text-slate-500">→</span>
                      <span className={d.after === null ? "text-rose-400 italic" : "text-emerald-300 font-semibold"}>
                        {d.after === null ? "(deleted)" : d.after}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
            <Terminal className="w-3.5 h-3.5 text-emerald-400" />
            <span>{tr(dict, "scriptTraceConsole", "Console Logs")} ({parsedLogs.length})</span>
          </span>
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="relative">
              <Search className="w-3 h-3 text-slate-500 absolute left-2 top-1.5" />
              <input value={logSearch} onChange={(e) => setLogSearch(e.target.value)} placeholder={tr(dict, "filterLogs", "Filter logs...")} className="pl-6 pr-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-200 outline-none focus:border-indigo-500 w-36" />
            </div>
            {(["all", "error", "warn", "info", "log"] as const).map((lvl) => (
              <button key={lvl} type="button" onClick={() => setLogFilter(lvl)} className={`px-1.5 py-0.5 rounded border uppercase font-mono text-[10px] cursor-pointer ${logFilter === lvl ? "border-indigo-500/60 bg-indigo-950 text-indigo-300" : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"}`}>{lvl}</button>
            ))}
          </div>
        </div>
        {visibleLogs.length === 0 ? (
          <div className="text-slate-500 py-2">{tr(dict, "scriptTraceNoLogs", "No console output recorded.")}</div>
        ) : (
          <div className="rounded-lg border border-slate-800 bg-slate-950 divide-y divide-slate-800/70 max-h-56 overflow-y-auto font-mono text-[11px]">
            {visibleLogs.map((entry) => (
              <div key={entry.id} className="px-2.5 py-1.5 flex items-start gap-2">
                <span className={`px-1.5 py-0.2 rounded border uppercase text-[9px] shrink-0 ${LEVEL_BADGE[entry.level]}`}>{entry.level}</span>
                <span className="text-slate-200 whitespace-pre-wrap break-all">{entry.text}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
