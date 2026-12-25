import { Code2, Plus, Save, Sparkles, Trash2 } from "lucide-react";
import type { I18nDict, Locale } from "../../i18n";
import type { ProxyScriptRule } from "../../types/protocols";
import { PROXY_SCRIPT_SNIPPETS } from "../../utils/proxyScriptRunner";

export interface ProxyScriptTabProps {
  dict: I18nDict;
  locale: Locale;
  rules: ProxyScriptRule[];
  onChange: (next: ProxyScriptRule[]) => void;
  onSave: () => void;
}

const DEFAULT_STARTER_CODE = [
  "function onRequest(context, request) {",
  "  request.headers['X-ApiForge-Script'] = 'active';",
  "}",
  "",
  "function onResponse(context, request, response) {",
  "  response.headers['X-Intercepted-By'] = 'ApiForge';",
  "}",
].join("\n");

const PYTHON_STARTER_CODE = [
  "def onRequest(context, request):",
  "    request.headers['X-ApiForge-Py'] = 'active'",
  "    return request",
  "",
  "def onResponse(context, request, response):",
  "    response.headers['X-Intercepted-By'] = 'ApiForge-Python'",
  "    return response",
].join("\n");

const HTTP_METHODS = ["", "GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function tr(dict: I18nDict, key: string, fallback: string): string {
  const val = (dict as Record<string, string>)[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

export function ProxyScriptTab({
  dict,
  locale,
  rules,
  onChange,
  onSave,
}: ProxyScriptTabProps) {
  const isZh = locale.startsWith("zh");

  const addRule = () => {
    const next: ProxyScriptRule = {
      id: `scr-${Date.now()}`,
      name: `Script #${rules.length + 1}`,
      enabled: true,
      urlPattern: "*api.example.com*",
      method: "",
      phase: "both",
      language: "javascript",
      code: DEFAULT_STARTER_CODE,
    };
    onChange([next, ...rules]);
  };

  const updateRule = (id: string, patch: Partial<ProxyScriptRule>) => {
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const applySnippet = (
    rule: ProxyScriptRule,
    snippetCode: string,
    snippetPhase: ProxyScriptRule["phase"]
  ) => {
    const trimmed = rule.code.trim();
    const isStarter = !trimmed || trimmed === DEFAULT_STARTER_CODE.trim();
    const nextCode = isStarter ? snippetCode : `${rule.code.trimEnd()}\n\n${snippetCode}`;
    const nextPhase = isStarter ? snippetPhase : rule.phase;
    updateRule(rule.id, { code: nextCode, phase: nextPhase });
  };

  const phaseSelectClass = (phase: string) => {
    if (phase === "request") return "border-sky-500/40 bg-sky-950/60 text-sky-300";
    if (phase === "response") return "border-emerald-500/40 bg-emerald-950/60 text-emerald-300";
    return "border-indigo-500/40 bg-indigo-950/60 text-indigo-300";
  };

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs text-slate-400">
          {tr(
            dict,
            "proxyScriptHint",
            "Run real-time JavaScript hooks on matching proxied requests and responses"
          )}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={addRule}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-xs text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.proxyAddRule}</span>
          </button>
          <button
            type="button"
            onClick={onSave}
            className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{dict.proxyApplyRules}</span>
          </button>
        </div>
      </div>

      <div className="px-3 py-2 rounded-lg border border-slate-800 bg-slate-950/70 text-[11px] text-slate-400 flex items-center gap-2">
        <Code2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
        <span className="font-mono leading-relaxed">
          {tr(
            dict,
            "proxyScriptApiHint",
            "Hooks: onRequest(context, request) & onResponse(context, request, response) · Helpers: headers, body, json(), setJson(), context.abort()"
          )}
        </span>
      </div>

      {rules.length === 0 ? (
        <div className="p-8 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
          {dict.proxyNoRules}
        </div>
      ) : (
        <div className="space-y-3">
          {rules.map((r) => (
            <div
              key={r.id}
              className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 space-y-2.5"
            >
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="checkbox"
                  checked={r.enabled}
                  onChange={(e) => updateRule(r.id, { enabled: e.target.checked })}
                  aria-label={dict.enabled}
                  className="accent-indigo-500 cursor-pointer"
                />
                <input
                  value={r.name}
                  onChange={(e) => updateRule(r.id, { name: e.target.value })}
                  placeholder={dict.nameLabel}
                  className="w-40 px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100 font-medium outline-none focus:border-indigo-500"
                />
                <select
                  value={r.phase}
                  onChange={(e) =>
                    updateRule(r.id, { phase: e.target.value as ProxyScriptRule["phase"] })
                  }
                  className={`px-2 py-1 rounded border font-medium outline-none ${phaseSelectClass(r.phase)}`}
                >
                  <option value="request" className="bg-slate-900 text-slate-100">
                    {dict.proxyTabRequest}
                  </option>
                  <option value="response" className="bg-slate-900 text-slate-100">
                    {dict.proxyTabResponse}
                  </option>
                  <option value="both" className="bg-slate-900 text-slate-100">
                    {dict.proxyBpBoth}
                  </option>
                </select>
                <select
                  aria-label={tr(dict, "proxyScriptLang", "Script Language")}
                  value={r.language === "python" ? "python" : "javascript"}
                  onChange={(e) => {
                    const lang = e.target.value === "python" ? "python" : "javascript";
                    const trimmed = r.code.trim();
                    const nextCode =
                      lang === "python" && (!trimmed || trimmed === DEFAULT_STARTER_CODE.trim())
                        ? PYTHON_STARTER_CODE
                        : lang === "javascript" && (!trimmed || trimmed === PYTHON_STARTER_CODE.trim())
                          ? DEFAULT_STARTER_CODE
                          : r.code;
                    updateRule(r.id, { language: lang, code: nextCode });
                  }}
                  className="px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-amber-300 outline-none focus:border-indigo-500"
                >
                  <option value="javascript" className="bg-slate-900">JavaScript</option>
                  <option value="python" className="bg-slate-900">Python</option>
                </select>
                <select
                  value={r.method}
                  onChange={(e) => updateRule(r.id, { method: e.target.value })}
                  className="px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-200 outline-none focus:border-indigo-500"
                >
                  {HTTP_METHODS.map((m) => (
                    <option key={m || "ALL"} value={m} className="bg-slate-900">
                      {m || "ALL"}
                    </option>
                  ))}
                </select>
                <input
                  value={r.urlPattern}
                  onChange={(e) => updateRule(r.id, { urlPattern: e.target.value })}
                  placeholder="URL wildcard (*api*) or /regex/"
                  className="flex-1 min-w-44 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => onChange(rules.filter((x) => x.id !== r.id))}
                  aria-label={dict.deleteRequest}
                  className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] text-slate-400 inline-flex items-center gap-1 mr-1">
                  <Sparkles className="w-3 h-3 text-indigo-400" />
                  <span>{dict.scriptSnippetsTitle}:</span>
                </span>
                {PROXY_SCRIPT_SNIPPETS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => applySnippet(r, s.code, s.phase)}
                    className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-300 hover:border-indigo-500/60 hover:text-indigo-300 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-2.5 h-2.5 text-indigo-400" />
                    <span>{isZh ? s.titleZh : s.titleEn}</span>
                  </button>
                ))}
              </div>

              <textarea
                rows={7}
                spellCheck={false}
                value={r.code}
                onChange={(e) => updateRule(r.id, { code: e.target.value })}
                placeholder={tr(
                  dict,
                  "proxyScriptPlaceholder",
                  "function onRequest(context, request) { ... }"
                )}
                className="w-full p-2.5 font-mono text-[11px] leading-relaxed rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
