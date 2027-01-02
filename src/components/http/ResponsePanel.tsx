import { Filter, Plus, Search, Square } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { fmt, type I18nDict, type Locale } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import type { ExtractedVarResult, HttpResponseData, SavedResponseExample } from "../../types/api";
import {
  filterLines, formatMs, MAX_AUTO_FORMAT_CHARS, parseAndFormatJson,
} from "../../utils/format";
import { evaluateJsonPath, suggestVarNameFromPath } from "../../utils/jsonPath";
import { SchemaLibraryModal, loadSavedSchemas } from "../modals/SchemaLibraryModal";
import { JsonTreeView } from "./JsonTreeView";
import { PluginInsightsTab } from "./PluginInsightsTab";
import { ResponseBodyView } from "./ResponseBodyView";
import { ResponseConsoleView } from "./ResponseConsoleView";
import { ResponseDiffView, type PinnedBaseline } from "./ResponseDiffView";
import { ResponseExamplesView } from "./ResponseExamplesView";
import {
  ResponseAssertionsView, ResponseCookiesView, ResponseExtractedBar, ResponseHeadersView,
} from "./ResponseMetaTabs";
import { ResponsePreviewView } from "./ResponsePreviewView";
import { ResponseToolbar, type RespTab } from "./ResponseToolbar";
import { ResponseVisualizerView } from "./ResponseVisualizerView";
import { SchemaValidateTab } from "./SchemaValidateTab";

interface ResponsePanelProps {
  dict: I18nDict;
  locale: Locale;
  response: HttpResponseData | null;
  examples?: SavedResponseExample[];
  error: string | null;
  loading: boolean;
  loadingStartedAt?: number | null;
  onCancel?: () => void;
  baseline: PinnedBaseline | null;
  currentEnvName: string;
  onPinBaseline: (formattedBody: string) => void;
  onClearBaseline: () => void;
  onAddExtractor: (expression: string, targetVar: string) => void;
  onAddAssertion?: (path: string, expected: string) => void;
  onAutoGenerateAssertions?: (response: HttpResponseData) => void;
  onSaveExample?: (response: HttpResponseData) => void;
  onDeleteExample?: (exampleId: string) => void;
  onCreateMockFromExample?: (example: SavedResponseExample) => void;
  onSaveEnvVar?: (key: string, value: string, secret: boolean) => Promise<void>;
  onOpenTypeGen?: (jsonBody: string) => void;
  onSaveAsMock?: (response: HttpResponseData) => void;
  onInspectTls?: (url: string) => void;
  onApplyExtractedVars: (vars: ExtractedVarResult[]) => void;
  autoApplyExtractors: boolean;
  onToggleAutoApply: (next: boolean) => void;
  onNotify: (msg: string) => void;
}

export function ResponsePanel({
  dict, locale, response, examples = [], error, loading, loadingStartedAt = null, onCancel,
  baseline, currentEnvName, onPinBaseline, onClearBaseline,
  onAddExtractor, onAddAssertion, onAutoGenerateAssertions, onSaveExample, onDeleteExample,
  onCreateMockFromExample, onSaveEnvVar, onOpenTypeGen, onSaveAsMock, onInspectTls,
  onApplyExtractedVars, autoApplyExtractors, onToggleAutoApply, onNotify,
}: ResponsePanelProps) {
  const [tab, setTab] = useState<RespTab>("pretty");
  const [search, setSearch] = useState("");
  const [jsonPath, setJsonPath] = useState("");
  const [showFullBody, setShowFullBody] = useState(false);
  const [copiedBody, setCopiedBody] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [showSchemaLib, setShowSchemaLib] = useState(false);
  const [schemaId, setSchemaId] = useState("");
  const [schemasVer, setSchemasVer] = useState(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedSchemas = useMemo(() => loadSavedSchemas(), [schemasVer]);

  const deferredSearch = useDeferredValue(search);
  const deferredJsonPath = useDeferredValue(jsonPath);

  useEffect(() => {
    setShowFullBody(false);
  }, [response]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!loading) {
      setElapsedMs(0);
      return;
    }
    const base = loadingStartedAt ?? Date.now();
    setElapsedMs(Math.max(0, Date.now() - base));
    const id = setInterval(() => setElapsedMs(Math.max(0, Date.now() - base)), 100);
    return () => clearInterval(id);
  }, [loading, loadingStartedAt]);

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
      <div className="flex-1 flex flex-col items-center justify-center gap-3 text-xs text-slate-400 p-6">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-indigo-400 animate-pulse" />
          <span className="font-medium text-slate-200">{dict.sending}</span>
          <span className="font-mono text-slate-400">{formatMs(elapsedMs, locale)}</span>
        </div>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-md bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Square className="w-3 h-3" />
            <span>{dict.cancel}</span>
          </button>
        )}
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
    if (examples.length > 0) {
      return (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span>{dict.respExamples} ({examples.length})</span>
            <span>{dict.noResponseYet}</span>
          </div>
          <ResponseExamplesView
            dict={dict}
            examples={examples}
            onPinBaseline={onPinBaseline}
            onCreateMockFromExample={onCreateMockFromExample}
            onDeleteExample={onDeleteExample}
            onNotify={onNotify}
          />
        </div>
      );
    }
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-500 px-6 text-center">
        {dict.noResponseYet}
      </div>
    );
  }

  const activeTab: RespTab = tab === "tree" && !jsonInfo.isJson ? "pretty" : tab;
  const cookies = response.cookies ?? [];
  const extractedVars = response.extractedVars ?? [];

  const handleCopyBody = async () => {
    try {
      const content = activeTab === "raw" ? response.body : jsonInfo.formatted || response.body;
      await copyTextToClipboard(content);
      setCopiedBody(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedBody(false);
      }, 1500);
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

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <ResponseToolbar
        dict={dict}
        locale={locale}
        tab={activeTab}
        onSelectTab={setTab}
        response={response}
        isJson={jsonInfo.isJson}
        examplesCount={examples.length}
        baseline={baseline}
        copiedBody={copiedBody}
        onCopyBody={() => void handleCopyBody()}
        onSaveBody={() => void handleSaveBody()}
        onPinBaseline={() => onPinBaseline(jsonInfo.formatted)}
        onSaveExample={onSaveExample ? () => onSaveExample(response) : undefined}
        onAutoGenerateAssertions={onAutoGenerateAssertions ? () => onAutoGenerateAssertions(response) : undefined}
        onOpenTypeGen={onOpenTypeGen ? () => onOpenTypeGen(jsonInfo.formatted) : undefined}
        onSaveAsMock={onSaveAsMock ? () => onSaveAsMock(response) : undefined}
        onInspectTls={onInspectTls}
      />

      <ResponseExtractedBar
        dict={dict}
        extractedVars={extractedVars}
        autoApplyExtractors={autoApplyExtractors}
        onToggleAutoApply={onToggleAutoApply}
        onApplyExtractedVars={onApplyExtractedVars}
      />

      {activeTab === "pretty" && (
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

      {activeTab === "tree" && jsonInfo.isJson && (
        <JsonTreeView
          dict={dict}
          data={jsonInfo.parsed}
          onAddExtractor={onAddExtractor}
          onAddAssertion={onAddAssertion}
          onSaveEnvVar={onSaveEnvVar}
          onNotify={onNotify}
        />
      )}

      {activeTab === "preview" && (
        <ResponsePreviewView
          dict={dict}
          locale={locale}
          body={response.body}
          contentType={response.contentType}
          formattedJson={jsonInfo.formatted}
          isJson={jsonInfo.isJson}
          onNotify={onNotify}
        />
      )}
      {activeTab === "visualizer" && (
        <ResponseVisualizerView dict={dict} response={response} visualizerSpec={response.visualizer} />
      )}

      {activeTab === "headers" && <ResponseHeadersView dict={dict} headers={response.headers} />}
      {activeTab === "cookies" && <ResponseCookiesView dict={dict} cookies={cookies} />}
      {activeTab === "assertions" && (
        <ResponseAssertionsView dict={dict} assertions={response.assertions} scriptTests={response.scriptTests} scriptLogs={response.scriptLogs} />
      )}
      {activeTab === "schema" && (
        <SchemaValidateTab
          dict={dict} responseBody={response.body} schemas={savedSchemas}
          selectedSchemaId={schemaId} onSelectSchemaId={setSchemaId}
          onOpenSchemaLibrary={() => setShowSchemaLib(true)} onNotify={onNotify}
        />
      )}
      {activeTab === "plugins" && <PluginInsightsTab dict={dict} widgets={response.pluginWidgets ?? []} />}
      {activeTab === "console" && <ResponseConsoleView dict={dict} locale={locale} response={response} />}
      {activeTab === "examples" && (
        <ResponseExamplesView dict={dict} examples={examples} onPinBaseline={onPinBaseline} onCreateMockFromExample={onCreateMockFromExample} onDeleteExample={onDeleteExample} onNotify={onNotify} />
      )}
      {activeTab === "diff" && (
        <ResponseDiffView dict={dict} locale={locale} baseline={baseline} currentFormatted={jsonInfo.formatted} currentStatus={response.status} currentEnvName={currentEnvName} onPinBaseline={() => onPinBaseline(jsonInfo.formatted)} onClearBaseline={onClearBaseline} />
      )}
      {activeTab === "raw" && (
        <ResponseBodyView dict={dict} locale={locale} text={response.body} showFull={showFullBody} onShowFull={() => setShowFullBody(true)} backendTruncated={Boolean(response.truncated)} textClassName="text-slate-300" />
      )}
      {showSchemaLib && (
        <SchemaLibraryModal
          dict={dict}
          activeSchemaId={schemaId}
          onBindToRequest={(s) => { setSchemaId(s.id); setSchemasVer((v) => v + 1); setShowSchemaLib(false); }}
          onClose={() => { setSchemasVer((v) => v + 1); setShowSchemaLib(false); }}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
