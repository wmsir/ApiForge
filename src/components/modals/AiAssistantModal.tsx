import {
  BookText, Check, Copy, FlaskConical, Loader2, Play, Sparkles, Stethoscope, Wand2, X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { aiAssistRun } from "../../services/v050Bridge";
import type { HttpRequestSpec, HttpResponseData, KeyValueItem } from "../../types/api";
import type { AiAssistAction, AiAssistResponse } from "../../types/v050";
import type { ApiEndpointCase } from "../../types/v070";
import { AiContextActionsBar } from "./AiContextActionsBar";

export interface AiAssistantModalProps {
  open: boolean;
  onClose: () => void;
  dict: I18nDict;
  activeRequest: HttpRequestSpec;
  activeResponse: HttpResponseData | null;
  onApplyRequest: (next: HttpRequestSpec) => void;
  onApplyPostScript: (script: string) => void;
  onAddCases?: (cases: ApiEndpointCase[], rawJson: string) => void;
}

type ProviderKind = "offline" | "openai" | "ollama" | "custom";
const CFG_KEY = "apiforge.ai.config.v1";
const KEY_STORAGE = "apiforge.ai.apikey.v1";
const INP = "w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

const PROVIDER_DEFAULTS: Record<ProviderKind, { baseUrl: string; model: string }> = {
  offline: { baseUrl: "", model: "local-heuristic" },
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  ollama: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5-coder:7b" },
  custom: { baseUrl: "https://api.example.com/v1", model: "default" },
};

const ACTIONS: readonly { id: AiAssistAction; key: string; fb: string; phKey: string; phFb: string; icon: typeof Wand2 }[] = [
  { id: "generate_request", key: "aiTabGenReq", fb: "Generate Request", phKey: "aiPhGenReq", phFb: "Describe the API request, e.g. POST https://api.example.com/v1/users with Bearer token and JSON body...", icon: Wand2 },
  { id: "generate_tests", key: "aiTabGenTests", fb: "Generate Tests", phKey: "aiPhGenTests", phFb: "Optional focus for assertions, e.g. check status 200, latency < 500ms, and data.items array...", icon: FlaskConical },
  { id: "diagnose_error", key: "aiTabDiagnose", fb: "Diagnose Error", phKey: "aiPhDiagnose", phFb: "Optional error notes or paste failure message to analyze alongside the active response...", icon: Stethoscope },
  { id: "document_endpoint", key: "aiTabDocs", fb: "Generate Docs", phKey: "aiPhDocs", phFb: "Optional doc audience or extra usage notes for Markdown documentation...", icon: BookText },
];

function loadSavedConfig(): { provider: ProviderKind; baseUrl: string; model: string } {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(CFG_KEY) : null;
    if (raw) {
      const p = JSON.parse(raw) as Record<string, unknown>;
      const prov: ProviderKind = p.provider === "openai" || p.provider === "ollama" || p.provider === "custom" ? p.provider : "offline";
      return { provider: prov, baseUrl: typeof p.baseUrl === "string" ? p.baseUrl : PROVIDER_DEFAULTS[prov].baseUrl, model: typeof p.model === "string" ? p.model : PROVIDER_DEFAULTS[prov].model };
    }
  } catch { /* ignore */ }
  return { provider: "offline", baseUrl: "", model: "local-heuristic" };
}

function loadSavedKey(): string {
  try { return typeof sessionStorage !== "undefined" ? (sessionStorage.getItem(KEY_STORAGE) ?? "") : ""; }
  catch { return ""; }
}

function parseKv(raw: unknown, fb: KeyValueItem[]): KeyValueItem[] {
  if (!Array.isArray(raw)) return fb;
  const out: KeyValueItem[] = [];
  for (const item of raw) {
    if (item && typeof item === "object") {
      const r = item as Record<string, unknown>;
      if (typeof r.key === "string") out.push({ key: r.key, value: String(r.value ?? ""), enabled: r.enabled !== false });
    }
  }
  return out;
}

function mergeGeneratedRequest(base: HttpRequestSpec, generatedJson: string): HttpRequestSpec | null {
  try {
    const p = JSON.parse(generatedJson) as Record<string, unknown>;
    if (!p || typeof p !== "object" || Array.isArray(p)) return null;
    let body = base.body;
    if (p.body && typeof p.body === "object" && !Array.isArray(p.body)) {
      const b = p.body as Record<string, unknown>;
      body = typeof b.mode === "string" ? (b as unknown as HttpRequestSpec["body"]) : { mode: "json", content: JSON.stringify(b, null, 2) };
    } else if (typeof p.body === "string" && p.body.trim()) {
      body = { mode: "json", content: p.body };
    }
    return {
      ...base,
      name: typeof p.name === "string" && p.name.trim() ? p.name.trim() : base.name,
      method: typeof p.method === "string" && p.method.trim() ? p.method.toUpperCase() : base.method,
      url: typeof p.url === "string" && p.url.trim() ? p.url.trim() : base.url,
      headers: parseKv(p.headers, base.headers),
      params: parseKv(p.params, base.params),
      body,
      description: typeof p.description === "string" ? p.description : base.description,
    };
  } catch { return null; }
}

export function AiAssistantModal({
  open, onClose, dict, activeRequest, activeResponse, onApplyRequest, onApplyPostScript, onAddCases,
}: AiAssistantModalProps) {
  const titleId = useId();
  const initial = useMemo(loadSavedConfig, []);
  const [provider, setProvider] = useState<ProviderKind>(initial.provider);
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
  const [model, setModel] = useState(initial.model);
  const [apiKey, setApiKey] = useState(loadSavedKey);
  const [action, setAction] = useState<AiAssistAction>("generate_request");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AiAssistResponse | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [appliedTag, setAppliedTag] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(CFG_KEY, JSON.stringify({ provider, baseUrl, model }));
      if (typeof sessionStorage !== "undefined") {
        if (apiKey) sessionStorage.setItem(KEY_STORAGE, apiKey);
        else sessionStorage.removeItem(KEY_STORAGE);
      }
    } catch { /* ignore */ }
  }, [provider, baseUrl, model, apiKey]);

  if (!open) return null;
  const activeMeta = ACTIONS.find((a) => a.id === action) ?? ACTIONS[0]!;

  const handleRun = async () => {
    if (busy) return;
    setBusy(true);
    setErrMsg(null);
    setAppliedTag(null);
    try {
      const res = await aiAssistRun({
        action, prompt: prompt.trim(), requestJson: JSON.stringify(activeRequest),
        responseJson: activeResponse ? JSON.stringify(activeResponse) : "",
        provider, baseUrl: baseUrl.trim(), apiKey: apiKey.trim(), model: model.trim(), language: "auto",
      });
      setResult(res);
      if (!res.ok && res.error) setErrMsg(res.error);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleApplyGeneratedReq = () => {
    if (!result?.generatedJson) return;
    const merged = mergeGeneratedRequest(activeRequest, result.generatedJson);
    if (!merged) { setErrMsg(tr(dict, "aiInvalidReqJson", "Generated JSON could not be parsed as a request.")); return; }
    onApplyRequest(merged);
    setAppliedTag("req");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-4xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[88vh] text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">{tr(dict, "aiModalTitle", "AI API Assistant")}</h3>
            <span className="px-2 py-0.5 rounded-full bg-indigo-950 border border-indigo-500/40 text-indigo-300 font-mono text-[10px]">
              {provider === "offline" ? tr(dict, "aiOfflineBadge", "Offline Smart") : model || provider}
            </span>
          </div>
          <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/60">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-3 space-y-1">
              <span className="block text-[10px] text-slate-400 uppercase">{tr(dict, "aiProviderLabel", "Provider")}</span>
              <select value={provider} onChange={(e) => { const next = e.target.value as ProviderKind; setProvider(next); setBaseUrl(PROVIDER_DEFAULTS[next].baseUrl); setModel(PROVIDER_DEFAULTS[next].model); }} className={INP}>
                <option value="offline" className="bg-slate-900">{tr(dict, "aiProvOffline", "Offline Smart Mode")}</option>
                <option value="openai" className="bg-slate-900">{tr(dict, "aiProvOpenAi", "OpenAI-Compatible")}</option>
                <option value="ollama" className="bg-slate-900">{tr(dict, "aiProvOllama", "Ollama (Local)")}</option>
                <option value="custom" className="bg-slate-900">{tr(dict, "aiProvCustom", "Custom Endpoint")}</option>
              </select>
            </label>
            {provider !== "offline" ? (
              <>
                <label className="sm:col-span-4 space-y-1">
                  <span className="block text-[10px] text-slate-400 uppercase">{tr(dict, "aiBaseUrlLabel", "Base URL")}</span>
                  <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" className={`${INP} font-mono`} />
                </label>
                <label className="sm:col-span-2 space-y-1">
                  <span className="block text-[10px] text-slate-400 uppercase">{tr(dict, "aiModelLabel", "Model")}</span>
                  <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="gpt-4o-mini" className={`${INP} font-mono`} />
                </label>
                <label className="sm:col-span-3 space-y-1">
                  <span className="block text-[10px] text-slate-400 uppercase">{tr(dict, "aiApiKeyLabel", "API Key (Session)")}</span>
                  <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={provider === "ollama" ? "(optional)" : "sk-..."} autoComplete="off" className={`${INP} font-mono`} />
                </label>
              </>
            ) : (
              <div className="sm:col-span-9 px-3 py-1.5 rounded-md border border-emerald-500/30 bg-emerald-950/30 text-emerald-300 text-[11px]">
                {tr(dict, "aiOfflineDesc", "Runs locally with zero API key or cloud upload. Switch provider anytime to use your own model.")}
              </div>
            )}
          </div>
        </div>

        <div className="px-4 pt-2 border-b border-slate-800 bg-slate-950/30 flex items-center gap-1 flex-wrap" role="tablist">
          {ACTIONS.map((tab) => {
            const Icon = tab.icon;
            return (
              <button key={tab.id} type="button" role="tab" aria-selected={action === tab.id} onClick={() => setAction(tab.id)} className={`px-3 py-1.5 rounded-t-md border-b-2 inline-flex items-center gap-1.5 font-semibold cursor-pointer ${action === tab.id ? "border-indigo-500 text-indigo-300 bg-slate-900" : "border-transparent text-slate-400 hover:text-slate-200"}`}>
                <Icon className="w-3.5 h-3.5" /><span>{tr(dict, tab.key, tab.fb)}</span>
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <AiContextActionsBar
            dict={dict}
            activeRequest={activeRequest}
            activeResponse={activeResponse}
            provider={provider}
            baseUrl={baseUrl}
            apiKey={apiKey}
            model={model}
            onAddCases={onAddCases}
            onApplyPatch={(patchJson) => {
              try {
                const parsed = JSON.parse(patchJson) as Partial<HttpRequestSpec>;
                onApplyRequest({ ...activeRequest, ...parsed });
              } catch { /* ignore invalid JSON */ }
            }}
          />
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
              <span className="truncate">Context: <strong className="text-indigo-300">{activeRequest.method}</strong> {activeRequest.url || "/"}</span>
              <span>{activeResponse ? `HTTP ${activeResponse.status} · ${activeResponse.durationMs}ms` : tr(dict, "aiNoRespYet", "No response yet")}</span>
            </div>
            <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={tr(dict, activeMeta.phKey, activeMeta.phFb)} className={`${INP} resize-y`} />
            <div className="flex justify-end">
              <button type="button" disabled={busy} onClick={() => void handleRun()} className="px-4 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                <span>{tr(dict, "aiRunBtn", "Run Assistant")}</span>
              </button>
            </div>
          </div>

          {errMsg && <div className="px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}

          {result && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 overflow-hidden space-y-3 p-3">
              <div className="flex items-center justify-between gap-2 flex-wrap border-b border-slate-800 pb-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold text-slate-100 truncate">{result.title || tr(dict, activeMeta.key, activeMeta.fb)}</span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">{result.mode}</span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {result.generatedJson && (
                    <button type="button" onClick={handleApplyGeneratedReq} className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                      {appliedTag === "req" ? <Check className="w-3 h-3" /> : <Wand2 className="w-3 h-3" />}
                      <span>{tr(dict, "aiApplyWorkbench", "Apply to Workbench")}</span>
                    </button>
                  )}
                  {result.generatedScript && (
                    <button type="button" onClick={() => { onApplyPostScript(result.generatedScript ?? ""); setAppliedTag("script"); }} className="px-2.5 py-1 rounded bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                      {appliedTag === "script" ? <Check className="w-3 h-3" /> : <FlaskConical className="w-3 h-3" />}
                      <span>{tr(dict, "aiAppendScript", "Append to Post-Script")}</span>
                    </button>
                  )}
                  <button type="button" onClick={() => void copyTextToClipboard(result.markdown || result.generatedScript || result.generatedJson || "").then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
                    {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copied ? dict.copied : dict.copyCode}</span>
                  </button>
                </div>
              </div>
              {result.markdown && <pre className="p-3 rounded-lg border border-slate-800 bg-slate-900/90 text-slate-200 font-mono text-[11px] whitespace-pre-wrap break-words max-h-60 overflow-y-auto">{result.markdown}</pre>}
              {result.generatedJson && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase text-emerald-400">{tr(dict, "aiGeneratedReqPreview", "Generated Request Preview")}</div>
                  <pre className="p-2.5 rounded-lg border border-emerald-500/30 bg-slate-950 text-emerald-300 font-mono text-[11px] overflow-x-auto max-h-48">{result.generatedJson}</pre>
                </div>
              )}
              {result.generatedScript && (
                <div className="space-y-1">
                  <div className="text-[10px] font-semibold uppercase text-indigo-400">{tr(dict, "aiGeneratedScriptPreview", "Generated Test Assertions")}</div>
                  <pre className="p-2.5 rounded-lg border border-indigo-500/30 bg-slate-950 text-indigo-300 font-mono text-[11px] overflow-x-auto max-h-48">{result.generatedScript}</pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
