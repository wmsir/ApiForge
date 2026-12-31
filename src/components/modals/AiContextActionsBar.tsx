import {
  Activity, Check, Copy, FlaskConical, Loader2, PlusCircle, ShieldAlert, Sparkles, Stethoscope, Wand2, Wrench,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { runAiContextAction } from "../../services/v070Bridge";
import type { HttpRequestSpec, HttpResponseData, ProxyTrafficEntry } from "../../types/api";
import type { AiContextActionKind, AiContextActionResponse, ApiEndpointCase } from "../../types/v070";

export interface AiContextActionsBarProps {
  dict: I18nDict;
  activeRequest?: HttpRequestSpec | null;
  activeResponse?: HttpResponseData | null;
  trafficEntries?: ProxyTrafficEntry[];
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  language?: string;
  onApplyPatch?: (patchJson: string) => void;
  onAddCases?: (cases: ApiEndpointCase[], rawJson: string) => void;
  onSaveProxyRule?: (ruleJson: string) => void;
  onNotify?: (msg: string) => void;
}

const INP = "w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function parseGeneratedCases(res: AiContextActionResponse, requestId: string): ApiEndpointCase[] {
  let rawList: unknown[] = Array.isArray(res.items) ? res.items : [];
  if (rawList.length === 0 && res.generatedJson) {
    try {
      const parsed: unknown = JSON.parse(res.generatedJson);
      if (Array.isArray(parsed)) rawList = parsed;
    } catch { /* ignore */ }
  }
  return rawList.map((item, idx) => {
    const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const cat = rec.category === "normal" || rec.category === "edge" || rec.category === "security" ? rec.category : "edge";
    return {
      id: `ai-case-${Date.now().toString(36)}-${idx}`,
      requestId,
      name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : `AI Case #${idx + 1}`,
      category: cat,
      method: typeof rec.method === "string" ? rec.method : undefined,
      url: typeof rec.url === "string" ? rec.url : undefined,
      body: typeof rec.body === "string" ? rec.body : rec.body ? JSON.stringify(rec.body) : undefined,
      createdAtMs: Date.now(),
    };
  });
}

export function AiContextActionsBar({
  dict,
  activeRequest,
  activeResponse,
  trafficEntries = [],
  provider = "offline",
  baseUrl,
  apiKey,
  model,
  language,
  onApplyPatch,
  onAddCases,
  onSaveProxyRule,
  onNotify,
}: AiContextActionsBarProps) {
  const [rulePrompt, setRulePrompt] = useState("");
  const [busyAction, setBusyAction] = useState<AiContextActionKind | null>(null);
  const [results, setResults] = useState<Partial<Record<AiContextActionKind, AiContextActionResponse>>>({});
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const anomalyEntries = useMemo(
    () => trafficEntries.filter((e) => e.status >= 400 || e.durationMs > 500).slice(0, 30),
    [trafficEntries]
  );

  const runAction = async (action: AiContextActionKind) => {
    if (busyAction) return;
    setBusyAction(action);
    setErrMsg(null);
    try {
      const res = await runAiContextAction({
        action,
        prompt: action === "generate_proxy_rule" ? rulePrompt.trim() || "Mock /api/health with status 503 and 200ms delay" : undefined,
        requestJson: activeRequest ? JSON.stringify(activeRequest) : undefined,
        responseJson: activeResponse ? JSON.stringify({ status: activeResponse.status, statusText: activeResponse.statusText, durationMs: activeResponse.durationMs, headers: activeResponse.headers, body: activeResponse.body.slice(0, 4000) }) : undefined,
        trafficJson: action === "diagnose_traffic_anomaly" ? JSON.stringify(anomalyEntries.map((e) => ({ method: e.method, url: e.url, status: e.status, durationMs: e.durationMs, sizeBytes: e.sizeBytes }))) : undefined,
        provider,
        baseUrl,
        apiKey,
        model,
        language,
      });
      setResults((prev) => ({ ...prev, [action]: res }));
      if (!res.ok && res.error) setErrMsg(res.error);
      onNotify?.(res.summary || res.title);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify?.(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await copyTextToClipboard(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch { /* ignore */ }
  };

  const diagRes = results.diagnose_error;
  const casesRes = results.generate_edge_cases;
  const ruleRes = results.generate_proxy_rule;
  const triageRes = results.diagnose_traffic_anomaly;
  const parsedCases = useMemo(
    () => (casesRes ? parseGeneratedCases(casesRes, activeRequest?.id || "active") : []),
    [casesRes, activeRequest?.id]
  );

  return (
    <section className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <Sparkles className="w-4 h-4 text-indigo-400" />
          <span>{tr(dict, "aiContextActionsTitle", "One-Click Context AI Actions")}</span>
        </div>
        <span className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-[10px] font-mono text-slate-400">
          {provider}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {/* 1. Diagnose Error */}
        <div className="p-3 rounded-xl border border-slate-800 bg-slate-900/70 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5">
              <Stethoscope className="w-3.5 h-3.5 text-rose-400" />
              <span>{tr(dict, "aiCtxDiagnoseError", "Diagnose Error")}</span>
            </span>
            <button type="button" disabled={busyAction !== null} onClick={() => void runAction("diagnose_error")} className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busyAction === "diagnose_error" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wrench className="w-3 h-3" />}
              <span>{tr(dict, "run", "Run")}</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            {tr(dict, "aiCtxDiagnoseDesc", "Inspect active status, headers, and payload to identify root cause and fix patch.")}
          </p>
          {diagRes && (
            <div className="p-2 rounded-lg border border-slate-800 bg-slate-950 space-y-1.5">
              <div className="text-slate-200 font-medium">{diagRes.diagnosis || diagRes.summary}</div>
              {diagRes.patchJson && (
                <div className="space-y-1.5">
                  <pre className="p-1.5 rounded bg-slate-900 text-[10px] font-mono text-emerald-300 max-h-24 overflow-auto whitespace-pre-wrap break-all">{diagRes.patchJson}</pre>
                  <div className="flex items-center gap-1.5">
                    {onApplyPatch && (
                      <button type="button" onClick={() => onApplyPatch(diagRes.patchJson!)} className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                        <Check className="w-3 h-3" /><span>{tr(dict, "aiApplyPatch", "Apply Patch")}</span>
                      </button>
                    )}
                    <button type="button" onClick={() => void handleCopy("patch", diagRes.patchJson!)} className="px-2 py-1 rounded border border-slate-700 text-slate-300 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
                      {copiedKey === "patch" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{tr(dict, "copy", "Copy")}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Generate Edge/Security Cases */}
        <div className="p-3 rounded-xl border border-slate-800 bg-slate-900/70 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5">
              <FlaskConical className="w-3.5 h-3.5 text-amber-400" />
              <span>{tr(dict, "aiCtxEdgeCases", "Generate Edge / Security Cases")}</span>
            </span>
            <button type="button" disabled={busyAction !== null} onClick={() => void runAction("generate_edge_cases")} className="px-2.5 py-1 rounded-md bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busyAction === "generate_edge_cases" ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldAlert className="w-3 h-3" />}
              <span>{tr(dict, "generate", "Generate")}</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            {tr(dict, "aiCtxEdgeDesc", "Create boundary, null/empty, auth bypass, and injection test cases for this endpoint.")}
          </p>
          {casesRes && (
            <div className="p-2 rounded-lg border border-slate-800 bg-slate-950 space-y-1.5">
              <div className="text-slate-300">{casesRes.summary}</div>
              {parsedCases.length > 0 && (
                <ul className="space-y-1 max-h-24 overflow-y-auto">
                  {parsedCases.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-300">
                      <span className="truncate">{c.name}</span>
                      <span className="px-1.5 py-0.2 rounded bg-amber-950 border border-amber-500/40 text-amber-300 shrink-0">{c.category}</span>
                    </li>
                  ))}
                </ul>
              )}
              {onAddCases && (
                <button type="button" onClick={() => onAddCases(parsedCases, casesRes.generatedJson || "[]")} className="px-2 py-1 rounded bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                  <PlusCircle className="w-3 h-3" /><span>{tr(dict, "aiAddToCases", "Add to Cases")} ({parsedCases.length})</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* 3. NL -> Rewrite / Mock Rule */}
        <div className="p-3 rounded-xl border border-slate-800 bg-slate-900/70 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5">
              <Wand2 className="w-3.5 h-3.5 text-indigo-400" />
              <span>{tr(dict, "aiCtxProxyRule", "NL → Rewrite / Mock Rule")}</span>
            </span>
            <button type="button" disabled={busyAction !== null} onClick={() => void runAction("generate_proxy_rule")} className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busyAction === "generate_proxy_rule" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
              <span>{tr(dict, "generate", "Generate")}</span>
            </button>
          </div>
          <input value={rulePrompt} onChange={(e) => setRulePrompt(e.target.value)} placeholder={tr(dict, "aiCtxRulePh", "e.g. Rewrite /api/v1/user status to 503 with 300ms delay...")} className={INP} />
          {ruleRes && (
            <div className="p-2 rounded-lg border border-slate-800 bg-slate-950 space-y-1.5">
              <pre className="p-1.5 rounded bg-slate-900 text-[10px] font-mono text-indigo-200 max-h-24 overflow-auto whitespace-pre-wrap break-all">{ruleRes.generatedJson || ruleRes.summary}</pre>
              <div className="flex items-center gap-1.5">
                {onSaveProxyRule && ruleRes.generatedJson && (
                  <button type="button" onClick={() => onSaveProxyRule(ruleRes.generatedJson!)} className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                    <Check className="w-3 h-3" /><span>{tr(dict, "save", "Save Rule")}</span>
                  </button>
                )}
                {ruleRes.generatedJson && (
                  <button type="button" onClick={() => void handleCopy("rule", ruleRes.generatedJson!)} className="px-2 py-1 rounded border border-slate-700 text-slate-300 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
                    {copiedKey === "rule" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{tr(dict, "copy", "Copy")}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 4. Traffic Anomaly Triage */}
        <div className="p-3 rounded-xl border border-slate-800 bg-slate-900/70 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              <span>{tr(dict, "aiCtxTrafficTriage", "Traffic Anomaly Triage")}</span>
              <span className="px-1.5 py-0.2 rounded bg-slate-800 font-mono text-[10px] text-amber-300">{anomalyEntries.length}</span>
            </span>
            <button type="button" disabled={busyAction !== null} onClick={() => void runAction("diagnose_traffic_anomaly")} className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busyAction === "diagnose_traffic_anomaly" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Activity className="w-3 h-3" />}
              <span>{tr(dict, "aiTriageBtn", "Triage")}</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-400">
            {tr(dict, "aiCtxTriageDesc", "Analyze captured 4xx/5xx errors and slow (>500ms) requests for systemic bottlenecks.")}
          </p>
          {triageRes && (
            <div className="p-2 rounded-lg border border-slate-800 bg-slate-950 space-y-1">
              <div className="text-emerald-300 font-medium">{triageRes.summary}</div>
              {triageRes.diagnosis && <pre className="text-[10px] font-mono text-slate-300 max-h-24 overflow-auto whitespace-pre-wrap break-all">{triageRes.diagnosis}</pre>}
            </div>
          )}
        </div>
      </div>

      {errMsg && <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}
    </section>
  );
}
