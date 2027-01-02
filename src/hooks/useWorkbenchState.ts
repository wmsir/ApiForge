import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createEmptyRequest,
  DEFAULT_COLLECTIONS,
  DEFAULT_ENVIRONMENTS,
  DEFAULT_MOCK_RULES,
  DEFAULT_SETTINGS,
} from "../data/defaults";
import { fmt, formatTimeLocale, type I18nDict, type Locale } from "../i18n";
import { subscribeMcpWorkspaceChanged } from "../services/mcpBridge";
import * as api from "../services/tauriBridge";
import type {
  AppInfo, AppSettings, CollectionFile, EnvironmentsFile, ExtractedVarResult, HistoryEntry,
  LicenseStatus, MockServerStatus, ProxyStatus, ProxyTrafficEntry, WorkbenchMode,
} from "../types/api";
import type { WorkspacePlugin } from "../types/v030";
import { createBatchQueue, prependBounded } from "../utils/batchQueue";
import { mergeGlobalsWithProfileVars } from "../utils/interpolation";
import { useCollectionActions } from "./useCollectionActions";
import { useConsoleLogs } from "./useConsoleLogs";
import { useHttpExecution } from "./useHttpExecution";
import { useRequestTabs } from "./useRequestTabs";
import {
  applyScriptVarMutations,
  buildReplayRequestSpec,
  mergeExtractedIntoEnvironments,
  normalizeAppSettings,
} from "./workbenchHelpers";

const FREE_LICENSE: LicenseStatus = {
  state: "free", edition: null, licenseId: null, issuedAt: null, expiresAt: null, seats: null, devKeyBuild: true,
};

export function useWorkbenchState(dict: I18nDict, locale: Locale, plugins: WorkspacePlugin[] = []) {
  const dictRef = useRef(dict);
  const localeRef = useRef(locale);
  dictRef.current = dict;
  localeRef.current = locale;

  const [mode, setMode] = useState<WorkbenchMode>("http");
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [workspacePath, setWorkspacePath] = useState("./apiforge-workspace");
  const [collections, setCollections] = useState<CollectionFile[]>(DEFAULT_COLLECTIONS);
  const [environments, setEnvironments] = useState<EnvironmentsFile>(DEFAULT_ENVIRONMENTS);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [cookieCount, setCookieCount] = useState(0);
  const [license, setLicense] = useState<LicenseStatus>(FREE_LICENSE);
  const [proxyStat, setProxyStat] = useState<ProxyStatus>({ running: false, port: 8899, capturedCount: 0 });
  const [proxyEntries, setProxyEntries] = useState<ProxyTrafficEntry[]>([]);
  const [mockStat, setMockStat] = useState<MockServerStatus>({ running: false, port: 9099, rules: DEFAULT_MOCK_RULES });
  const [toast, setToast] = useState<string | null>(null);
  const [autoApplyExtractors, setAutoApplyExtractors] = useState(false);

  const environmentsRef = useRef(environments);
  environmentsRef.current = environments;
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const tabs = useRequestTabs(
    DEFAULT_COLLECTIONS[0]?.id ?? "starter-api",
    DEFAULT_COLLECTIONS[0]?.requests[0] ?? createEmptyRequest()
  );
  const resetTabsRef = useRef(tabs.resetTabs);
  resetTabsRef.current = tabs.resetTabs;

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast((cur) => (cur === msg ? null : cur));
    }, 3200);
  }, []);

  const activeProfile = useMemo(
    () => environments.profiles.find((p) => p.id === environments.activeId) ?? environments.profiles[0] ?? null,
    [environments]
  );
  const globalVars = useMemo(() => environments.globals ?? [], [environments]);
  const profileEnvVars = useMemo(() => activeProfile?.variables ?? [], [activeProfile]);
  const activeEnvVars = useMemo(
    () => mergeGlobalsWithProfileVars(globalVars, profileEnvVars),
    [globalVars, profileEnvVars]
  );
  const activeEnvName = activeProfile?.name ?? "Default";
  const consoleLogs = useConsoleLogs();
  const activeCollectionId = tabs.activeTab.collectionId;
  const activeCollection = useMemo(
    () => collections.find((c) => c.id === activeCollectionId) ?? collections[0] ?? null,
    [collections, activeCollectionId]
  );
  const activeRequest = tabs.activeTab.request;
  const response = tabs.activeTab.response;
  const httpError = tabs.activeTab.error;
  const baseline = tabs.activeTab.baseline;

  const resetActiveFromCollections = (nextCols: CollectionFile[], cfg: AppSettings) => {
    const firstCol = nextCols[0];
    const req = firstCol?.requests[0] ?? createEmptyRequest(dictRef.current.newRequest, cfg);
    tabs.resetTabs(firstCol?.id ?? "", req, Boolean(firstCol?.requests[0]));
  };

  const colActions = useCollectionActions({
    dictRef, settings, collections, activeCollectionId, activeRequest, activeTabId: tabs.activeTabId,
    setWorkspacePath, setCollections, setEnvironments, setMockStat, setMode,
    openRequestTab: tabs.openRequestTab, markTabSaved: tabs.markTabSaved,
    closeTabsForRequest: tabs.closeTabsForRequest, closeTabsForCollection: tabs.closeTabsForCollection,
    syncTabsFromCollections: tabs.syncTabsFromCollections, resetActiveFromCollections, notify,
  });

  const refreshColsRef = useRef(colActions.refreshCollections);
  refreshColsRef.current = colActions.refreshCollections;

  useEffect(() => {
    let disposed = false;
    let unlistenProxy: (() => void) | null = null;
    let unlistenMock: (() => void) | null = null;
    let unlistenMcpWs: (() => void) | null = null;

    const proxyQueue = createBatchQueue<ProxyTrafficEntry>((batch) => {
      setProxyEntries((prev) => prependBounded(prev, batch, 500));
      setProxyStat((s) => ({ ...s, capturedCount: s.capturedCount + batch.length }));
    });
    const mockHitQueue = createBatchQueue<{ ruleId: string; hitCount: number }>((batch) => {
      const latest = new Map<string, number>();
      for (const hit of batch) latest.set(hit.ruleId, hit.hitCount);
      setMockStat((s) => ({
        ...s,
        rules: s.rules.map((r) => {
          const hitCount = latest.get(r.id);
          return hitCount !== undefined ? { ...r, hitCount } : r;
        }),
      }));
    });

    const boot = async () => {
      try {
        const [info, cfg, snap, lic, pStat, mStat, hist, cookies] = await Promise.all([
          api.getAppInfo(),
          api.getSettings(),
          api.initWorkspace(),
          api.getLicenseStatus(),
          api.proxyStatus(),
          api.mockStatus(),
          api.listHistory(),
          api.listCookies().catch(() => []),
        ]);
        if (disposed) return;
        setAppInfo(info);
        setSettings(normalizeAppSettings(cfg));
        setSettingsLoaded(true);
        setWorkspacePath(snap.workspacePath);
        setCollections(snap.collections);
        setEnvironments(snap.environments);
        setLicense(lic);
        setProxyStat(pStat);
        setMockStat(mStat);
        setHistory(hist);
        setCookieCount(cookies.length);
        const firstCol = snap.collections[0];
        if (firstCol?.requests[0]) resetTabsRef.current(firstCol.id, firstCol.requests[0], true);

        const [offProxy, offMock, offMcpWs] = await Promise.all([
          api.subscribeProxyEntries((entry) => proxyQueue.push(entry)),
          api.subscribeMockHits((hit) => mockHitQueue.push(hit)),
          subscribeMcpWorkspaceChanged(() => {
            void refreshColsRef.current();
          }),
        ]);
        if (disposed) {
          offProxy();
          offMock();
          offMcpWs();
        } else {
          unlistenProxy = offProxy;
          unlistenMock = offMock;
          unlistenMcpWs = offMcpWs;
        }
      } catch (err) {
        if (!disposed) {
          setSettingsLoaded(true);
          notify(api.extractErrorMessage(err));
        }
      }
    };
    void boot();
    return () => {
      disposed = true;
      proxyQueue.dispose();
      mockHitQueue.dispose();
      unlistenProxy?.();
      unlistenMock?.();
      unlistenMcpWs?.();
    };
  }, [notify]);

  const applyExtractedVars = useCallback(
    async (extracted: ExtractedVarResult[]) => {
      const matched = extracted.filter((e) => e.matched && e.value !== null && e.targetVar.trim());
      const curEnvs = environmentsRef.current;
      const curProfile =
        curEnvs.profiles.find((p) => p.id === curEnvs.activeId) ?? curEnvs.profiles[0] ?? null;
      if (!curProfile || matched.length === 0) return;
      try {
        const nextEnvs = mergeExtractedIntoEnvironments(curEnvs, curProfile.id, matched);
        const saved = await api.saveEnvironments(nextEnvs);
        environmentsRef.current = saved;
        setEnvironments(saved);
        notify(
          fmt(dictRef.current.toastAppliedExtracted, { count: matched.length, env: curProfile.name })
        );
      } catch (err) {
        notify(api.extractErrorMessage(err));
      }
    },
    [notify]
  );

  const refreshEnvironments = async () => {
    try {
      setEnvironments(await api.loadEnvironments());
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const pinBaseline = (formattedBody: string) => {
    if (!response) return;
    tabs.setTabBaseline(tabs.activeTabId, {
      bodyFormatted: formattedBody,
      status: response.status,
      statusText: response.statusText,
      finalUrl: response.finalUrl,
      envName: activeEnvName,
      pinnedAt: formatTimeLocale(Date.now(), localeRef.current),
    });
  };

  const applyScriptMutations = useCallback(
    async (
      envUpdates: { key: string; value: string | null }[],
      globalUpdates: { key: string; value: string | null }[]
    ) => {
      if (envUpdates.length === 0 && globalUpdates.length === 0) return;
      try {
        const nextEnvs = applyScriptVarMutations(
          environmentsRef.current,
          environmentsRef.current.activeId,
          envUpdates,
          globalUpdates
        );
        const saved = await api.saveEnvironments(nextEnvs);
        environmentsRef.current = saved;
        setEnvironments(saved);
      } catch (err) {
        notify(api.extractErrorMessage(err));
      }
    },
    [notify]
  );

  const httpExec = useHttpExecution({
    dictRef, activeTabId: tabs.activeTabId, activeCollectionId, activeRequest,
    profileEnvVars, globalVars, response, settings, collections, plugins, autoApplyExtractors,
    setTabResult: tabs.setTabResult, setHistory, setCookieCount,
    applyExtractedVars, applyScriptMutations, onConsoleLog: consoleLogs.pushEntry, notify,
  });

  const saveSettingsAndSync = async (next: AppSettings) => {
    const saved = normalizeAppSettings(await api.saveSettings(next));
    setSettings(saved);
  };

  const newTab = () => {
    const colId = activeCollectionId || collections[0]?.id || "";
    tabs.newTab(colId, createEmptyRequest(dictRef.current.newRequest, settings), false);
    setMode("http");
  };

  const closeTab = (tabId: string) => {
    tabs.closeTab(
      tabId,
      () => createEmptyRequest(dictRef.current.newRequest, settings),
      collections[0]?.id ?? ""
    );
  };

  const replayProxyEntry = (entry: ProxyTrafficEntry) => {
    tabs.newTab(
      activeCollectionId,
      buildReplayRequestSpec(entry, dictRef.current.replayPrefix, settings),
      false
    );
    setMode("http");
  };

  const saveProxyEntryToCollection = (entry: ProxyTrafficEntry) => {
    void colActions.saveRequestToCollection(
      buildReplayRequestSpec(entry, dictRef.current.replayPrefix, settings)
    );
  };

  return {
    mode, setMode, appInfo, settings, settingsLoaded, saveSettingsAndSync, workspacePath,
    collections, setCollections, environments, setEnvironments,
    activeEnvVars, profileEnvVars, globalVars, activeEnvName, activeCollectionId, activeCollection,
    consoleLogs,
    setActiveCollectionId: tabs.setActiveCollectionId,
    activeRequest, setActiveRequest: tabs.updateActiveRequest,
    openTabs: tabs.openTabs, activeTabId: tabs.activeTabId,
    selectTab: tabs.selectTab, reorderTab: tabs.reorderTab, togglePinTab: tabs.togglePinTab,
    reopenClosedTab: tabs.reopenClosedTab, canReopenTab: tabs.canReopenTab, openRequestTab: tabs.openRequestTab,
    newTab, duplicateTab: tabs.duplicateTab, closeOtherTabs: tabs.closeOtherTabs, closeSavedTabs: tabs.closeSavedTabs, closeTab,
    response, httpError, httpLoading: httpExec.httpLoading,
    httpLoadingStartedAt: httpExec.httpLoadingStartedAt, baseline, pinBaseline,
    clearBaseline: () => tabs.setTabBaseline(tabs.activeTabId, null),
    autoApplyExtractors, setAutoApplyExtractors, applyExtractedVars,
    refreshEnvironments, cookieCount, setCookieCount,
    history, setHistory, license, setLicense, proxyStat, setProxyStat,
    proxyEntries, setProxyEntries, mockStat, setMockStat, toast, notify,
    sendHttp: httpExec.sendHttp, cancelHttp: httpExec.cancelHttp,
    replayProxyEntry, saveProxyEntryToCollection, ...colActions,
  };
}
