import {
  AlertTriangle, Check, Copy, FileJson2, Play, RefreshCw, Save, ShieldAlert, Sparkles, Terminal, Zap,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { generateMocksFromSchema } from "../../services/v070Bridge";
import type { HttpRequestSpec, HttpResponseData } from "../../types/api";
import { methodBadgeClass, parseAndFormatJson, statusBadgeClass } from "../../utils/format";

export interface EndpointQuickMockRule {
  method: string;
  path: string;
  status: number;
  delayMs: number;
  body: string;
  errorRatePct: number;
}

export interface EndpointQuickMockViewProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  response: HttpResponseData | null;
  onSaveMockRule?: (rule: EndpointQuickMockRule) => void;
  onNotify?: (msg: string) => void;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "ANY"] as const;
const STATUS_PRESETS = [200, 201, 204, 400, 401, 404, 429, 500] as const;
const DEFAULT_BODY = '{\n  "ok": true,\n  "id": "mock-001",\n  "message": "Mocked response"\n}';
const INP = "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function deriveRoutePath(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "/api/mock";
  const withoutQuery = trimmed.split(/[?#]/)[0] ?? "";
  let candidate = withoutQuery;
  if (/^https?:\/\//i.test(candidate)) {
    try { candidate = new URL(candidate).pathname; } catch { candidate = candidate.replace(/^https?:\/\/[^/]*/i, ""); }
  } else if (/^\{\{[^}]+\}\}/.test(candidate)) {
    candidate = candidate.replace(/^\{\{[^}]+\}\}/, "");
  }
  const normalized = `/${candidate.replace(/^\/+/, "").replace(/\/{2,}/g, "/")}`;
  return normalized === "/" && !withoutQuery.endsWith("/") ? "/api/mock" : normalized;
}

function inferQuickSchema(sampleJson: string): string {
  const parsed = parseAndFormatJson(sampleJson);
  if (parsed.isJson && parsed.parsed && typeof parsed.parsed === "object" && !Array.isArray(parsed.parsed)) {
    const props: Record<string, { type: string }> = {};
    for (const [k, v] of Object.entries(parsed.parsed as Record<string, unknown>).slice(0, 20)) {
      const t = Array.isArray(v) ? "array" : v === null ? "string" : typeof v;
      props[k] = { type: t === "number" || t === "boolean" || t === "object" || t === "array" ? t : "string" };
    }
    return JSON.stringify({ type: "object", properties: props }, null, 2);
  }
  return JSON.stringify({
    type: "object",
    properties: {
      id: { type: "string", format: "uuid" },
      status: { type: "string" },
      ok: { type: "boolean" },
      timestamp: { type: "string", format: "date-time" },
    },
  }, null, 2);
}

export function EndpointQuickMockView({
  dict, request, response, onSaveMockRule, onNotify,
}: EndpointQuickMockViewProps) {
  const derivedPath = useMemo(() => deriveRoutePath(request.url), [request.url]);
  const [method, setMethod] = useState(request.method.toUpperCase() || "GET");
  const [path, setPath] = useState(derivedPath);
  const [status, setStatus] = useState(response?.status || 200);
  const [delayMs, setDelayMs] = useState(0);
  const [errorRatePct, setErrorRatePct] = useState(0);
  const [mockPort, setMockPort] = useState(9099);
  const [body, setBody] = useState(() => (response?.body.trim() ? parseAndFormatJson(response.body).formatted : DEFAULT_BODY));
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [schemaDraft, setSchemaDraft] = useState("");
  const [generating, setGenerating] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  useEffect(() => {
    setMethod(request.method.toUpperCase() || "GET");
    setPath(derivedPath);
  }, [request.id, request.method, derivedPath]);

  const normalizedPath = useMemo(() => {
    const p = path.trim();
    return p ? (p.startsWith("/") ? p : `/${p}`) : "/api/mock";
  }, [path]);

  const jsonCheck = useMemo(() => parseAndFormatJson(body), [body]);
  const mockUrl = `http://127.0.0.1:${mockPort}${normalizedPath}`;
  const curlCommand = useMemo(() => {
    const m = method === "ANY" ? "GET" : method;
    return m !== "GET" && m !== "HEAD" && m !== "DELETE"
      ? `curl -i -X ${m} "${mockUrl}" -H "Content-Type: application/json" -d '{}'`
      : `curl -i -X ${m} "${mockUrl}"`;
  }, [method, mockUrl]);

  const handleUseLatestResponse = () => {
    if (!response) return;
    const fmt = parseAndFormatJson(response.body);
    setBody(fmt.formatted || response.body);
    setStatus(response.status || 200);
    setErrMsg(null);
    onNotify?.(tr(dict, "quickMockLoadedResp", "Loaded latest response into mock template."));
  };

  const handleGenerateFromSchema = async () => {
    if (generating) return;
    setGenerating(true);
    setErrMsg(null);
    try {
      const schemaJson = schemaDraft.trim() || inferQuickSchema(response?.body || body);
      const res = await generateMocksFromSchema({
        schemaJson,
        basePath: normalizedPath,
        faultProfile: errorRatePct > 0 || delayMs > 0
          ? { latencyMinMs: delayMs, latencyMaxMs: delayMs, errorRatePct, errorStatus: status >= 400 ? status : 500, dropConnection: false }
          : null,
      });
      if (!res.ok) {
        setErrMsg(res.error || tr(dict, "quickMockSchemaFailed", "Failed to generate mock from schema."));
        return;
      }
      setBody(res.samplePayload !== undefined ? JSON.stringify(res.samplePayload, null, 2) : res.rulesJson);
      onNotify?.(res.summary || tr(dict, "quickMockSchemaOk", "Generated mock payload from schema."));
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setGenerating(false);
    }
  };

  const handleSave = () => {
    const rule: EndpointQuickMockRule = {
      method,
      path: normalizedPath,
      status: Math.max(100, Math.min(599, Number(status) || 200)),
      delayMs: Math.max(0, Math.min(15000, delayMs)),
      body,
      errorRatePct: Math.max(0, Math.min(100, errorRatePct)),
    };
    onSaveMockRule?.(rule);
    setSavedFlash(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setSavedFlash(false), 1800);
    onNotify?.(tr(dict, "quickMockSaved", `Mock rule saved & activated for ${rule.method} ${rule.path}`));
  };

  const handleCopyCurl = async () => {
    await copyTextToClipboard(curlCommand);
    setCopiedCurl(true);
    onNotify?.(tr(dict, "copied", "Copied"));
    setTimeout(() => setCopiedCurl(false), 1400);
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 bg-slate-950/60 text-slate-100 text-xs">
      <div className="max-w-4xl mx-auto space-y-3.5">
        <div className="flex items-start justify-between gap-3 flex-wrap border-b border-slate-800 pb-3">
          <div className="space-y-1 min-w-0">
            <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-100">
              <Zap className="w-4 h-4 text-indigo-400" />
              <span>{tr(dict, "quickMockTitle", "Endpoint Quick Mock")}</span>
              <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-bold ${methodBadgeClass(method)}`}>{method}</span>
            </div>
            <p className="text-[11px] text-slate-400">
              {tr(dict, "quickMockDesc", "Configure an instant local mock rule, latency delay, and fault injection for this endpoint.")}
            </p>
          </div>
          <button type="button" onClick={handleSave} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
            {savedFlash ? <Check className="w-3.5 h-3.5 text-emerald-200" /> : <Save className="w-3.5 h-3.5" />}
            <span>{savedFlash ? tr(dict, "quickMockActivated", "Saved & Active") : tr(dict, "quickMockSaveActivate", "Save & Activate Mock")}</span>
          </button>
        </div>

        {errMsg && (
          <div className="px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/50 text-rose-300 font-mono text-[11px] flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="break-all">{errMsg}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end rounded-xl border border-slate-800 bg-slate-900/60 p-3">
          <label className="md:col-span-2 space-y-1">
            <span className="block text-[11px] text-slate-400">{tr(dict, "method", "Method")}</span>
            <select value={method} onChange={(e) => setMethod(e.target.value)} className={`${INP} text-indigo-300`}>
              {METHODS.map((m) => <option key={m} value={m} className="bg-slate-900">{m}</option>)}
            </select>
          </label>
          <label className="md:col-span-6 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>{tr(dict, "quickMockPath", "Mock Route Path")}</span>
              {path !== derivedPath && (
                <button type="button" onClick={() => setPath(derivedPath)} className="text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-0.5 cursor-pointer">
                  <RefreshCw className="w-2.5 h-2.5" /><span>{tr(dict, "reset", "Reset")}</span>
                </button>
              )}
            </div>
            <input value={path} onChange={(e) => setPath(e.target.value)} placeholder="/api/v1/resource" className={INP} />
          </label>
          <label className="md:col-span-2 space-y-1">
            <span className="block text-[11px] text-slate-400">{tr(dict, "status", "HTTP Status")}</span>
            <input type="number" min={100} max={599} value={status} onChange={(e) => setStatus(Math.max(100, Math.min(599, Number(e.target.value) || 200)))} className={`${INP} font-bold ${statusBadgeClass(status)}`} />
          </label>
          <label className="md:col-span-2 space-y-1">
            <span className="block text-[11px] text-slate-400">{tr(dict, "quickMockPort", "Local Port")}</span>
            <input type="number" min={1024} max={65535} value={mockPort} onChange={(e) => setMockPort(Math.max(1024, Math.min(65535, Number(e.target.value) || 9099)))} className={INP} />
          </label>
          <div className="md:col-span-12 flex items-center gap-1.5 flex-wrap pt-1">
            <span className="text-[11px] text-slate-500 mr-1">{tr(dict, "quickMockPresets", "Status presets")}:</span>
            {STATUS_PRESETS.map((code) => (
              <button key={code} type="button" onClick={() => setStatus(code)} className={`px-2 py-0.5 rounded border font-mono text-[10px] cursor-pointer ${status === code ? statusBadgeClass(code) : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"}`}>
                {code}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-slate-300">{tr(dict, "quickMockLatency", "Simulated Latency Delay")}</span>
              <span className="font-mono text-indigo-300">{delayMs} ms</span>
            </div>
            <input type="range" min={0} max={5000} step={50} value={delayMs} onChange={(e) => setDelayMs(Number(e.target.value))} className="w-full accent-indigo-500 cursor-pointer" />
            <div className="flex justify-between text-[10px] font-mono text-slate-500"><span>0 ms</span><span>1000 ms</span><span>2500 ms</span><span>5000 ms</span></div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-slate-300 inline-flex items-center gap-1">
                <ShieldAlert className={`w-3.5 h-3.5 ${errorRatePct > 0 ? "text-amber-400" : "text-slate-500"}`} />
                <span>{tr(dict, "quickMockFaultRate", "Fault Injection Error Rate")}</span>
              </span>
              <span className={`font-mono ${errorRatePct > 0 ? "text-amber-300" : "text-slate-400"}`}>{errorRatePct}%</span>
            </div>
            <input type="range" min={0} max={100} step={5} value={errorRatePct} onChange={(e) => setErrorRatePct(Number(e.target.value))} className="w-full accent-amber-500 cursor-pointer" />
            <div className="flex justify-between text-[10px] font-mono text-slate-500"><span>0% (Off)</span><span>25%</span><span>50%</span><span>100%</span></div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <FileJson2 className="w-3.5 h-3.5 text-indigo-400" />
              <span className="font-semibold text-slate-200">{tr(dict, "quickMockBodyTitle", "Mock Response Body")}</span>
              <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${jsonCheck.isJson ? "border-emerald-500/30 bg-emerald-950/60 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-400"}`}>
                {jsonCheck.isJson ? "JSON" : "RAW"}
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button type="button" disabled={!response || !response.body.trim()} onClick={handleUseLatestResponse} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                <Play className="w-3 h-3 text-emerald-400" />
                <span>{tr(dict, "quickMockUseLatest", "Use Latest Response")}</span>
              </button>
              <button type="button" disabled={generating} onClick={() => void handleGenerateFromSchema()} className="px-2.5 py-1 rounded-md border border-indigo-500/50 bg-indigo-950/70 text-indigo-200 hover:bg-indigo-900/80 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                <Sparkles className="w-3 h-3 text-indigo-300" />
                <span>{generating ? tr(dict, "generating", "Generating...") : tr(dict, "quickMockGenSchema", "Generate from Schema")}</span>
              </button>
              <button type="button" onClick={() => setSchemaOpen((v) => !v)} className="px-2 py-1 rounded-md border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200 cursor-pointer">
                {schemaOpen ? tr(dict, "hideSchema", "Hide Schema") : tr(dict, "customSchema", "Schema Input")}
              </button>
            </div>
          </div>
          {schemaOpen && (
            <textarea rows={4} spellCheck={false} value={schemaDraft} onChange={(e) => setSchemaDraft(e.target.value)} placeholder='{"type":"object","properties":{"id":{"type":"string"},"name":{"type":"string"}}}' className={`${INP} resize-y text-indigo-200`} />
          )}
          <textarea rows={9} spellCheck={false} value={body} onChange={(e) => setBody(e.target.value)} className={`${INP} resize-y leading-relaxed`} />
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
              <Terminal className="w-3.5 h-3.5 text-emerald-400" />
              <span>{tr(dict, "quickMockCurlPreview", "Live Local Mock cURL Preview")}</span>
            </span>
            <button type="button" onClick={() => void handleCopyCurl()} className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
              {copiedCurl ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedCurl ? tr(dict, "copied", "Copied") : tr(dict, "copy", "Copy")}</span>
            </button>
          </div>
          <pre className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] text-emerald-300 overflow-x-auto whitespace-pre-wrap break-all">{curlCommand}</pre>
        </div>
      </div>
    </div>
  );
}
