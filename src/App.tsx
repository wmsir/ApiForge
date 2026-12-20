import { useMemo, useRef, useState } from "react";
import { AppModals } from "./components/modals/AppModals";
import type { ConfirmDialogState } from "./components/modals/ConfirmModal";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { WorkbenchDeck } from "./components/WorkbenchDeck";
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
  const [licensePrompt, setLicensePrompt] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showCookieJar, setShowCookieJar] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<ConfirmDialogState | null>(null);

  const hasModalOpen = Boolean(
    pendingConfirm || settingsCol || showCookieJar || showSettings || showLicense || exportColId || showImport || showEnv
  );

  const closeImport = () => {
    setShowImport(false);
    setInitialImportContent("");
  };
  const openLicenseModal = (notice?: string) => {
    setLicensePrompt(notice ?? null);
    setShowLicense(true);
  };
  const closeLicenseModal = () => {
    setShowLicense(false);
    setLicensePrompt(null);
  };
  const closeTopModal = () => {
    if (pendingConfirm) setPendingConfirm(null);
    else if (settingsCol) setSettingsCol(null);
    else if (showCookieJar) setShowCookieJar(false);
    else if (showSettings) setShowSettings(false);
    else if (showLicense) closeLicenseModal();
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
    try {
      await api.saveEnvironments(next);
    } catch (err) {
      wb.setEnvironments(prev);
      wb.notify(api.extractErrorMessage(err));
    }
  };

  const handleClearHistoryConfirmed = async () => {
    try {
      await api.clearHistory();
      wb.setHistory([]);
    } catch (err) {
      wb.notify(api.extractErrorMessage(err));
    }
  };

  const handleCopyCurl = async (): Promise<boolean> => {
    try {
      const cmd = await api.exportCurlCommand(wb.activeRequest, wb.activeEnvVars, true);
      await api.copyTextToClipboard(cmd);
      return true;
    } catch (err) {
      wb.notify(api.extractErrorMessage(err));
      return false;
    }
  };

  const handleSaveEnvVar = async (key: string, value: string, secret: boolean) => {
    try {
      const next = upsertEnvVarInEnvironments(
        wb.environments,
        wb.environments.activeId,
        key,
        value,
        secret
      );
      const saved = await api.saveEnvironments(next);
      wb.setEnvironments(saved);
    } catch (err) {
      wb.notify(api.extractErrorMessage(err));
    }
  };

  useAppBindings({
    hasModalOpen, mobileSidebarOpen, mode: wb.mode, activeCollectionId: wb.activeCollectionId,
    httpLoading: wb.httpLoading, openTabsCount: wb.openTabs.length,
    sendHttp: wb.sendHttp, saveActiveRequest: wb.saveActiveRequest, createRequest: wb.createRequest,
    newTab: wb.newTab, closeActiveTab: () => requestCloseTab(wb.activeTabId),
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
        onActiveEnvChange={(id) => void handleActiveEnvChange(id)}
        onOpenEnvModal={() => setShowEnv(true)}
        theme={theme}
        onThemeChange={setTheme}
        locale={locale}
        onLocaleChange={setLocale}
        license={wb.license}
        onOpenLicense={() => openLicenseModal()}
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
          onDeleteRequest={(cid, reqId) => {
            const col = wb.collections.find((c) => c.id === cid);
            const target = col?.requests.find((r) => r.id === reqId);
            setPendingConfirm({
              title: dict.deleteRequest,
              message: dict.confirmDeleteRequest,
              detail: target ? `${target.method} ${target.name}` : undefined,
              confirmLabel: dict.deleteRequest,
              onConfirm: () => void wb.deleteRequest(cid, reqId),
            });
          }}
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
            setPendingConfirm({
              title: dict.trashCollection,
              message: dict.deleteConfirm,
              detail: `${col.name} (${col.fileName})`,
              confirmLabel: dict.trashCollection,
              onConfirm: () => void wb.trashCollection(col.fileName),
            });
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
          onClearHistory={() => {
            setPendingConfirm({
              title: dict.clearHistory,
              message: dict.confirmClearHistory,
              confirmLabel: dict.clearHistory,
              onConfirm: () => void handleClearHistoryConfirmed(),
            });
          }}
        />

        <WorkbenchDeck
          dict={dict}
          locale={locale}
          wb={wb}
          onCloseTab={requestCloseTab}
          onOpenCookieJar={() => setShowCookieJar(true)}
          onCopyCurl={handleCopyCurl}
          onSaveEnvVar={handleSaveEnvVar}
          onUnlockPro={openLicenseModal}
        />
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
        licensePrompt={licensePrompt}
        onCloseLicense={closeLicenseModal}
        showSettings={showSettings}
        onCloseSettings={() => setShowSettings(false)}
        showCookieJar={showCookieJar}
        onCloseCookieJar={() => setShowCookieJar(false)}
        pendingConfirm={pendingConfirm}
        onCloseConfirm={() => setPendingConfirm(null)}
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
        onNotify={wb.notify}
      />
    </div>
  );
}
