import { useRef, useState } from "react";
import { AppWorkspaceArea } from "./components/AppWorkspaceArea";
import { AppModals, type DevToolsModalState } from "./components/modals/AppModals";
import type { ConfirmDialogState } from "./components/modals/ConfirmModal";
import { TopBar } from "./components/TopBar";
import { useAppBindings } from "./hooks/useAppBindings";
import { useAutoUpdater } from "./hooks/useAutoUpdater";
import { useMonitorScheduler } from "./hooks/useMonitorScheduler";
import { useResizablePane } from "./hooks/useResizablePane";
import { useTelemetry } from "./hooks/useTelemetry";
import { useThemeLocale } from "./hooks/useThemeLocale";
import { useWorkbenchState } from "./hooks/useWorkbenchState";
import { useWorkspacePlugins } from "./hooks/useWorkspacePlugins";
import {
  applyScriptVarMutations,
  resolveEffectiveRequest,
  upsertEnvVarInEnvironments,
} from "./hooks/workbenchHelpers";
import { getDict } from "./i18n";
import * as api from "./services/tauriBridge";
import type { CollectionFile, HttpRequestSpec } from "./types/api";
import { buildSanitizedDiagnosticsReport } from "./utils/diagnostics";
import { loadFolderConfigsMap, saveFolderConfigEntry } from "./utils/tabPersistence";

export function App() {
  const { theme, setTheme, locale, setLocale } = useThemeLocale();
  const dict = getDict(locale);
  const isPreview = !api.isNativeRuntime();
  const pluginStore = useWorkspacePlugins();
  const wb = useWorkbenchState(dict, locale, pluginStore.plugins);

  useTelemetry(wb.settingsLoaded, wb.settings.telemetryEnabled ?? true, locale);
  useAutoUpdater(wb.settingsLoaded, wb.settings.autoCheckUpdates ?? true, dict, wb.notify);
  const monitorScheduler = useMonitorScheduler({
    collections: wb.collections, envVariables: wb.activeEnvVars, globalVars: wb.globalVars, onNotify: wb.notify,
  });

  const sidebarSearchRef = useRef<HTMLInputElement | null>(null);
  const sidebarResize = useResizablePane({ storageKey: "apiforge.sidebarWidth", defaultValue: 272, min: 220, max: 480 });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [envModalView, setEnvModalView] = useState<"editor" | "matrix" | null>(null);
  const showEnv = envModalView !== null;
  const [showImport, setShowImport] = useState(false);
  const [initialImportContent, setInitialImportContent] = useState("");
  const [settingsCol, setSettingsCol] = useState<CollectionFile | null>(null);
  const [exportColId, setExportColId] = useState<string | null>(null);
  const [showLicense, setShowLicense] = useState(false);
  const [licensePrompt, setLicensePrompt] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showCookieJar, setShowCookieJar] = useState(false);
  const [showPalette, setShowPalette] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showGitSync, setShowGitSync] = useState(false);
  const [showPlugins, setShowPlugins] = useState(false);
  const [showTeamHub, setShowTeamHub] = useState(false);
  const [showGlobalFind, setShowGlobalFind] = useState(false);
  const [folderTarget, setFolderTarget] = useState<{ col: CollectionFile; folderPath: string } | null>(null);
  const [tlsInspectUrl, setTlsInspectUrl] = useState<string | null>(null);
  const [devTools, setDevTools] = useState<DevToolsModalState | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmDialogState | null>(null);

  const hasModalOpen = Boolean(
    pendingConfirm || showGlobalFind || folderTarget || tlsInspectUrl !== null || showPalette || showShortcuts || showGitSync || showPlugins || showTeamHub || devTools ||
      settingsCol || showCookieJar || showSettings || showLicense || exportColId || showImport || showEnv
  );

  const closeImport = () => { setShowImport(false); setInitialImportContent(""); };
  const openLicenseModal = (notice?: string) => { setLicensePrompt(notice ?? null); setShowLicense(true); };
  const closeLicenseModal = () => { setShowLicense(false); setLicensePrompt(null); };
  const closeMobileSidebar = () => setMobileSidebarOpen(false);

  const closeTopModal = () => {
    if (pendingConfirm) setPendingConfirm(null);
    else if (showGlobalFind) setShowGlobalFind(false);
    else if (folderTarget) setFolderTarget(null);
    else if (tlsInspectUrl !== null) setTlsInspectUrl(null);
    else if (showPalette) setShowPalette(false);
    else if (showShortcuts) setShowShortcuts(false);
    else if (showGitSync) setShowGitSync(false);
    else if (showPlugins) setShowPlugins(false);
    else if (showTeamHub) setShowTeamHub(false);
    else if (devTools) setDevTools(null);
    else if (settingsCol) setSettingsCol(null);
    else if (showCookieJar) setShowCookieJar(false);
    else if (showSettings) setShowSettings(false);
    else if (showLicense) closeLicenseModal();
    else if (exportColId) setExportColId(null);
    else if (showImport) closeImport();
    else if (showEnv) setEnvModalView(null);
  };

  const focusSearch = () => {
    const focusInput = () => {
      sidebarSearchRef.current?.focus();
      sidebarSearchRef.current?.select();
    };
    if (window.innerWidth < 768 && !mobileSidebarOpen) {
      setMobileSidebarOpen(true);
      requestAnimationFrame(focusInput);
    } else if (sidebarCollapsed) {
      setSidebarCollapsed(false);
      requestAnimationFrame(focusInput);
    } else focusInput();
  };

  const requestCloseTab = (tabId: string) => {
    const target = wb.openTabs.find((t) => t.tabId === tabId);
    if (target?.dirty) {
      setPendingConfirm({
        title: dict.closeTab,
        message: dict.confirmCloseDirtyTab,
        detail: `${target.request.method} ${target.request.name.trim() || dict.newRequest}`,
        confirmLabel: dict.closeTab,
        onConfirm: () => wb.closeTab(tabId),
      });
      return;
    }
    wb.closeTab(tabId);
  };

  const handleActiveEnvChange = async (activeId: string) => {
    const prev = wb.environments;
    const next = { ...prev, activeId };
    wb.setEnvironments(next);
    try { await api.saveEnvironments(next); }
    catch (err) { wb.setEnvironments(prev); wb.notify(api.extractErrorMessage(err)); }
  };

  const handleCopyCurl = async (): Promise<boolean> => {
    try {
      const cmd = await api.exportCurlCommand(resolveEffectiveRequest(wb.activeRequest, wb.activeCollection), wb.activeEnvVars, true);
      await api.copyTextToClipboard(cmd);
      return true;
    } catch (err) { wb.notify(api.extractErrorMessage(err)); return false; }
  };

  const handleSaveEnvVar = async (key: string, value: string, secret: boolean) => {
    try { wb.setEnvironments(await api.saveEnvironments(upsertEnvVarInEnvironments(wb.environments, wb.environments.activeId, key, value, secret))); }
    catch (err) { wb.notify(api.extractErrorMessage(err)); }
  };

  const handleQuickSaveVar = async (scope: "env" | "global", key: string, value: string) => {
    try {
      const next = applyScriptVarMutations(wb.environments, wb.environments.activeId, scope === "env" ? [{ key, value }] : [], scope === "global" ? [{ key, value }] : []);
      wb.setEnvironments(await api.saveEnvironments(next));
      wb.notify(dict.saveChanges);
    } catch (err) { wb.notify(api.extractErrorMessage(err)); }
  };

  const handleCopyCurlForRequest = (colId: string, req: HttpRequestSpec) => {
    const col = wb.collections.find((c) => c.id === colId) ?? null;
    void api.exportCurlCommand(resolveEffectiveRequest(req, col), wb.activeEnvVars, true)
      .then((cmd) => api.copyTextToClipboard(cmd)).then(() => wb.notify(dict.copied))
      .catch((err) => wb.notify(api.extractErrorMessage(err)));
  };

  const handleBuildDiagnostics = async (): Promise<string> => {
    const runtimeInfo = await api.getRuntimeInfo().catch(() => null);
    return buildSanitizedDiagnosticsReport({
      appInfo: wb.appInfo, runtimeInfo, settings: wb.settings, license: wb.license,
      collections: wb.collections, environments: wb.environments, cookieCount: wb.cookieCount, historyCount: wb.history.length,
    });
  };

  const handlePaletteAction = (
    action: "new_tab" | "reopen_tab" | "new_request" | "global_find" | "tls_inspect" | "import" | "env_modal" | "cookie_jar" | "toolkit" | "shortcuts" | "settings" | "toggle_sidebar"
  ) => {
    if (action === "new_tab") wb.newTab();
    else if (action === "reopen_tab") wb.reopenClosedTab();
    else if (action === "new_request") void wb.createRequest(wb.activeCollectionId);
    else if (action === "global_find") setShowGlobalFind(true);
    else if (action === "tls_inspect") setTlsInspectUrl(wb.activeRequest.url || "https://");
    else if (action === "import") { setInitialImportContent(""); setShowImport(true); }
    else if (action === "env_modal") setEnvModalView("editor");
    else if (action === "cookie_jar") setShowCookieJar(true);
    else if (action === "toolkit") setDevTools({ tab: "jwt" });
    else if (action === "shortcuts") setShowShortcuts(true);
    else if (action === "settings") setShowSettings(true);
    else if (action === "toggle_sidebar") setSidebarCollapsed((v) => !v);
  };

  useAppBindings({
    hasModalOpen, mobileSidebarOpen, mode: wb.mode, activeCollectionId: wb.activeCollectionId,
    httpLoading: wb.httpLoading, openTabsCount: wb.openTabs.length,
    sendHttp: wb.sendHttp, saveActiveRequest: wb.saveActiveRequest, createRequest: wb.createRequest,
    newTab: wb.newTab, reopenClosedTab: wb.reopenClosedTab, closeActiveTab: () => requestCloseTab(wb.activeTabId),
    focusSidebarSearch: focusSearch, openGlobalFind: () => setShowGlobalFind(true),
    openCommandPalette: () => setShowPalette(true), openShortcuts: () => setShowShortcuts(true),
    openDevTools: () => setDevTools({ tab: "jwt" }), toggleSidebar: () => setSidebarCollapsed((v) => !v),
    closeTopModal, closeMobileSidebar,
    onLaunchImport: (item) => { closeMobileSidebar(); setInitialImportContent(item.content); setShowImport(true); },
  });

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-950 text-slate-100 overflow-hidden">
      <TopBar
        dict={dict}
        mode={wb.mode}
        onModeChange={wb.setMode}
        environments={wb.environments}
        onActiveEnvChange={(id) => void handleActiveEnvChange(id)}
        onQuickSaveVar={handleQuickSaveVar}
        onOpenEnvModal={() => setEnvModalView("editor")}
        theme={theme}
        onThemeChange={setTheme}
        locale={locale}
        onLocaleChange={setLocale}
        license={wb.license}
        onOpenLicense={() => openLicenseModal()}
        onOpenSettings={() => setShowSettings(true)}
        onOpenCommandPalette={() => setShowPalette(true)}
        onOpenGlobalFind={() => setShowGlobalFind(true)}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
        isPreview={isPreview}
        mobileSidebarOpen={mobileSidebarOpen}
        onToggleMobileSidebar={() => setMobileSidebarOpen((v) => !v)}
        onNotify={wb.notify}
      />

      <AppWorkspaceArea
        dict={dict}
        locale={locale}
        wb={wb}
        monitorScheduler={monitorScheduler}
        sidebarWidthPx={sidebarResize.value}
        sidebarDragging={sidebarResize.dragging}
        sidebarCollapsed={sidebarCollapsed}
        mobileSidebarOpen={mobileSidebarOpen}
        sidebarSearchRef={sidebarSearchRef}
        onStartSidebarResize={(e) => sidebarResize.startPixelDrag(e, locale === "ar" ? -1 : 1)}
        onResetSidebarResize={sidebarResize.reset}
        onToggleSidebar={() => setSidebarCollapsed((v) => !v)}
        onCloseMobileSidebar={closeMobileSidebar}
        onCloseTab={requestCloseTab}
        onOpenCookieJar={() => setShowCookieJar(true)}
        onOpenEnvModal={() => setEnvModalView("editor")}
        onOpenImport={() => { setInitialImportContent(""); setShowImport(true); }}
        onOpenCollectionSettings={(col) => setSettingsCol(col)}
        onOpenFolderSettings={(cid, fp) => { const c = wb.collections.find((x) => x.id === cid); if (c) setFolderTarget({ col: { ...c, folderConfigs: { ...loadFolderConfigsMap(c.id), ...(c.folderConfigs ?? {}) } }, folderPath: fp }); }}
        onInspectTls={(url) => setTlsInspectUrl(url)}
        onOpenExport={(cid) => setExportColId(cid)}
        onRequestDeleteRequest={(cid, reqId) => {
          const target = wb.collections.find((c) => c.id === cid)?.requests.find((r) => r.id === reqId);
          setPendingConfirm({
            title: dict.deleteRequest,
            message: dict.confirmDeleteRequest,
            detail: target ? `${target.method} ${target.name}` : undefined,
            confirmLabel: dict.deleteRequest,
            onConfirm: () => void wb.deleteRequest(cid, reqId),
          });
        }}
        onRequestTrashCollection={(col) => {
          setPendingConfirm({
            title: dict.trashCollection,
            message: dict.deleteConfirm,
            detail: `${col.name} (${col.fileName})`,
            confirmLabel: dict.trashCollection,
            onConfirm: () => void wb.trashCollection(col.fileName),
          });
        }}
        onRequestClearHistory={() => {
          setPendingConfirm({
            title: dict.clearHistory,
            message: dict.confirmClearHistory,
            confirmLabel: dict.clearHistory,
            onConfirm: () => void api.clearHistory().then(() => wb.setHistory([])).catch((err) => wb.notify(api.extractErrorMessage(err))),
          });
        }}
        onCopyCurlForRequest={handleCopyCurlForRequest}
        onInspectJwt={(token) => setDevTools({ tab: "jwt", jwt: token })}
        onOpenTypeGen={(jsonBody) => setDevTools({ tab: "types", json: jsonBody })}
        onOpenDevTools={() => setDevTools({ tab: "jwt" })}
        onOpenGitSync={() => setShowGitSync(true)}
        onOpenPlugins={() => setShowPlugins(true)}
        onOpenTeamHub={() => setShowTeamHub(true)}
        onOpenShortcuts={() => setShowShortcuts(true)}
        onOpenSettings={() => setShowSettings(true)}
        onCopyCurl={handleCopyCurl}
        onSaveEnvVar={handleSaveEnvVar}
        onUnlockPro={openLicenseModal}
      />

      {wb.toast && (
        <div role="status" aria-live="polite" className="fixed bottom-4 end-4 z-50 px-3.5 py-2 rounded-lg border border-indigo-500/40 bg-slate-900 text-xs text-slate-100 shadow-xl">
          {wb.toast}
        </div>
      )}

      <AppModals
        dict={dict} locale={locale}
        showEnv={showEnv} envModalView={envModalView ?? "editor"} onCloseEnv={() => setEnvModalView(null)}
        showImport={showImport} initialImportContent={initialImportContent} activeCollection={wb.activeCollection} onMergedCollection={wb.applyMergedOrUpdatedCollection} onCloseImport={closeImport}
        settingsCol={settingsCol} onCloseCollectionSettings={() => setSettingsCol(null)}
        exportColId={exportColId} onCloseExport={() => setExportColId(null)}
        showLicense={showLicense} licensePrompt={licensePrompt} onCloseLicense={closeLicenseModal}
        showSettings={showSettings} onCloseSettings={() => setShowSettings(false)}
        showCookieJar={showCookieJar} onCloseCookieJar={() => setShowCookieJar(false)}
        showPalette={showPalette} onClosePalette={() => setShowPalette(false)}
        showShortcuts={showShortcuts} onCloseShortcuts={() => setShowShortcuts(false)}
        showGitSync={showGitSync} onCloseGitSync={() => setShowGitSync(false)}
        showPlugins={showPlugins} onClosePlugins={() => setShowPlugins(false)}
        showTeamHub={showTeamHub} onCloseTeamHub={() => setShowTeamHub(false)}
        showGlobalFind={showGlobalFind} onCloseGlobalFind={() => setShowGlobalFind(false)}
        onApplyGlobalReplace={async (cols, n) => { for (const c of cols) await api.saveCollection(c); await wb.refreshCollections(); wb.notify(`Replaced ${n} occurrence(s)`); }}
        folderSettingsTarget={folderTarget} onCloseFolderSettings={() => setFolderTarget(null)}
        onSaveFolderConfig={async (col, fp, cfg) => { const nextMap = saveFolderConfigEntry(col.id, fp, cfg); wb.setCollections((prev) => prev.map((c) => (c.id === col.id ? { ...c, folderConfigs: nextMap } : c))); wb.notify(dict.saveChanges); }}
        tlsInspectUrl={tlsInspectUrl} onCloseTlsInspect={() => setTlsInspectUrl(null)}
        mockRules={wb.mockStat.rules}
        onCollectionsSynced={async (cols) => { for (const c of cols) await api.saveCollection(c); await wb.refreshCollections(); }}
        plugins={pluginStore.plugins} onSavePlugin={pluginStore.savePlugin} onDeletePlugin={pluginStore.deletePlugin}
        onRefreshWorkspace={async () => { await wb.refreshCollections(); await wb.refreshEnvironments(); await pluginStore.refreshPlugins(); }}
        devTools={devTools} onCloseDevTools={() => setDevTools(null)}
        pendingConfirm={pendingConfirm} onCloseConfirm={() => setPendingConfirm(null)}
        environments={wb.environments} collections={wb.collections} history={wb.history}
        proxyEntries={wb.proxyEntries}
        onSelectProxyEntry={(entry) => wb.replayProxyEntry(entry)}
        onToggleSystemProxy={() => { void api.proxyToggleSystemProxy(!wb.proxyStat.systemProxyEnabled, wb.proxyStat.port).then((s) => { wb.setProxyStat(s); wb.notify(s.systemProxyEnabled ? dict.proxySysProxyOn : dict.proxySysProxyOff); }).catch((e) => wb.notify(api.extractErrorMessage(e))); }}
        onOpenEnvMatrix={() => setEnvModalView("matrix")}
        license={wb.license} settings={wb.settings} appInfo={wb.appInfo}
        onSaveEnvironments={async (next) => { wb.setEnvironments(await api.saveEnvironments(next)); }}
        onImportCurl={async (cmd) => { wb.openRequestTab(wb.activeCollectionId, await api.parseCurlCommand(cmd), false); wb.setMode("http"); }}
        onImportSpec={async (raw) => {
          const col = await api.importSpecCollection(raw);
          wb.setCollections((prev) => [...prev, col]);
          if (col.requests[0]) wb.openRequestTab(col.id, col.requests[0], true);
          wb.setMode("http");
        }}
        onSaveCollectionSettings={wb.saveCollectionSettings}
        onLicenseChange={wb.setLicense}
        onSaveSettings={wb.saveSettingsAndSync}
        onBuildDiagnostics={handleBuildDiagnostics}
        onCookiesChanged={wb.setCookieCount}
        onSelectRequest={(colId, req) => { wb.openRequestTab(colId, req, true); wb.setMode("http"); }}
        onSelectHistory={(h) => { wb.openRequestTab(wb.activeCollectionId, h.request, false); wb.setMode("http"); }}
        onSelectEnv={(id) => void handleActiveEnvChange(id)}
        onSelectMode={wb.setMode} onSelectTheme={setTheme}
        onPaletteAction={handlePaletteAction} onNotify={wb.notify}
      />
    </div>
  );
}
