import { useEffect, useState } from "react";
import type { UseMonitorSchedulerResult } from "../hooks/useMonitorScheduler";
import type { I18nDict, Locale } from "../i18n";
import type { useWorkbenchState } from "../hooks/useWorkbenchState";
import type { WorkbenchMode } from "../types/api";
import { BenchmarkWorkbench } from "./benchmark/BenchmarkWorkbench";
import { HttpWorkbench } from "./http/HttpWorkbench";
import { McpWorkbench } from "./mcp/McpWorkbench";
import { MockWorkbench } from "./mock/MockWorkbench";
import { ProxyWorkbench } from "./proxy/ProxyWorkbench";
import { RunnerWorkbench } from "./runner/RunnerWorkbench";
import { StreamWorkbench } from "./stream/StreamWorkbench";

type WorkbenchApi = ReturnType<typeof useWorkbenchState>;

interface WorkbenchDeckProps {
  dict: I18nDict;
  locale: Locale;
  wb: WorkbenchApi;
  monitorScheduler: UseMonitorSchedulerResult;
  onCloseTab: (tabId: string) => void;
  onOpenCookieJar: () => void;
  onOpenEnvModal: () => void;
  onInspectJwt: (token: string) => void;
  onOpenTypeGen: (jsonBody: string) => void;
  onInspectTls?: (url: string) => void;
  onCopyCurl: () => Promise<boolean>;
  onSaveEnvVar: (key: string, value: string, secret: boolean) => Promise<void>;
  onUnlockPro: (notice?: string) => void;
}

const VISIBLE_CLS = "flex-1 flex flex-col min-h-0 min-w-0";

export function WorkbenchDeck({
  dict,
  locale,
  wb,
  monitorScheduler,
  onCloseTab,
  onOpenCookieJar,
  onOpenEnvModal,
  onInspectJwt,
  onOpenTypeGen,
  onInspectTls,
  onCopyCurl,
  onSaveEnvVar,
  onUnlockPro,
}: WorkbenchDeckProps) {
  const [mountedModes, setMountedModes] = useState<Set<WorkbenchMode>>(() => new Set(["http"]));

  useEffect(() => {
    setMountedModes((prev) => (prev.has(wb.mode) ? prev : new Set(prev).add(wb.mode)));
  }, [wb.mode]);

  const isMounted = (target: WorkbenchMode) => wb.mode === target || mountedModes.has(target);
  const isPro = wb.license.state === "active";

  return (
    <main className="flex-1 flex flex-col min-h-0 min-w-0">
      {isMounted("http") && (
        <div className={wb.mode === "http" ? VISIBLE_CLS : "hidden"}>
          <HttpWorkbench
            dict={dict}
            locale={locale}
            tabs={wb.openTabs}
            activeTabId={wb.activeTabId}
            onSelectTab={wb.selectTab}
            onCloseTab={onCloseTab}
            onNewTab={wb.newTab}
            onReorderTab={wb.reorderTab}
            onTogglePinTab={wb.togglePinTab}
            onReopenClosedTab={wb.reopenClosedTab}
            canReopenTab={wb.canReopenTab}
            onDuplicateTab={wb.duplicateTab}
            onCloseOtherTabs={wb.closeOtherTabs}
            onCloseSavedTabs={wb.closeSavedTabs}
            onRestoreTrashItem={(item) => void wb.restoreTrashedItem(item)}
            onApplyBatchRequests={(reqs) => { if (wb.activeCollection) void wb.applyMergedOrUpdatedCollection({ ...wb.activeCollection, requests: reqs }); }}
            onInspectTls={onInspectTls}
            cookieCount={wb.cookieCount}
            onOpenCookieJar={onOpenCookieJar}
            onOpenEnvModal={onOpenEnvModal}
            onInspectJwt={onInspectJwt}
            onOpenTypeGen={onOpenTypeGen}
            onSaveAsMock={(req, resp) => void wb.saveResponseAsMock(req, resp)}
            activeCollection={wb.activeCollection}
            request={wb.activeRequest}
            envVariables={wb.activeEnvVars}
            currentEnvName={wb.activeEnvName}
            response={wb.response}
            error={wb.httpError}
            loading={wb.httpLoading}
            loadingStartedAt={wb.httpLoadingStartedAt}
            baseline={wb.baseline}
            autoApplyExtractors={wb.autoApplyExtractors}
            onChange={wb.setActiveRequest}
            onSend={() => void wb.sendHttp()}
            onCancel={wb.cancelHttp}
            onSave={() => void wb.saveActiveRequest()}
            onCopyCurl={onCopyCurl}
            onPinBaseline={wb.pinBaseline}
            onClearBaseline={wb.clearBaseline}
            onApplyExtractedVars={(vars) => void wb.applyExtractedVars(vars)}
            onSaveEnvVar={onSaveEnvVar}
            onToggleAutoApply={wb.setAutoApplyExtractors}
            onNotify={wb.notify}
          />
        </div>
      )}

      {isMounted("runner") && (
        <div className={wb.mode === "runner" ? VISIBLE_CLS : "hidden"}>
          <RunnerWorkbench
            dict={dict}
            locale={locale}
            collections={wb.collections}
            activeCollectionId={wb.activeCollectionId}
            envVariables={wb.activeEnvVars}
            globalVars={wb.globalVars}
            monitorScheduler={monitorScheduler}
            onRefreshEnvs={wb.refreshEnvironments}
            onNotify={wb.notify}
          />
        </div>
      )}

      {isMounted("stream") && (
        <div className={wb.mode === "stream" ? VISIBLE_CLS : "hidden"}>
          <StreamWorkbench
            dict={dict}
            locale={locale}
            envVariables={wb.activeEnvVars}
            onNotify={wb.notify}
          />
        </div>
      )}

      {isMounted("mcp") && (
        <div className={wb.mode === "mcp" ? VISIBLE_CLS : "hidden"}>
          <McpWorkbench
            dict={dict}
            locale={locale}
            envVariables={wb.activeEnvVars}
            onWorkspaceChanged={() => void wb.refreshCollections()}
            onNotify={wb.notify}
          />
        </div>
      )}

      {isMounted("proxy") && (
        <div className={wb.mode === "proxy" ? VISIBLE_CLS : "hidden"}>
          <ProxyWorkbench
            dict={dict}
            locale={locale}
            isPro={isPro}
            status={wb.proxyStat}
            entries={wb.proxyEntries}
            onStatusChange={wb.setProxyStat}
            onEntriesChange={wb.setProxyEntries}
            onReplay={wb.replayProxyEntry}
            onSaveToCollection={wb.saveProxyEntryToCollection}
            onSaveAsMock={(req, resp) => void wb.saveResponseAsMock(req, resp)}
            onUnlockPro={onUnlockPro}
            onNotify={wb.notify}
          />
        </div>
      )}

      {isMounted("mock") && (
        <div className={wb.mode === "mock" ? VISIBLE_CLS : "hidden"}>
          <MockWorkbench
            dict={dict}
            locale={locale}
            isPro={isPro}
            collections={wb.collections}
            status={wb.mockStat}
            onStatusChange={wb.setMockStat}
            onUnlockPro={onUnlockPro}
            onNotify={wb.notify}
          />
        </div>
      )}

      {isMounted("benchmark") && (
        <div className={wb.mode === "benchmark" ? VISIBLE_CLS : "hidden"}>
          <BenchmarkWorkbench
            dict={dict}
            locale={locale}
            isPro={isPro}
            activeCollection={wb.activeCollection}
            activeRequest={wb.activeRequest}
            envVariables={wb.activeEnvVars}
            onUnlockPro={onUnlockPro}
            onNotify={wb.notify}
          />
        </div>
      )}
    </main>
  );
}
