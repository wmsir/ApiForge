import {
  CheckCircle2,
  Filter,
  GitCompare,
  Pin,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { ExtractedVarResult, HttpResponseData } from "../../types/api";
import {
  filterLines,
  formatBytes,
  formatMs,
  parseAndFormatJson,
  statusBadgeClass,
} from "../../utils/format";
import { SECRET_MASK } from "../../utils/interpolation";
import { evaluateJsonPath, suggestVarNameFromPath } from "../../utils/jsonPath";
import { ResponseBodyView } from "./ResponseBodyView";
import { ResponseDiffView, type PinnedBaseline } from "./ResponseDiffView";

interface ResponsePanelProps {
  dict: I18nDict;
  locale: Locale;
  response: HttpResponseData | null;
  error: string | null;
  loading: boolean;
  baseline: PinnedBaseline | null;
  currentEnvName: string;
  onPinBaseline: (formattedBody: string) => void;
  onClearBaseline: () => void;
  onAddExtractor: (expression: string, targetVar: string) => void;
  onApplyExtractedVars: (vars: ExtractedVarResult[]) => void;
  autoApplyExtractors: boolean;
  onToggleAutoApply: (next: boolean) => void;
}

export function ResponsePanel({
  dict,
  locale,
  response,
  error,
  loading,
  baseline,
  currentEnvName,
  onPinBaseline,
  onClearBaseline,
  onAddExtractor,
  onApplyExtractedVars,
  autoApplyExtractors,
  onToggleAutoApply,
}: ResponsePanelProps) {
  const [tab, setTab] = useState<"pretty" | "headers" | "assertions" | "diff" | "raw">("pretty");
  const [search, setSearch] = useState("");
  const [jsonPath, setJsonPath] = useState("");
  const [showFullBody, setShowFullBody] = useState(false);

  const deferredSearch = useDeferredValue(search);
  const deferredJsonPath = useDeferredValue(jsonPath);

  useEffect(() => {
    setShowFullBody(false);
  }, [response]);

  const jsonInfo = useMemo(() => {
    if (!response) return { formatted: "", parsed: null, isJson: false };
    return parseAndFormatJson(response.body);
  }, [response]);

  const jpResult = useMemo(() => {
    if (!jsonInfo.isJson || !deferredJsonPath.trim()) return null;
    return evaluateJsonPath(jsonInfo.parsed, deferredJsonPath);
  }, [jsonInfo.isJson, jsonInfo.parsed, deferredJsonPath]);

  const displayedPretty = useMemo(() => {
    const source = jpResult && jpResult.ok ? jpResult.formatted : jsonInfo.formatted;
    return filterLines(source, deferredSearch);
  }, [jpResult, jsonInfo.formatted, deferredSearch]);

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
        {dict.sending}
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4">
        <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 text-xs font-mono">
          {error}
        </div>
      </div>
    );
  }

  if (!response) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-500 px-6 text-center">
        {dict.noResponseYet}
      </div>
    );
  }

  const passedCount = response.assertions.filter((a) => a.passed).length;
  const extractedVars = response.extractedVars ?? [];
  const matchedExtracted = extractedVars.filter((v) => v.matched && v.value !== null);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1 flex-wrap">
          {(["pretty", "headers", "assertions", "diff", "raw"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-2 py-1 rounded-md text-xs font-medium cursor-pointer flex items-center gap-1 ${
                tab === t
                  ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
                  : "text-slate-400 hover:text-slate-100"
              }`}
            >
              {t === "diff" && <GitCompare className="w-3 h-3" />}
              <span>
                {t === "pretty"
                  ? dict.respPretty
                  : t === "headers"
                    ? `${dict.respHeaders} (${response.headers.length})`
                    : t === "assertions"
                      ? `${dict.respAssertions} (${passedCount}/${response.assertions.length})`
                      : t === "diff"
                        ? dict.respDiff
                        : dict.respRaw}
              </span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 text-xs font-mono flex-wrap">
          <button
            type="button"
            onClick={() => onPinBaseline(jsonInfo.formatted)}
            className={`px-2 py-0.5 rounded border text-[11px] font-sans flex items-center gap-1 cursor-pointer ${
              baseline
                ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-400"
                : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60"
            }`}
          >
            <Pin className="w-3 h-3" />
            <span>{baseline ? dict.baselinePinned : dict.pinBaseline}</span>
          </button>
          <span className={`px-2 py-0.5 rounded border font-semibold ${statusBadgeClass(response.status)}`}>
            {response.status} {response.statusText}
          </span>
          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
            {formatMs(response.durationMs, locale)}
          </span>
          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
            {formatBytes(response.sizeBytes, locale)}
          </span>
        </div>
      </div>

      {extractedVars.length > 0 && (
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
      )}

      {tab === "pretty" && (
        <div className="flex-1 flex flex-col min-h-0">
          {jsonInfo.isJson && (
            <div className="px-3 py-1.5 border-b border-slate-800/80 bg-slate-900/50 flex items-center gap-2">
              <Filter className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <input
                value={jsonPath}
                onChange={(e) => setJsonPath(e.target.value)}
                placeholder={dict.jsonPathPlaceholder}
                className="flex-1 bg-transparent text-xs font-mono text-slate-200 outline-none"
              />
              {jpResult && (
                <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0 ${jpResult.ok ? "bg-emerald-950 text-emerald-400" : "bg-rose-950 text-rose-400"}`}>
                  {jpResult.ok ? `${jpResult.matches.length} ${dict.jsonPathMatches}` : dict.jsonPathInvalid}
                </span>
              )}
              {jsonPath.trim().length > 0 && jpResult?.ok && (
                <button
                  type="button"
                  onClick={() => onAddExtractor(jsonPath.trim(), suggestVarNameFromPath(jsonPath.trim()))}
                  className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white text-[11px] flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>{dict.addAsExtractor}</span>
                </button>
              )}
            </div>
          )}

          <div className="px-3 py-1.5 border-b border-slate-800/80 flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={dict.searchBody}
              className="flex-1 bg-transparent text-xs text-slate-200 outline-none"
            />
            {jsonInfo.isJson && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-400">JSON</span>
            )}
          </div>
          <ResponseBodyView
            dict={dict}
            locale={locale}
            text={displayedPretty}
            showFull={showFullBody}
            onShowFull={() => setShowFullBody(true)}
            backendTruncated={Boolean(response.truncated)}
          />
        </div>
      )}

      {tab === "headers" && (
        <div className="flex-1 overflow-auto p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] text-amber-400 bg-amber-950/60 border border-amber-500/30 rounded-md px-2.5 py-1.5">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>{dict.redactedHint}</span>
          </div>
          <table className="w-full text-xs font-mono border-collapse">
            <tbody>
              {response.headers.map((h, idx) => (
                <tr key={idx} className="border-b border-slate-800/70">
                  <td className="py-1.5 pr-3 text-indigo-400 font-medium whitespace-nowrap">
                    {h.key}
                  </td>
                  <td className="py-1.5 text-slate-200 break-all">{h.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "assertions" && (
        <div className="flex-1 overflow-auto p-3 space-y-1.5">
          {response.assertions.length === 0 ? (
            <div className="text-xs text-slate-500 text-center py-6">{dict.noAssertionsConfigured}</div>
          ) : (
            response.assertions.map((a) => (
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
            ))
          )}
        </div>
      )}

      {tab === "diff" && (
        <ResponseDiffView
          dict={dict}
          locale={locale}
          baseline={baseline}
          currentFormatted={jsonInfo.formatted}
          currentStatus={response.status}
          currentEnvName={currentEnvName}
          onPinBaseline={() => onPinBaseline(jsonInfo.formatted)}
          onClearBaseline={onClearBaseline}
        />
      )}

      {tab === "raw" && (
        <ResponseBodyView
          dict={dict}
          locale={locale}
          text={response.body}
          showFull={showFullBody}
          onShowFull={() => setShowFullBody(true)}
          backendTruncated={Boolean(response.truncated)}
          textClassName="text-slate-300"
        />
      )}
    </div>
  );
}
