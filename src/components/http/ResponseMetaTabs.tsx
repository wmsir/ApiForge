import { CheckCircle2, ShieldAlert, Sparkles, XCircle } from "lucide-react";
import type { I18nDict } from "../../i18n";
import type {
  AssertionResult,
  ExtractedVarResult,
  KeyValueItem,
  ResponseCookie,
  ScriptLogEntry,
  ScriptTestResult,
} from "../../types/api";
import { SECRET_MASK } from "../../utils/interpolation";
import { ScriptTracePanel } from "./ScriptTracePanel";

export function ResponseHeadersView({
  dict,
  headers,
}: {
  dict: I18nDict;
  headers: KeyValueItem[];
}) {
  return (
    <div className="flex-1 overflow-auto p-3 space-y-2">
      <div className="flex items-center gap-1.5 text-[11px] text-amber-400 bg-amber-950/60 border border-amber-500/30 rounded-md px-2.5 py-1.5">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
        <span>{dict.redactedHint}</span>
      </div>
      <table className="w-full text-xs font-mono border-collapse">
        <tbody>
          {headers.map((h, idx) => (
            <tr key={idx} className="border-b border-slate-800/70">
              <td className="py-1.5 pr-3 text-indigo-400 font-medium whitespace-nowrap">{h.key}</td>
              <td className="py-1.5 text-slate-200 break-all">{h.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResponseCookiesView({
  dict,
  cookies,
}: {
  dict: I18nDict;
  cookies: ResponseCookie[];
}) {
  if (cookies.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-500 p-6 text-center">
        {dict.noResponseCookies}
      </div>
    );
  }
  return (
    <div className="flex-1 overflow-auto p-3">
      <table className="w-full text-xs font-mono border-collapse">
        <thead>
          <tr className="border-b border-slate-800 text-[11px] font-sans text-slate-400 text-start">
            <th className="py-1.5 pr-3 font-medium text-start">{dict.cookieName}</th>
            <th className="py-1.5 pr-3 font-medium text-start">{dict.cookieValue}</th>
            <th className="py-1.5 pr-3 font-medium text-start">{dict.cookieDomain}</th>
            <th className="py-1.5 pr-3 font-medium text-start">{dict.cookiePath}</th>
            <th className="py-1.5 font-medium text-start">Flags</th>
          </tr>
        </thead>
        <tbody>
          {cookies.map((c, idx) => {
            const flags: string[] = [];
            if (c.secure) flags.push(dict.cookieSecure);
            if (c.httpOnly) flags.push(dict.cookieHttpOnly);
            if (c.sameSite) flags.push(`SameSite=${c.sameSite}`);
            if (c.expires) flags.push(c.expires);
            return (
              <tr key={`${c.name}-${idx}`} className="border-b border-slate-800/70">
                <td className="py-1.5 pr-3 text-indigo-400 font-medium whitespace-nowrap">
                  {c.name}
                </td>
                <td className="py-1.5 pr-3 text-slate-200 break-all max-w-48">{c.value}</td>
                <td className="py-1.5 pr-3 text-slate-300 whitespace-nowrap">{c.domain || "-"}</td>
                <td className="py-1.5 pr-3 text-slate-300 whitespace-nowrap">{c.path || "/"}</td>
                <td className="py-1.5 text-slate-400 text-[11px]">{flags.join(" · ") || "-"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ResponseAssertionsView({
  dict,
  assertions,
  scriptTests = [],
  scriptLogs = [],
}: {
  dict: I18nDict;
  assertions: AssertionResult[];
  scriptTests?: ScriptTestResult[];
  scriptLogs?: ScriptLogEntry[];
}) {
  const empty = assertions.length === 0 && scriptTests.length === 0 && scriptLogs.length === 0;
  return (
    <div className="flex-1 overflow-auto p-3 space-y-2">
      {empty ? (
        <div className="text-xs text-slate-500 text-center py-6">{dict.noAssertionsConfigured}</div>
      ) : (
        <>
          {assertions.map((a) => (
            <div
              key={a.ruleId}
              className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 text-xs ${
                a.passed
                  ? "bg-emerald-950/50 border-emerald-500/30 text-emerald-300"
                  : "bg-rose-950/50 border-rose-500/30 text-rose-300"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {a.passed ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0 text-rose-400" />
                )}
                <span className="font-mono font-semibold">{a.kind}</span>
                {a.target && <span className="font-mono text-slate-300">[{a.target}]</span>}
                <span className="text-slate-400 truncate">
                  {dict.assertionExpected}: {a.expected || dict.assertionExists} ·{" "}
                  {dict.assertionActual}: {a.actual}
                </span>
              </div>
              <span className="font-mono font-bold text-[11px]">
                {a.passed ? dict.passed : dict.failed}
              </span>
            </div>
          ))}

          {scriptTests.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-semibold text-indigo-300">{dict.scriptTestsTitle}</div>
              {scriptTests.map((t, idx) => (
                <div
                  key={`${t.name}-${idx}`}
                  className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 text-xs ${
                    t.passed
                      ? "bg-emerald-950/50 border-emerald-500/30 text-emerald-300"
                      : "bg-rose-950/50 border-rose-500/30 text-rose-300"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {t.passed ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="w-4 h-4 shrink-0 text-rose-400" />
                    )}
                    <span className="font-medium truncate">{t.name}</span>
                    {t.error && <span className="font-mono text-rose-300 truncate">— {t.error}</span>}
                  </div>
                  <span className="font-mono font-bold text-[11px]">
                    {t.passed ? dict.passed : dict.failed}
                  </span>
                </div>
              ))}
            </div>
          )}

          {scriptLogs.length > 0 && (
            <div className="space-y-1 pt-2 border-t border-slate-800/80">
              <div className="text-[11px] font-semibold text-slate-300">{dict.scriptLogsTitle}</div>
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] space-y-0.5">
                {scriptLogs.map((l, idx) => (
                  <div key={idx} className={l.level === "error" ? "text-rose-400" : l.level === "warn" ? "text-amber-300" : "text-slate-300"}>
                    [{l.phase}:{l.level}] {l.message}
                  </div>
                ))}
              </div>
            </div>
          )}
          <ScriptTracePanel
            dict={dict}
            logs={scriptLogs.map((l) => `[${l.phase}:${l.level}] ${l.message}`)}
            tests={scriptTests.map((t) => ({ name: t.name, passed: t.passed, error: t.error ?? undefined }))}
          />
        </>
      )}
    </div>
  );
}

export function ResponseExtractedBar({
  dict,
  extractedVars,
  autoApplyExtractors,
  onToggleAutoApply,
  onApplyExtractedVars,
}: {
  dict: I18nDict;
  extractedVars: ExtractedVarResult[];
  autoApplyExtractors: boolean;
  onToggleAutoApply: (next: boolean) => void;
  onApplyExtractedVars: (vars: ExtractedVarResult[]) => void;
}) {
  if (extractedVars.length === 0) return null;
  const matchedExtracted = extractedVars.filter((v) => v.matched && v.value !== null);
  return (
    <div className="px-3 py-1.5 border-b border-slate-800/80 bg-indigo-950/20 flex items-center justify-between gap-2 flex-wrap text-[11px]">
      <div className="flex items-center gap-1.5 flex-wrap font-mono">
        <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
        <span className="font-sans font-medium text-slate-300">{dict.extractedVarsTitle}:</span>
        {extractedVars.map((ex) => (
          <span
            key={ex.extractorId}
            className={`px-1.5 py-0.5 rounded border ${
              ex.matched
                ? "bg-emerald-950/60 text-emerald-300 border-emerald-500/30"
                : "bg-rose-950/60 text-rose-300 border-rose-500/30"
            }`}
          >
            {ex.targetVar || ex.name} ={" "}
            {ex.matched ? (ex.secret ? SECRET_MASK : ex.value) : dict.extractMiss}
          </span>
        ))}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <label className="flex items-center gap-1 text-slate-400 cursor-pointer">
          <input
            type="checkbox"
            checked={autoApplyExtractors}
            onChange={(e) => onToggleAutoApply(e.target.checked)}
            className="accent-indigo-500"
          />
          <span>{dict.autoApplyExtractors}</span>
        </label>
        {matchedExtracted.length > 0 && (
          <button
            type="button"
            onClick={() => onApplyExtractedVars(matchedExtracted)}
            className="px-2 py-0.5 rounded bg-indigo-500 hover:bg-indigo-600 text-white font-medium cursor-pointer"
          >
            {dict.applyToEnv}
          </button>
        )}
      </div>
    </div>
  );
}
