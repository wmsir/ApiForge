import { useMemo, useRef, useState } from "react";
import { BenchmarkWorkbench } from "./components/benchmark/BenchmarkWorkbench";
import { HttpWorkbench } from "./components/http/HttpWorkbench";
import { McpWorkbench } from "./components/mcp/McpWorkbench";
import { MockWorkbench } from "./components/mock/MockWorkbench";
import { AppModals } from "./components/modals/AppModals";
import { ProxyWorkbench } from "./components/proxy/ProxyWorkbench";
import { RunnerWorkbench } from "./components/runner/RunnerWorkbench";
import { Sidebar } from "./components/Sidebar";
import { StreamWorkbench } from "./components/stream/StreamWorkbench";
import { TopBar } from "./components/TopBar";
import { useAppBindings } from "./hooks/useAppBindings";
import { useAutoUpdater } from "./hooks/useAutoUpdater";
import { useTelemetry } from "./hooks/useTelemetry";
import { useThemeLocale } from "./hooks/useThemeLocale";
import { useWorkbenchState } from "./hooks/useWorkbenchState";
import { upsertEnvVarInEnvironments } from "./hooks/workbenchHelpers";
import { getDict } from "./i18n";
import * as api from "./services/tauriBridge";
import type { CollectionFile } from "./types/api";

export function App() {
  const { theme, setTheme, locale, setLocale } = useThemeLocale();
  const dict = useMemo(() => getDict(locale), [locale]);
  const isPreview = !api.isNativeRuntime();
  const wb = useWorkbenchState(dict, locale);

  useTelemetry(wb.settingsLoaded, wb.settings.telemetryEnabled ?? true, locale);
  useAutoUpdater(wb.settingsLoaded, wb.settings.autoCheckUpdates ?? true, dict, wb.notify);

  const sidebarSearchRef = useRef<HTMLInputElement | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [showEnv, setShowEnv] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [initialImportContent, setInitialImportContent] = useState("");
  const [settingsCol, setSettingsCol] = useState<CollectionFile | null>(null);
  const [exportColId, setExportColId] = useState<string | null>(null);
  const [showLicense, setShowLicense] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showCookieJar, setShowCookieJar] = useState(false);
  const [pendingTrashCol, setPendingTrashCol] = useState<CollectionFile | null>(null);

  const hasModalOpen = Boolean(
    pendingTrashCol || settingsCol || showCookieJar || showSettings || showLicense || exportColId || showImport || showEnv
  );

  const closeImport = () => {
    setShowImport(false);
    setInitialImportContent("");
  };
  const closeTopModal = () => {
    if (pendingTrashCol) setPendingTrashCol(null);
    else if (settingsCol) setSettingsCol(null);
    else if (showCookieJar) setShowCookieJar(false);
    else if (showSettings) setShowSettings(false);
    else if (showLicense) setShowLicense(false);
    else if (exportColId) setExportColId(null);
    else if (showImport) closeImport();
    else if (showEnv) setShowEnv(false);
  };
  const closeMobileSidebar = () => setMobileSidebarOpen(false);
  const focusSearch = () => {
    const focusInput = () => {
      sidebarSearchRef.current?.focus();
      sidebarSearchRef.current?.select();
    };
    if (window.innerWidth < 768 && !mobileSidebarOpen) {
      setMobileSidebarOpen(true);
      requestAnimationFrame(focusInput);
    } else focusInput();
  };

  useAppBindings({
    hasModalOpen, mobileSidebarOpen, mode: wb.mode, activeCollectionId: wb.activeCollectionId,
    httpLoading: wb.httpLoading, openTabsCount: wb.openTabs.length,
    sendHttp: wb.sendHttp, saveActiveRequest: wb.saveActiveRequest, createRequest: wb.createRequest,
    newTab: wb.newTab, closeActiveTab: () => wb.closeTab(wb.activeTabId),
    focusSidebarSearch: focusSearch, closeTopModal, closeMobileSidebar,
    onLaunchImport: (item) => {
      closeMobileSidebar();
      setInitialImportContent(item.content);
      setShowImport(true);
    },
  });

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      <TopBar
        dict={dict}
        mode={wb.mode}
        onModeChange={wb.setMode}
        environments={wb.environments}
        onActiveEnvChange={async (activeId) => {
          const next = { ...wb.environments, activeId };
          wb.setEnvironments(next);
          await api.saveEnvironments(next);
        }}
        onOpenEnvModal={() => setShowEnv(true)}
        theme={theme}
        onThemeChange={setTheme}
        locale={locale}
        onLocaleChange={setLocale}
        license={wb.license}
        onOpenLicense={() => setShowLicense(true)}
        onOpenSettings={() => setShowSettings(true)}
        isPreview={isPreview}
        mobileSidebarOpen={mobileSidebarOpen}
        onToggleMobileSidebar={() => setMobileSidebarOpen((v) => !v)}
      />

      <div className="flex-1 flex min-h-0">
        <Sidebar
          dict={dict}
          locale={locale}
          mobileOpen={mobileSidebarOpen}
          onCloseMobile={closeMobileSidebar}
          searchInputRef={sidebarSearchRef}
          workspacePath={wb.workspacePath}
          collections={wb.collections}
          history={wb.history}
          activeRequestId={wb.activeRequest.id}
          onSelectRequest={(colId, req) => {
            wb.openRequestTab(colId, req, true);
            wb.setMode("http");
            closeMobileSidebar();
          }}
          onCreateCollection={(n) => void wb.createCollection(n)}
          onCreateRequest={(cid) => {
            void wb.createRequest(cid);
            closeMobileSidebar();
          }}
          onDuplicateRequest={(cid, req) => void wb.duplicateRequest(cid, req)}
          onDeleteRequest={(cid, reqId) => void wb.deleteRequest(cid, reqId)}
          onRenameCollection={(cid, name) => void wb.renameCollection(cid, name)}
          onOpenCollectionSettings={(col) => {
            closeMobileSidebar();
            setSettingsCol(col);
          }}
          onExportCollection={(cid) => {
            closeMobileSidebar();
            setExportColId(cid);
          }}
          onRequestTrashCollection={(col) => {
            closeMobileSidebar();
            setPendingTrashCol(col);
          }}
          onChooseWorkspace={() => void wb.chooseWorkspace()}
          onOpenImport={() => {
            closeMobileSidebar();
            setInitialImportContent("");
            setShowImport(true);
          }}
          onSelectHistory={(h) => {
            wb.openRequestTab(wb.activeCollectionId, h.request, false);
            wb.setMode("http");
            closeMobileSidebar();
          }}
          onClearHistory={async () => {
            await api.clearHistory();
            wb.setHistory([]);
          }}
        />

        <main className="flex-1 flex flex-col min-h-0 min-w-0">
          {wb.mode === "http" && (
            <HttpWorkbench
              dict={dict}
              locale={locale}
              tabs={wb.openTabs}
              activeTabId={wb.activeTabId}
              onSelectTab={wb.selectTab}
              onCloseTab={wb.closeTab}
              onNewTab={wb.newTab}
              cookieCount={wb.cookieCount}
              onOpenCookieJar={() => setShowCookieJar(true)}
              request={wb.activeRequest}
              envVariables={wb.activeEnvVars}
              currentEnvName={wb.activeEnvName}
              response={wb.response}
              error={wb.httpError}
              loading={wb.httpLoading}
              baseline={wb.baseline}
              autoApplyExtractors={wb.autoApplyExtractors}
              onChange={wb.setActiveRequest}
              onSend={() => void wb.sendHttp()}
              onSave={() => void wb.saveActiveRequest()}
              onCopyCurl={async () => {
                const cmd = await api.exportCurlCommand(wb.activeRequest, wb.activeEnvVars, true);
                await api.copyTextToClipboard(cmd);
              }}
              onPinBaseline={wb.pinBaseline}
              onClearBaseline={wb.clearBaseline}
              onApplyExtractedVars={(vars) => void wb.applyExtractedVars(vars)}
              onSaveEnvVar={async (key, value, secret) => {
                const next = upsertEnvVarInEnvironments(
                  wb.environments,
                  wb.environments.activeId,
                  key,
                  value,
                  secret
                );
                const saved = await api.saveEnvironments(next);
                wb.setEnvironments(saved);
              }}
              onToggleAutoApply={wb.setAutoApplyExtractors}
              onNotify={wb.notify}
            />
          )}
          {wb.mode === "runner" && (
            <RunnerWorkbench
              dict={dict}
              locale={locale}
              collections={wb.collections}
              activeCollectionId={wb.activeCollectionId}
              envVariables={wb.activeEnvVars}
              onRefreshEnvs={wb.refreshEnvironments}
              onNotify={wb.notify}
            />
          )}
          {wb.mode === "stream" && (
            <StreamWorkbench
              dict={dict}
              locale={locale}
              envVariables={wb.activeEnvVars}
              onNotify={wb.notify}
            />
          )}
          <div className={wb.mode === "mcp" ? "flex-1 flex flex-col min-h-0 min-w-0" : "hidden"}>
            <McpWorkbench
              dict={dict}
              locale={locale}
              envVariables={wb.activeEnvVars}
              onWorkspaceChanged={() => void wb.refreshCollections()}
              onNotify={wb.notify}
            />
          </div>
          {wb.mode === "proxy" && (
            <ProxyWorkbench
              dict={dict}
              locale={locale}
              isPro={wb.license.state === "active"}
              status={wb.proxyStat}
              entries={wb.proxyEntries}
              onStatusChange={wb.setProxyStat}
              onEntriesChange={wb.setProxyEntries}
              onReplay={wb.replayProxyEntry}
              onUnlockPro={() => setShowLicense(true)}
              onNotify={wb.notify}
            />
          )}
          {wb.mode === "mock" && (
            <MockWorkbench
              dict={dict}
              locale={locale}
              isPro={wb.license.state === "active"}
              collections={wb.collections}
              status={wb.mockStat}
              onStatusChange={wb.setMockStat}
              onUnlockPro={() => setShowLicense(true)}
              onNotify={wb.notify}
            />
          )}
          {wb.mode === "benchmark" && (
            <BenchmarkWorkbench
              dict={dict}
              locale={locale}
              isPro={wb.license.state === "active"}
              activeRequest={wb.activeRequest}
              envVariables={wb.activeEnvVars}
              onUnlockPro={() => setShowLicense(true)}
              onNotify={wb.notify}
            />
          )}
        </main>
      </div>

      {wb.toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 end-4 z-50 px-3.5 py-2 rounded-lg border border-indigo-500/40 bg-slate-900 text-xs text-slate-100 shadow-xl"
        >
          {wb.toast}
        </div>
      )}

      <AppModals
        dict={dict}
        locale={locale}
        showEnv={showEnv}
        onCloseEnv={() => setShowEnv(false)}
        showImport={showImport}
        initialImportContent={initialImportContent}
        onCloseImport={closeImport}
        settingsCol={settingsCol}
        onCloseCollectionSettings={() => setSettingsCol(null)}
        exportColId={exportColId}
        onCloseExport={() => setExportColId(null)}
        showLicense={showLicense}
        onCloseLicense={() => setShowLicense(false)}
        showSettings={showSettings}
        onCloseSettings={() => setShowSettings(false)}
        showCookieJar={showCookieJar}
        onCloseCookieJar={() => setShowCookieJar(false)}
        pendingTrashCol={pendingTrashCol}
        onCloseTrashCol={() => setPendingTrashCol(null)}
        environments={wb.environments}
        collections={wb.collections}
        license={wb.license}
        settings={wb.settings}
        appInfo={wb.appInfo}
        onSaveEnvironments={async (next) => {
          const saved = await api.saveEnvironments(next);
          wb.setEnvironments(saved);
        }}
        onImportCurl={async (cmd) => {
          const req = await api.parseCurlCommand(cmd);
          wb.openRequestTab(wb.activeCollectionId, req, false);
          wb.setMode("http");
        }}
        onImportSpec={async (raw) => {
          const col = await api.importSpecCollection(raw);
          wb.setCollections((prev) => [...prev, col]);
          if (col.requests[0]) wb.openRequestTab(col.id, col.requests[0], true);
          wb.setMode("http");
        }}
        onSaveCollectionSettings={wb.saveCollectionSettings}
        onLicenseChange={wb.setLicense}
        onSaveSettings={wb.saveSettingsAndSync}
        onCookiesChanged={wb.setCookieCount}
        onTrashCollection={(fileName) => void wb.trashCollection(fileName)}
        onNotify={wb.notify}
      />
    </div>
  );
}
