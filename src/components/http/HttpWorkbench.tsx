import { BookOpen, Check, Code2, Columns2, Copy, Play, Rows2, Save, Send, Server, Square } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useHttpRequestActions } from "../../hooks/useHttpRequestActions";
import { isTabDirty, type RequestTab } from "../../hooks/useRequestTabs";
import { useResizablePane } from "../../hooks/useResizablePane";
import type { I18nDict } from "../../i18n";
import type {
  CollectionFile, EnvVariable, ExtractedVarResult, HttpRequestSpec,
  HttpResponseData, Locale,
} from "../../types/api";
import type { TrashedItem } from "../../types/v080";
import { methodBadgeClass } from "../../utils/format";
import { interpolatePreviewUrl } from "../../utils/interpolation";
import { CodeSnippetModal } from "./CodeSnippetModal";
import { DynamicVarPopover } from "./DynamicVarPopover";
import { EndpointQuickMockView } from "./EndpointQuickMockView";
import { HttpWorkbenchV050Bar } from "./HttpWorkbenchV050Bar";
import { RequestDocView } from "./RequestDocView";
import { RequestTabs } from "./RequestTabs";
import type { PinnedBaseline } from "./ResponseDiffView";
import { ResponsePanel } from "./ResponsePanel";
import { TabStrip } from "./TabStrip";
import { VarChipsBar } from "./VarChipsBar";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

interface HttpWorkbenchProps {
  dict: I18nDict; locale: Locale; tabs: RequestTab[]; activeTabId: string;
  onSelectTab: (tabId: string) => void; onCloseTab: (tabId: string) => void; onNewTab: () => void;
  onReorderTab?: (fromTabId: string, toTabId: string) => void;
  onTogglePinTab?: (tabId: string) => void; onReopenClosedTab?: () => void; canReopenTab?: boolean;
  onDuplicateTab?: (tabId: string) => void; onCloseOtherTabs?: (tabId: string) => void; onCloseSavedTabs?: () => void;
  onRestoreTrashItem?: (item: TrashedItem) => void;
  onApplyBatchRequests?: (updatedRequests: HttpRequestSpec[], changedCount: number) => void;
  onInspectTls?: (url: string) => void;
  cookieCount: number; onOpenCookieJar: () => void; onOpenEnvModal?: () => void;
  onInspectJwt?: (token: string) => void; onOpenTypeGen?: (jsonBody: string) => void;
  onSaveAsMock?: (req: HttpRequestSpec, resp: HttpResponseData) => void;
  activeCollection?: CollectionFile | null; request: HttpRequestSpec; envVariables: EnvVariable[];
  currentEnvName: string; response: HttpResponseData | null; error: string | null;
  loading: boolean; loadingStartedAt: number | null; baseline: PinnedBaseline | null;
  autoApplyExtractors: boolean; onChange: (next: HttpRequestSpec) => void; onSend: () => void;
  onCancel: () => void; onSave: () => void; onCopyCurl: () => Promise<boolean | void>;
  onPinBaseline: (formattedBody: string) => void; onClearBaseline: () => void;
  onApplyExtractedVars: (vars: ExtractedVarResult[]) => void;
  onSaveEnvVar?: (key: string, value: string, secret: boolean) => Promise<void>;
  onToggleAutoApply: (next: boolean) => void; onNotify: (msg: string) => void;
}

export function HttpWorkbench(p: HttpWorkbenchProps) {
  const { dict, locale, request, envVariables, onChange, onNotify } = p;
  const [copied, setCopied] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [viewMode, setViewMode] = useState<"debug" | "doc" | "mock">("debug");
  const [splitLayout, setSplitLayout] = useState<"horizontal" | "vertical">(() =>
    typeof localStorage !== "undefined" && localStorage.getItem("apiforge.splitLayout") === "vertical"
      ? "vertical"
      : "horizontal"
  );
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const splitPane = useResizablePane({ storageKey: "apiforge.splitRatio", defaultValue: 50, min: 25, max: 75 });
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);

  const toggleSplitLayout = () => {
    setSplitLayout((prev) => {
      const next = prev === "horizontal" ? "vertical" : "horizontal";
      if (typeof localStorage !== "undefined") localStorage.setItem("apiforge.splitLayout", next);
      return next;
    });
  };

  const previewUrl = useMemo(
    () => interpolatePreviewUrl(request.url, request.params, envVariables, request.pathParams ?? []),
    [request.url, request.params, request.pathParams, envVariables]
  );

  const actions = useHttpRequestActions({ dict, request, onChange, onSaveAsMock: p.onSaveAsMock, onNotify });
  const activeTab = p.tabs.find((t) => t.tabId === p.activeTabId);
  const dirty = activeTab ? isTabDirty(activeTab) : false;

  const handleCopy = async () => {
    const ok = await p.onCopyCurl();
    if (ok === false) return;
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => { copyTimerRef.current = null; setCopied(false); }, 1600);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <TabStrip
        dict={dict} tabs={p.tabs} activeTabId={p.activeTabId}
        onSelectTab={p.onSelectTab} onCloseTab={p.onCloseTab} onNewTab={p.onNewTab}
        onReorderTab={p.onReorderTab} onTogglePinTab={p.onTogglePinTab}
        onReopenClosedTab={p.onReopenClosedTab} canReopenTab={p.canReopenTab}
        onDuplicateTab={p.onDuplicateTab} onCloseOtherTabs={p.onCloseOtherTabs} onCloseSavedTabs={p.onCloseSavedTabs}
      />

      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            {p.activeCollection?.name && (
              <span className="text-[11px] text-slate-500 hidden sm:inline truncate max-w-36">
                {p.activeCollection.name} /
              </span>
            )}
            <input
              aria-label={dict.requestNameLabel}
              value={request.name}
              onChange={(e) => onChange({ ...request, name: e.target.value })}
              className="px-2 py-0.5 text-xs font-semibold rounded border border-transparent hover:border-slate-700 focus:border-indigo-500 bg-transparent text-slate-100 outline-none min-w-32 max-w-64 flex-1"
            />
            <HttpWorkbenchV050Bar
              dict={dict}
              request={request}
              response={p.response}
              activeCollection={p.activeCollection}
              envVariables={envVariables}
              onChange={onChange}
              onRestoreTrashItem={p.onRestoreTrashItem}
              onApplyBatchRequests={p.onApplyBatchRequests}
              onNotify={onNotify}
            />
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="flex items-center bg-slate-950 p-0.5 rounded-md border border-slate-800 text-[11px]">
              <button
                type="button"
                onClick={() => setViewMode("debug")}
                className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === "debug" ? "bg-indigo-500 text-white font-medium" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <Play className="w-3 h-3" /><span>{dict.modeDebug}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("doc")}
                className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === "doc" ? "bg-indigo-500 text-white font-medium" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <BookOpen className="w-3 h-3" /><span>{dict.modeDoc}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("mock")}
                className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${
                  viewMode === "mock" ? "bg-indigo-500 text-white font-medium" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                <Server className="w-3 h-3" /><span>{(dict as Record<string, string>).modeMock || "Mock"}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowCode(true)}
              className="px-2 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 flex items-center gap-1 cursor-pointer"
            >
              <Code2 className="w-3.5 h-3.5 text-indigo-400" />
              <span className="hidden xl:inline">{dict.generateCode}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="px-2 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 flex items-center gap-1 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span className="hidden xl:inline">{copied ? dict.copied : dict.copyCurl}</span>
            </button>
            <button
              type="button"
              onClick={toggleSplitLayout}
              title={dict.toggleSplitLayout}
              aria-label={dict.toggleSplitLayout}
              className="px-2 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 flex items-center cursor-pointer"
            >
              {splitLayout === "horizontal" ? <Rows2 className="w-3.5 h-3.5" /> : <Columns2 className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={p.onSave}
              className={`px-2.5 py-1 text-xs rounded-md border flex items-center gap-1 cursor-pointer ${
                dirty
                  ? "border-indigo-500 bg-indigo-950/80 text-indigo-200 font-medium"
                  : "border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60"
              }`}
            >
              <Save className="w-3.5 h-3.5 text-indigo-400" />
              <span>{dict.save}</span>
              {dirty && <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex-1 flex items-center rounded-lg border border-slate-700 bg-slate-950 focus-within:border-indigo-500 overflow-hidden">
            <select
              aria-label={dict.httpMethodLabel}
              value={request.method}
              onChange={(e) => onChange({ ...request, method: e.target.value })}
              className={`h-9 px-2.5 bg-transparent text-xs font-mono font-bold outline-none cursor-pointer border-e border-slate-800 ${methodBadgeClass(request.method).split(" ")[0] ?? "text-indigo-400"}`}
            >
              {METHODS.map((m) => <option key={m} value={m} className="bg-slate-900 text-slate-100">{m}</option>)}
            </select>
            <input
              aria-label={dict.requestUrlLabel}
              value={request.url}
              onChange={(e) => actions.handleUrlChange(e.target.value)}
              onPaste={actions.handleUrlPaste}
              onKeyDown={(e) => { if (e.key === "Enter" && !p.loading) p.onSend(); }}
              placeholder="https://api.example.com/v1/resource (or paste cURL)"
              className="h-9 flex-1 min-w-0 px-3 bg-transparent text-xs font-mono text-slate-100 outline-none"
            />
            <div className="pe-1.5 shrink-0">
              <DynamicVarPopover dict={dict} locale={locale} onSelect={(token) => actions.handleUrlChange(`${request.url}${token}`)} />
            </div>
          </div>

          {p.loading ? (
            <button type="button" onClick={p.onCancel} className="h-9 px-4 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer shrink-0">
              <Square className="w-3.5 h-3.5" /><span>{dict.cancel}</span>
            </button>
          ) : (
            <button type="button" onClick={p.onSend} className="h-9 px-4 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer shrink-0">
              <Send className="w-3.5 h-3.5" /><span>{dict.send}</span>
            </button>
          )}
        </div>

        {(previewUrl !== request.url || request.url.includes("{{")) && (
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="text-[11px] font-mono text-slate-500 truncate min-w-0 flex-1">
              {dict.resolvedPreview}: <span className="text-slate-300">{previewUrl}</span>
            </div>
            <VarChipsBar dict={dict} request={request} envVariables={envVariables} onOpenEnvModal={p.onOpenEnvModal} />
          </div>
        )}
      </div>

      {viewMode === "doc" ? (
        <RequestDocView
          dict={dict}
          collectionName={p.activeCollection?.name ?? ""}
          request={request}
          onSwitchToDebug={() => setViewMode("debug")}
          onNotify={onNotify}
        />
      ) : viewMode === "mock" ? (
        <div className="flex-1 overflow-y-auto p-3 min-h-0">
          <EndpointQuickMockView
            dict={dict}
            request={request}
            response={p.response}
            onSaveMockRule={(rule) => {
              p.onSaveAsMock?.(request, {
                status: rule.status, statusText: "OK", durationMs: rule.delayMs,
                sizeBytes: rule.body.length, contentType: "application/json",
                finalUrl: request.url, headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
                body: rule.body, assertions: [], extractedVars: [],
              });
            }}
            onNotify={onNotify}
          />
        </div>
      ) : (
        <div
          ref={splitContainerRef}
          className={`flex-1 flex min-h-0 ${splitLayout === "vertical" ? "flex-col" : "flex-col lg:flex-row"}`}
        >
          <div
            style={splitLayout === "vertical" ? { height: `${splitPane.value}%` } : { flexBasis: `${splitPane.value}%` }}
            className="flex flex-col min-h-0 min-w-0 bg-slate-900/40 shrink-0 lg:shrink"
          >
            <RequestTabs
              dict={dict}
              locale={locale}
              collectionId={p.activeCollection?.id ?? ""}
              request={request}
              envVariables={envVariables}
              collectionAuth={p.activeCollection?.auth ?? null}
              collectionHeaders={p.activeCollection?.headers ?? null}
              onSaveEnvVar={p.onSaveEnvVar}
              onInspectJwt={p.onInspectJwt}
              onNotify={onNotify}
              onChange={onChange}
            />
          </div>

          <div
            role="separator"
            aria-orientation={splitLayout === "vertical" ? "horizontal" : "vertical"}
            title={dict.dragToResize}
            onPointerDown={(e) => splitPane.startRatioDrag(e, splitContainerRef.current, splitLayout)}
            onDoubleClick={splitPane.reset}
            className={`shrink-0 transition-colors ${
              splitLayout === "vertical"
                ? "h-1.5 w-full cursor-row-resize border-y border-slate-800"
                : "h-1.5 w-full lg:h-full lg:w-1.5 cursor-row-resize lg:cursor-col-resize border-y lg:border-y-0 lg:border-x border-slate-800"
            } ${splitPane.dragging ? "bg-indigo-500" : "bg-slate-900 hover:bg-indigo-500/60"}`}
          />

          <div className="flex-1 flex flex-col min-h-0 min-w-0 bg-slate-950/40">
            <ResponsePanel
              dict={dict} locale={locale}
              response={p.response} examples={request.examples ?? []} error={p.error}
              loading={p.loading} loadingStartedAt={p.loadingStartedAt} onCancel={p.onCancel}
              baseline={p.baseline} currentEnvName={p.currentEnvName}
              onPinBaseline={p.onPinBaseline} onClearBaseline={p.onClearBaseline}
              onAddExtractor={actions.handleAddExtractor} onAddAssertion={actions.handleAddAssertion}
              onAutoGenerateAssertions={actions.handleAutoGenerateAssertions}
              onSaveExample={actions.handleSaveExample} onDeleteExample={actions.handleDeleteExample}
              onCreateMockFromExample={p.onSaveAsMock ? actions.handleCreateMockFromExample : undefined}
              onSaveEnvVar={p.onSaveEnvVar} onOpenTypeGen={p.onOpenTypeGen}
              onSaveAsMock={p.onSaveAsMock ? (resp) => p.onSaveAsMock?.(request, resp) : undefined}
              onInspectTls={p.onInspectTls}
              onApplyExtractedVars={p.onApplyExtractedVars}
              autoApplyExtractors={p.autoApplyExtractors} onToggleAutoApply={p.onToggleAutoApply}
              onNotify={onNotify}
            />
          </div>
        </div>
      )}

      {showCode && (
        <CodeSnippetModal
          dict={dict}
          request={request}
          envVariables={envVariables}
          collectionAuth={p.activeCollection?.auth ?? null}
          collectionHeaders={p.activeCollection?.headers ?? null}
          onClose={() => setShowCode(false)}
        />
      )}
    </div>
  );
}
