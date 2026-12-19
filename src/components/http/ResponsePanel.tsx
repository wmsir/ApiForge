import {
  Check,
  Copy,
  Download,
  Filter,
  GitCompare,
  Pin,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { fmt, type I18nDict, type Locale } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import type { ExtractedVarResult, HttpResponseData } from "../../types/api";
import {
  filterLines,
  formatBytes,
  formatMs,
  MAX_AUTO_FORMAT_CHARS,
  parseAndFormatJson,
  statusBadgeClass,
} from "../../utils/format";
import { SECRET_MASK } from "../../utils/interpolation";
import { evaluateJsonPath, suggestVarNameFromPath } from "../../utils/jsonPath";
import { ResponseBodyView } from "./ResponseBodyView";
import { ResponseDiffView, type PinnedBaseline } from "./ResponseDiffView";
import {
  ResponseAssertionsView,
  ResponseCookiesView,
  ResponseHeadersView,
} from "./ResponseMetaTabs";

type RespTab = "pretty" | "headers" | "cookies" | "assertions" | "diff" | "raw";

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
  onNotify: (msg: string) => void;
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
  onNotify,
}: ResponsePanelProps) {
  const [tab, setTab] = useState<RespTab>("pretty");
  const [search, setSearch] = useState("");
  const [jsonPath, setJsonPath] = useState("");
  const [showFullBody, setShowFullBody] = useState(false);
  const [copiedBody, setCopiedBody] = useState(false);

  const deferredSearch = useDeferredValue(search);
  const deferredJsonPath = useDeferredValue(jsonPath);

  useEffect(() => {
    setShowFullBody(false);
  }, [response]);

  const jsonInfo = useMemo(() => {
    if (!response) return { formatted: "", parsed: null, isJson: false };
    return parseAndFormatJson(response.body, showFullBody ? undefined : MAX_AUTO_FORMAT_CHARS);
  }, [response, showFullBody]);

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
  const cookies = response.cookies ?? [];
  const extractedVars = response.extractedVars ?? [];
  const matchedExtracted = extractedVars.filter((v) => v.matched && v.value !== null);

  const handleCopyBody = async () => {
    try {
      const content = tab === "raw" ? response.body : jsonInfo.formatted || response.body;
      await copyTextToClipboard(content);
      setCopiedBody(true);
      setTimeout(() => setCopiedBody(false), 1500);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleSaveBody = async () => {
    try {
      const ext = jsonInfo.isJson ? "json" : "txt";
      const content = jsonInfo.isJson ? jsonInfo.formatted : response.body;
      const saved = await saveTextWithDialog(`response-${Date.now()}.${ext}`, content);
      if (saved) onNotify(fmt(dict.toastSavedFile, { file: saved }));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const respTabs: { id: RespTab; label: string }[] = [
    { id: "pretty", label: dict.respPretty },
    { id: "headers", label: `${dict.respHeaders} (${response.headers.length})` },
    { id: "cookies", label: `${dict.respCookies} (${cookies.length})` },
    { id: "assertions", label: `${dict.respAssertions} (${passedCount}/${response.assertions.length})` },
    { id: "diff", label: dict.respDiff },
    { id: "raw", label: dict.respRaw },
  ];

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1 flex-wrap">
          {respTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-2 py-1 rounded-md text-xs font-medium cursor-pointer flex items-center gap-1 ${
                tab === t.id
                  ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
                  : "text-slate-400 hover:text-slate-100"
              }`}
            >
              {t.id === "diff" && <GitCompare className="w-3 h-3" />}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 text-xs font-mono flex-wrap">
          <button
            type="button"
            onClick={() => void handleCopyBody()}
            title={dict.copyBody}
            className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 text-[11px] font-sans flex items-center gap-1 cursor-pointer"
          >
            {copiedBody ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copiedBody ? dict.copied : dict.copyBody}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSaveBody()}
            title={dict.saveBody}
            className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 text-[11px] font-sans flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>{dict.saveBody}</span>
          </button>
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

      {tab === "headers" && <ResponseHeadersView dict={dict} headers={response.headers} />}
      {tab === "cookies" && <ResponseCookiesView dict={dict} cookies={cookies} />}
      {tab === "assertions" && <ResponseAssertionsView dict={dict} assertions={response.assertions} />}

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
