import { Check, Code2, Cookie, Copy, Save, Send, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import type { RequestTab } from "../../hooks/useRequestTabs";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, parseCurlCommand } from "../../services/tauriBridge";
import type {
  CollectionFile,
  EnvVariable,
  ExtractedVarResult,
  HttpRequestSpec,
  HttpResponseData,
  Locale,
} from "../../types/api";
import { interpolatePreviewUrl } from "../../utils/interpolation";
import { syncPathParams } from "../../utils/pathParams";
import { CodeSnippetModal } from "./CodeSnippetModal";
import { DynamicVarPopover } from "./DynamicVarPopover";
import { RequestTabs } from "./RequestTabs";
import type { PinnedBaseline } from "./ResponseDiffView";
import { ResponsePanel } from "./ResponsePanel";
import { TabStrip } from "./TabStrip";
import { VarChipsBar } from "./VarChipsBar";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

interface HttpWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  tabs: RequestTab[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onDuplicateTab?: (tabId: string) => void;
  onCloseOtherTabs?: (tabId: string) => void;
  cookieCount: number;
  onOpenCookieJar: () => void;
  onOpenEnvModal?: () => void;
  onInspectJwt?: (token: string) => void;
  onOpenTypeGen?: (jsonBody: string) => void;
  onSaveAsMock?: (req: HttpRequestSpec, resp: HttpResponseData) => void;
  activeCollection?: CollectionFile | null;
  request: HttpRequestSpec;
  envVariables: EnvVariable[];
  currentEnvName: string;
  response: HttpResponseData | null;
  error: string | null;
  loading: boolean;
  loadingStartedAt: number | null;
  baseline: PinnedBaseline | null;
  autoApplyExtractors: boolean;
  onChange: (next: HttpRequestSpec) => void;
  onSend: () => void;
  onCancel: () => void;
  onSave: () => void;
  onCopyCurl: () => Promise<boolean | void>;
  onPinBaseline: (formattedBody: string) => void;
  onClearBaseline: () => void;
  onApplyExtractedVars: (vars: ExtractedVarResult[]) => void;
  onSaveEnvVar?: (key: string, value: string, secret: boolean) => Promise<void>;
  onToggleAutoApply: (next: boolean) => void;
  onNotify: (msg: string) => void;
}

export function HttpWorkbench({
  dict, locale, tabs, activeTabId, onSelectTab, onCloseTab, onNewTab,
  onDuplicateTab, onCloseOtherTabs, cookieCount, onOpenCookieJar, onOpenEnvModal,
  onInspectJwt, onOpenTypeGen, onSaveAsMock, activeCollection,
  request, envVariables, currentEnvName, response, error, loading, loadingStartedAt,
  baseline, autoApplyExtractors, onChange, onSend, onCancel, onSave, onCopyCurl,
  onPinBaseline, onClearBaseline, onApplyExtractedVars, onSaveEnvVar,
  onToggleAutoApply, onNotify,
}: HttpWorkbenchProps) {
  const [copied, setCopied] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const previewUrl = useMemo(
    () => interpolatePreviewUrl(request.url, request.params, envVariables, request.pathParams ?? []),
    [request.url, request.params, request.pathParams, envVariables]
  );

  const handleUrlChange = (nextUrl: string) => {
    const synced = syncPathParams(nextUrl, request.pathParams ?? []);
    onChange({ ...request, url: nextUrl, pathParams: synced });
  };

  const handleUrlPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text").trim();
    if (!/^curl\s+/i.test(pasted)) return;
    e.preventDefault();
    void parseCurlCommand(pasted)
      .then((parsed) => {
        onChange({
          ...parsed,
          id: request.id,
          name: request.name.trim() && request.name !== dict.newRequest ? request.name : parsed.name,
          pathParams: syncPathParams(parsed.url, parsed.pathParams ?? []),
        });
        onNotify(dict.toastPastedCurl);
      })
      .catch((err) => onNotify(extractErrorMessage(err)));
  };

  const handleCopy = async () => {
    const ok = await onCopyCurl();
    if (ok === false) return;
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, 1600);
  };

  const handleAddExtractor = (expression: string, targetVar: string) => {
    onChange({
      ...request,
      extractors: [
        ...(request.extractors ?? []),
        {
          id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          enabled: true,
          name: targetVar,
          source: "json_path",
          expression,
          targetVar,
          secret: false,
        },
      ],
    });
    onNotify(`${dict.extractorAdded}: ${targetVar}`);
  };

  const handleAddAssertion = (path: string, expected: string) => {
    onChange({
      ...request,
      assertions: [
        ...request.assertions,
        {
          id: `asrt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          kind: "json_field_equals",
          target: path,
          expected,
          enabled: true,
        },
      ],
    });
    onNotify(`${dict.assertionAdded}: ${path}`);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <TabStrip
        dict={dict}
        tabs={tabs}
        activeTabId={activeTabId}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onNewTab={onNewTab}
        onDuplicateTab={onDuplicateTab}
        onCloseOtherTabs={onCloseOtherTabs}
      />

      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <input
            aria-label={dict.requestNameLabel}
            value={request.name}
            onChange={(e) => onChange({ ...request, name: e.target.value })}
            className="px-2 py-1 text-xs font-medium rounded border border-transparent hover:border-slate-700 focus:border-indigo-500 bg-transparent text-slate-200 outline-none w-48"
          />
          <div className="flex-1 text-[11px] font-mono text-slate-500 truncate min-w-24">
            {dict.resolvedPreview}: <span className="text-slate-300">{previewUrl}</span>
          </div>
          <DynamicVarPopover
            dict={dict}
            locale={locale}
            onSelect={(token) => handleUrlChange(`${request.url}${token}`)}
          />
          <button
            type="button"
            onClick={onOpenCookieJar}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 flex items-center gap-1 cursor-pointer"
          >
            <Cookie className="w-3.5 h-3.5 text-amber-400" />
            <span>{dict.cookieJarButton}</span>
            {cookieCount > 0 && (
              <span className="text-[10px] px-1 rounded-full bg-indigo-950 text-indigo-300 font-mono">
                {cookieCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setShowCode(true)}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 flex items-center gap-1 cursor-pointer"
          >
            <Code2 className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.generateCode}</span>
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 flex items-center gap-1 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? dict.copied : dict.copyCurl}</span>
          </button>
          <button
            type="button"
            onClick={onSave}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.save}</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label={dict.httpMethodLabel}
            value={request.method}
            onChange={(e) => onChange({ ...request, method: e.target.value })}
            className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono font-bold text-indigo-400 outline-none focus:border-indigo-500 cursor-pointer"
          >
            {METHODS.map((m) => (
              <option key={m} value={m} className="bg-slate-900">
                {m}
              </option>
            ))}
          </select>
          <input
            aria-label={dict.requestUrlLabel}
            value={request.url}
            onChange={(e) => handleUrlChange(e.target.value)}
            onPaste={handleUrlPaste}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !loading) onSend();
            }}
            placeholder="https://api.example.com/v1/resource (or paste cURL)"
            className="h-9 flex-1 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500"
          />
          {loading ? (
            <button
              type="button"
              onClick={onCancel}
              className="h-9 px-4 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              <span>{dict.cancel}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSend}
              className="h-9 px-4 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{dict.send}</span>
            </button>
          )}
        </div>

        <VarChipsBar
          dict={dict}
          request={request}
          envVariables={envVariables}
          onOpenEnvModal={onOpenEnvModal}
        />
      </div>

      <div className="flex-1 grid grid-rows-2 lg:grid-rows-1 lg:grid-cols-2 min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="flex flex-col min-h-0 bg-slate-900/40">
          <RequestTabs
            dict={dict}
            request={request}
            envVariables={envVariables}
            collectionAuth={activeCollection?.auth ?? null}
            collectionHeaders={activeCollection?.headers ?? null}
            onSaveEnvVar={onSaveEnvVar}
            onInspectJwt={onInspectJwt}
            onNotify={onNotify}
            onChange={onChange}
          />
        </div>
        <div className="flex flex-col min-h-0 bg-slate-950/40">
          <ResponsePanel
            dict={dict}
            locale={locale}
            response={response}
            error={error}
            loading={loading}
            loadingStartedAt={loadingStartedAt}
            onCancel={onCancel}
            baseline={baseline}
            currentEnvName={currentEnvName}
            onPinBaseline={onPinBaseline}
            onClearBaseline={onClearBaseline}
            onAddExtractor={handleAddExtractor}
            onAddAssertion={handleAddAssertion}
            onOpenTypeGen={onOpenTypeGen}
            onSaveAsMock={onSaveAsMock ? (resp) => onSaveAsMock(request, resp) : undefined}
            onApplyExtractedVars={onApplyExtractedVars}
            autoApplyExtractors={autoApplyExtractors}
            onToggleAutoApply={onToggleAutoApply}
            onNotify={onNotify}
          />
        </div>
      </div>

      {showCode && (
        <CodeSnippetModal
          dict={dict}
          request={request}
          envVariables={envVariables}
          collectionAuth={activeCollection?.auth ?? null}
          collectionHeaders={activeCollection?.headers ?? null}
          onClose={() => setShowCode(false)}
        />
      )}
    </div>
  );
}
