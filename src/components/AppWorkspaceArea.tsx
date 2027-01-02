import type { RefObject } from "react";
import type { UseMonitorSchedulerResult } from "../hooks/useMonitorScheduler";
import type { useWorkbenchState } from "../hooks/useWorkbenchState";
import type { I18nDict, Locale } from "../i18n";
import type { CollectionFile, HttpRequestSpec } from "../types/api";
import { ActivityRail } from "./ActivityRail";
import { ConsoleDrawer } from "./ConsoleDrawer";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { WorkbenchDeck } from "./WorkbenchDeck";

type WorkbenchApi = ReturnType<typeof useWorkbenchState>;

interface AppWorkspaceAreaProps {
  dict: I18nDict;
  locale: Locale;
  wb: WorkbenchApi;
  monitorScheduler: UseMonitorSchedulerResult;
  sidebarWidthPx: number;
  sidebarDragging: boolean;
  sidebarCollapsed: boolean;
  mobileSidebarOpen: boolean;
  sidebarSearchRef: RefObject<HTMLInputElement | null>;
  onStartSidebarResize: (e: React.PointerEvent<HTMLElement>) => void;
  onResetSidebarResize: () => void;
  onToggleSidebar: () => void;
  onCloseMobileSidebar: () => void;
  onCloseTab: (tabId: string) => void;
  onOpenCookieJar: () => void;
  onOpenEnvModal: () => void;
  onOpenImport: () => void;
  onOpenCollectionSettings: (col: CollectionFile) => void;
  onOpenFolderSettings?: (colId: string, folderPath: string) => void;
  onInspectTls?: (url: string) => void;
  onOpenExport: (colId: string) => void;
  onRequestDeleteRequest: (colId: string, reqId: string) => void;
  onRequestTrashCollection: (col: CollectionFile) => void;
  onRequestClearHistory: () => void;
  onCopyCurlForRequest: (colId: string, req: HttpRequestSpec) => void;
  onInspectJwt: (token: string) => void;
  onOpenTypeGen: (jsonBody: string) => void;
  onOpenDevTools: () => void;
  onOpenGitSync: () => void;
  onOpenPlugins: () => void;
  onOpenTeamHub: () => void;
  onOpenShortcuts: () => void;
  onOpenSettings: () => void;
  onCopyCurl: () => Promise<boolean>;
  onSaveEnvVar: (key: string, value: string, secret: boolean) => Promise<void>;
  onUnlockPro: (notice?: string) => void;
}

export function AppWorkspaceArea(p: AppWorkspaceAreaProps) {
  const { dict, locale, wb } = p;
  return (
    <>
      <div className="flex-1 flex min-h-0">
        <ActivityRail
          dict={dict}
          mode={wb.mode}
          onModeChange={wb.setMode}
          license={wb.license}
          onOpenDevTools={p.onOpenDevTools}
          onOpenGitSync={p.onOpenGitSync}
          onOpenPlugins={p.onOpenPlugins}
          onOpenTeamHub={p.onOpenTeamHub}
          onOpenShortcuts={p.onOpenShortcuts}
          onOpenSettings={p.onOpenSettings}
        />
        <Sidebar
          dict={dict}
          locale={locale}
          widthPx={p.sidebarWidthPx}
          collapsed={p.sidebarCollapsed}
          mobileOpen={p.mobileSidebarOpen}
          onCloseMobile={p.onCloseMobileSidebar}
          searchInputRef={p.sidebarSearchRef}
          workspacePath={wb.workspacePath}
          collections={wb.collections}
          history={wb.history}
          activeRequestId={wb.activeRequest.id}
          onSelectRequest={(colId, req) => { wb.openRequestTab(colId, req, true); wb.setMode("http"); p.onCloseMobileSidebar(); }}
          onCreateCollection={(n) => void wb.createCollection(n)}
          onCreateRequest={(cid, folder) => { void wb.createRequest(cid, folder); p.onCloseMobileSidebar(); }}
          onRenameRequest={(cid, reqId, nm) => void wb.renameRequest(cid, reqId, nm)}
          onCopyCurlRequest={p.onCopyCurlForRequest}
          onDuplicateRequest={(cid, req) => void wb.duplicateRequest(cid, req)}
          onDeleteRequest={p.onRequestDeleteRequest}
          onRenameCollection={(cid, name) => void wb.renameCollection(cid, name)}
          onOpenCollectionSettings={(col) => { p.onCloseMobileSidebar(); p.onOpenCollectionSettings(col); }}
          onExportCollection={(cid) => { p.onCloseMobileSidebar(); p.onOpenExport(cid); }}
          onRequestTrashCollection={(col) => { p.onCloseMobileSidebar(); p.onRequestTrashCollection(col); }}
          onReorderRequest={(cid, fromId, toId) => void wb.reorderRequestInCollection(cid, fromId, toId)}
          onMoveRequestToFolder={(cid, reqId, folder) => void wb.moveRequestToFolderInCollection(cid, reqId, folder)}
          onOpenFolderSettings={p.onOpenFolderSettings}
          onChooseWorkspace={() => void wb.chooseWorkspace()}
          onOpenImport={() => { p.onCloseMobileSidebar(); p.onOpenImport(); }}
          onSelectHistory={(h) => { wb.openRequestTab(wb.activeCollectionId, h.request, false); wb.setMode("http"); p.onCloseMobileSidebar(); }}
          onSaveHistoryToCollection={(h) => void wb.saveRequestToCollection(h.request)}
          onClearHistory={p.onRequestClearHistory}
        />
        {!p.sidebarCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            title={dict.dragToResize}
            onPointerDown={p.onStartSidebarResize}
            onDoubleClick={p.onResetSidebarResize}
            className={`hidden md:block w-1 shrink-0 cursor-col-resize transition-colors ${
              p.sidebarDragging ? "bg-indigo-500" : "bg-transparent hover:bg-indigo-500/60"
            }`}
          />
        )}

        <div className="flex-1 flex flex-col min-h-0 min-w-0">
          <WorkbenchDeck
            dict={dict}
            locale={locale}
            wb={wb}
            monitorScheduler={p.monitorScheduler}
            onCloseTab={p.onCloseTab}
            onOpenCookieJar={p.onOpenCookieJar}
            onOpenEnvModal={p.onOpenEnvModal}
            onInspectJwt={p.onInspectJwt}
            onOpenTypeGen={p.onOpenTypeGen}
            onInspectTls={p.onInspectTls}
            onCopyCurl={p.onCopyCurl}
            onSaveEnvVar={p.onSaveEnvVar}
            onUnlockPro={p.onUnlockPro}
          />
          {wb.consoleLogs.drawerOpen && (
            <ConsoleDrawer
              dict={dict}
              locale={locale}
              entries={wb.consoleLogs.entries}
              onClear={wb.consoleLogs.clearEntries}
              onClose={() => wb.consoleLogs.setDrawerOpen(false)}
            />
          )}
        </div>
      </div>

      <StatusBar
        dict={dict}
        consoleCount={wb.consoleLogs.entries.length}
        consoleErrors={wb.consoleLogs.entries.filter((e) => Boolean(e.error) || (e.status !== null && e.status >= 400)).length}
        consoleOpen={wb.consoleLogs.drawerOpen}
        onToggleConsole={wb.consoleLogs.toggleDrawer}
        cookieCount={wb.cookieCount}
        onOpenCookieJar={p.onOpenCookieJar}
        workspacePath={wb.workspacePath}
        onChooseWorkspace={() => void wb.chooseWorkspace()}
        onOpenGitSync={p.onOpenGitSync}
        activeEnvName={wb.activeEnvName}
        globalsCount={wb.globalVars.length}
        onOpenEnvModal={p.onOpenEnvModal}
        sidebarCollapsed={p.sidebarCollapsed}
        onToggleSidebar={p.onToggleSidebar}
        onOpenDevTools={p.onOpenDevTools}
        onOpenShortcuts={p.onOpenShortcuts}
        proxyCapturedCount={wb.proxyEntries.length}
        onOpenProxy={() => wb.setMode("proxy")}
        onNotify={wb.notify}
        appVersion={wb.appInfo?.version}
      />
    </>
  );
}
