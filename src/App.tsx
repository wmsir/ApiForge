import { useEffect, useMemo, useRef, useState } from "react";
import { BenchmarkWorkbench } from "./components/benchmark/BenchmarkWorkbench";
import { HttpWorkbench } from "./components/http/HttpWorkbench";
import { MockWorkbench } from "./components/mock/MockWorkbench";
import { ConfirmModal } from "./components/modals/ConfirmModal";
import { EnvModal } from "./components/modals/EnvModal";
import { ExportModal } from "./components/modals/ExportModal";
import { ImportModal } from "./components/modals/ImportModal";
import { LicenseModal } from "./components/modals/LicenseModal";
import { SettingsModal } from "./components/modals/SettingsModal";
import { ProxyWorkbench } from "./components/proxy/ProxyWorkbench";
import { RunnerWorkbench } from "./components/runner/RunnerWorkbench";
import { Sidebar } from "./components/Sidebar";
import { StreamWorkbench } from "./components/stream/StreamWorkbench";
import { TopBar } from "./components/TopBar";
import { useAutoUpdater } from "./hooks/useAutoUpdater";
import { useTelemetry } from "./hooks/useTelemetry";
import { useThemeLocale } from "./hooks/useThemeLocale";
import { useWorkbenchState } from "./hooks/useWorkbenchState";
import { getDict } from "./i18n";
import * as api from "./services/tauriBridge";
import type { CollectionFile } from "./types/api";

export function App() {
  const { theme, setTheme, locale, setLocale } = useThemeLocale();
  const dict = useMemo(() => getDict(locale), [locale]);
  const isPreview = !api.isTauriRuntime();
  const wb = useWorkbenchState(dict, locale);

  useTelemetry(wb.settingsLoaded, wb.settings.telemetryEnabled ?? true, locale);
  useAutoUpdater(wb.settingsLoaded, wb.settings.autoCheckUpdates ?? true, dict, wb.notify);

  const [showEnv, setShowEnv] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [exportColId, setExportColId] = useState<string | null>(null);
  const [showLicense, setShowLicense] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [pendingTrashCol, setPendingTrashCol] = useState<CollectionFile | null>(null);

  const hasModalOpen =
    Boolean(pendingTrashCol) ||
    showSettings ||
    showLicense ||
    Boolean(exportColId) ||
    showImport ||
    showEnv;

  const actionsRef = useRef({
    hasModalOpen,
    mode: wb.mode,
    activeCollectionId: wb.activeCollectionId,
    httpLoading: wb.httpLoading,
    sendHttp: wb.sendHttp,
    saveActiveRequest: wb.saveActiveRequest,
    createRequest: wb.createRequest,
    closeTopModal: () => {
      if (pendingTrashCol) setPendingTrashCol(null);
      else if (showSettings) setShowSettings(false);
      else if (showLicense) setShowLicense(false);
      else if (exportColId) setExportColId(null);
      else if (showImport) setShowImport(false);
      else if (showEnv) setShowEnv(false);
    },
  });
  actionsRef.current = {
    hasModalOpen,
    mode: wb.mode,
    activeCollectionId: wb.activeCollectionId,
    httpLoading: wb.httpLoading,
    sendHttp: wb.sendHttp,
    saveActiveRequest: wb.saveActiveRequest,
    createRequest: wb.createRequest,
    closeTopModal: () => {
      if (pendingTrashCol) setPendingTrashCol(null);
      else if (showSettings) setShowSettings(false);
      else if (showLicense) setShowLicense(false);
      else if (exportColId) setExportColId(null);
      else if (showImport) setShowImport(false);
      else if (showEnv) setShowEnv(false);
    },
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const cur = actionsRef.current;
      if (e.key === "Escape" && cur.hasModalOpen) {
        e.preventDefault();
        cur.closeTopModal();
        return;
      }
      if (cur.hasModalOpen) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const lower = e.key.toLowerCase();
      if (e.key === "Enter" && cur.mode === "http" && !cur.httpLoading) {
        e.preventDefault();
        void cur.sendHttp();
      } else if (lower === "s" && cur.mode === "http") {
        e.preventDefault();
        void cur.saveActiveRequest();
      } else if (lower === "n") {
        e.preventDefault();
        void cur.createRequest(cur.activeCollectionId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
      />

      <div className="flex-1 flex min-h-0">
        <Sidebar
          dict={dict}
          locale={locale}
          workspacePath={wb.workspacePath}
          collections={wb.collections}
          history={wb.history}
          activeRequestId={wb.activeRequest.id}
          onSelectRequest={(colId, req) => {
            wb.setActiveCollectionId(colId);
            wb.setActiveRequest(req);
            wb.setMode("http");
          }}
          onCreateCollection={(n) => void wb.createCollection(n)}
          onCreateRequest={(cid) => void wb.createRequest(cid)}
          onExportCollection={(cid) => setExportColId(cid)}
          onRequestTrashCollection={(col) => setPendingTrashCol(col)}
          onChooseWorkspace={() => void wb.chooseWorkspace()}
          onOpenImport={() => setShowImport(true)}
          onSelectHistory={(h) => {
            wb.setActiveRequest(h.request);
            wb.setMode("http");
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
                await navigator.clipboard?.writeText(cmd);
              }}
              onPinBaseline={wb.pinBaseline}
              onClearBaseline={wb.clearBaseline}
              onApplyExtractedVars={(vars) => void wb.applyExtractedVars(vars)}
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

      {showEnv && (
        <EnvModal
          dict={dict}
          locale={locale}
          environments={wb.environments}
          onSave={async (next) => {
            const saved = await api.saveEnvironments(next);
            wb.setEnvironments(saved);
          }}
          onClose={() => setShowEnv(false)}
        />
      )}

      {showImport && (
        <ImportModal
          dict={dict}
          onImportCurl={async (cmd) => {
            const req = await api.parseCurlCommand(cmd);
            wb.setActiveRequest(req);
            wb.setMode("http");
          }}
          onImportSpec={async (raw) => {
            const col = await api.importSpecCollection(raw);
            wb.setCollections((prev) => [...prev, col]);
            wb.setActiveCollectionId(col.id);
            if (col.requests[0]) wb.setActiveRequest(col.requests[0]);
            wb.setMode("http");
          }}
          onClose={() => setShowImport(false)}
        />
      )}

      {exportColId && (
        <ExportModal
          dict={dict}
          collections={wb.collections}
          initialCollectionId={exportColId}
          onNotify={wb.notify}
          onClose={() => setExportColId(null)}
        />
      )}

      {showLicense && (
        <LicenseModal
          dict={dict}
          license={wb.license}
          appVersion={wb.appInfo?.version}
          onChange={wb.setLicense}
          onClose={() => setShowLicense(false)}
        />
      )}

      {showSettings && (
        <SettingsModal
          dict={dict}
          settings={wb.settings}
          appInfo={wb.appInfo}
          onSave={wb.saveSettingsAndSync}
          onClose={() => setShowSettings(false)}
        />
      )}

      {pendingTrashCol && (
        <ConfirmModal
          dict={dict}
          title={dict.trashCollection}
          message={dict.deleteConfirm}
          detail={`${pendingTrashCol.name} (${pendingTrashCol.fileName})`}
          confirmLabel={dict.trashCollection}
          onConfirm={() => {
            const fileName = pendingTrashCol.fileName;
            setPendingTrashCol(null);
            void wb.trashCollection(fileName);
          }}
          onCancel={() => setPendingTrashCol(null)}
        />
      )}
    </div>
  );
}
