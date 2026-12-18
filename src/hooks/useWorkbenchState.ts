import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PinnedBaseline } from "../components/http/ResponseDiffView";
import {
  createEmptyRequest,
  DEFAULT_COLLECTIONS,
  DEFAULT_ENVIRONMENTS,
  DEFAULT_MOCK_RULES,
  DEFAULT_SETTINGS,
} from "../data/defaults";
import { fmt, formatTimeLocale, type I18nDict, type Locale } from "../i18n";
import * as api from "../services/tauriBridge";
import type {
  AppInfo,
  AppSettings,
  CollectionFile,
  EnvironmentsFile,
  ExtractedVarResult,
  HistoryEntry,
  HttpRequestSpec,
  HttpResponseData,
  LicenseStatus,
  MockServerStatus,
  ProxyStatus,
  ProxyTrafficEntry,
  WorkbenchMode,
} from "../types/api";
import { createBatchQueue, prependBounded } from "../utils/batchQueue";
import {
  buildReplayRequestSpec,
  mergeExtractedIntoEnvironments,
  normalizeAppSettings,
} from "./workbenchHelpers";

const FREE_LICENSE: LicenseStatus = {
  state: "free",
  edition: null,
  licenseId: null,
  issuedAt: null,
  expiresAt: null,
  seats: null,
  devKeyBuild: true,
};

export function useWorkbenchState(dict: I18nDict, locale: Locale) {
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
  const [activeCollectionId, setActiveCollectionId] = useState<string>(
    DEFAULT_COLLECTIONS[0]?.id ?? "starter-api"
  );
  const [activeRequest, setActiveRequest] = useState<HttpRequestSpec>(
    () => DEFAULT_COLLECTIONS[0]?.requests[0] ?? createEmptyRequest()
  );
  const [response, setResponse] = useState<HttpResponseData | null>(null);
  const [httpError, setHttpError] = useState<string | null>(null);
  const [httpLoading, setHttpLoading] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [license, setLicense] = useState<LicenseStatus>(FREE_LICENSE);
  const [proxyStat, setProxyStat] = useState<ProxyStatus>({
    running: false,
    port: 8899,
    capturedCount: 0,
  });
  const [proxyEntries, setProxyEntries] = useState<ProxyTrafficEntry[]>([]);
  const [mockStat, setMockStat] = useState<MockServerStatus>({
    running: false,
    port: 9099,
    rules: DEFAULT_MOCK_RULES,
  });
  const [toast, setToast] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<PinnedBaseline | null>(null);
  const [autoApplyExtractors, setAutoApplyExtractors] = useState(false);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlistenProxy: (() => void) | null = null;
    let unlistenMock: (() => void) | null = null;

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
        const [info, cfg, snap, lic, pStat, mStat, hist] = await Promise.all([
          api.getAppInfo(),
          api.getSettings(),
          api.initWorkspace(),
          api.getLicenseStatus(),
          api.proxyStatus(),
          api.mockStatus(),
          api.listHistory(),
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
        const firstCol = snap.collections[0];
        if (firstCol) {
          setActiveCollectionId(firstCol.id);
          if (firstCol.requests[0]) setActiveRequest(firstCol.requests[0]);
        }
        const offProxy = await api.subscribeProxyEntries((entry) => proxyQueue.push(entry));
        const offMock = await api.subscribeMockHits((hit) => mockHitQueue.push(hit));
        if (disposed) {
          offProxy();
          offMock();
        } else {
          unlistenProxy = offProxy;
          unlistenMock = offMock;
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
    };
  }, [notify]);

  const activeProfile = useMemo(
    () =>
      environments.profiles.find((p) => p.id === environments.activeId) ??
      environments.profiles[0] ??
      null,
    [environments]
  );

  const activeEnvVars = useMemo(() => activeProfile?.variables ?? [], [activeProfile]);
  const activeEnvName = activeProfile?.name ?? "Default";

  const resetActiveFromCollections = (nextCols: CollectionFile[], cfg: AppSettings) => {
    const firstCol = nextCols[0];
    setActiveCollectionId(firstCol?.id ?? "");
    setActiveRequest(firstCol?.requests[0] ?? createEmptyRequest(dictRef.current.newRequest, cfg));
    setResponse(null);
    setHttpError(null);
    setBaseline(null);
  };

  const applyExtractedVars = async (extracted: ExtractedVarResult[]) => {
    const matched = extracted.filter((e) => e.matched && e.value !== null && e.targetVar.trim());
    if (!activeProfile || matched.length === 0) return;
    const nextEnvs = mergeExtractedIntoEnvironments(environments, activeProfile.id, matched);
    const saved = await api.saveEnvironments(nextEnvs);
    setEnvironments(saved);
    notify(
      fmt(dictRef.current.toastAppliedExtracted, {
        count: matched.length,
        env: activeProfile.name,
      })
    );
  };

  const refreshEnvironments = async () => {
    setEnvironments(await api.loadEnvironments());
  };

  const pinBaseline = (formattedBody: string) => {
    if (!response) return;
    setBaseline({
      bodyFormatted: formattedBody,
      status: response.status,
      statusText: response.statusText,
      finalUrl: response.finalUrl,
      envName: activeEnvName,
      pinnedAt: formatTimeLocale(Date.now(), localeRef.current),
    });
  };

  const sendHttp = async () => {
    setHttpLoading(true);
    setHttpError(null);
    try {
      const effectiveReq: HttpRequestSpec = {
        ...activeRequest,
        timeoutMs: settings.defaultTimeoutMs,
        followRedirects: settings.followRedirects,
      };
      const res = await api.sendHttpRequest(effectiveReq, activeEnvVars);
      setResponse(res);
      setHistory(await api.listHistory());
      if (autoApplyExtractors && res.extractedVars && res.extractedVars.length > 0) {
        await applyExtractedVars(res.extractedVars);
      }
    } catch (err) {
      setHttpError(api.extractErrorMessage(err));
    } finally {
      setHttpLoading(false);
    }
  };

  const saveActiveRequest = async () => {
    const targetCol = collections.find((c) => c.id === activeCollectionId) ?? collections[0];
    if (!targetCol) return;
    const exists = targetCol.requests.some((r) => r.id === activeRequest.id);
    const updatedCol: CollectionFile = {
      ...targetCol,
      requests: exists
        ? targetCol.requests.map((r) => (r.id === activeRequest.id ? activeRequest : r))
        : [...targetCol.requests, activeRequest],
    };
    try {
      const saved = await api.saveCollection(updatedCol);
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      notify(fmt(dictRef.current.toastSavedFile, { file: saved.fileName }));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const createCollection = async (name: string) => {
    try {
      const created = await api.saveCollection({
        id: `col-${Date.now()}`,
        name,
        fileName: "",
        description: "",
        requests: [createEmptyRequest(dictRef.current.sampleRequestName, settings)],
      });
      setCollections((prev) => [...prev, created]);
      setActiveCollectionId(created.id);
      if (created.requests[0]) setActiveRequest(created.requests[0]);
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const createRequest = async (colId: string) => {
    const col = collections.find((c) => c.id === colId) ?? collections[0];
    if (!col) return;
    const prevCollections = collections;
    const prevColId = activeCollectionId;
    const prevRequest = activeRequest;
    const req = createEmptyRequest(dictRef.current.newRequest, settings);
    try {
      const saved = await api.saveCollection({ ...col, requests: [...col.requests, req] });
      setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
      setActiveCollectionId(saved.id);
      setActiveRequest(req);
      setMode("http");
    } catch (err) {
      setCollections(prevCollections);
      setActiveCollectionId(prevColId);
      setActiveRequest(prevRequest);
      notify(api.extractErrorMessage(err));
    }
  };

  const trashCollection = async (fileName: string) => {
    try {
      const target = collections.find((c) => c.fileName === fileName);
      await api.trashCollection(fileName);
      const remaining = collections.filter((c) => c.fileName !== fileName);
      setCollections(remaining);
      if (target && target.id === activeCollectionId) {
        resetActiveFromCollections(remaining, settings);
      }
      notify(fmt(dictRef.current.toastTrashedFile, { file: fileName }));
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const chooseWorkspace = async () => {
    const picked = await api.pickWorkspaceFolder();
    if (!picked) return;
    try {
      const snap = await api.initWorkspace(picked);
      setWorkspacePath(snap.workspacePath);
      setCollections(snap.collections);
      setEnvironments(snap.environments);
      resetActiveFromCollections(snap.collections, settings);
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const saveSettingsAndSync = async (next: AppSettings) => {
    const saved = normalizeAppSettings(await api.saveSettings(next));
    setSettings(saved);
    setActiveRequest((cur) => ({
      ...cur,
      timeoutMs: saved.defaultTimeoutMs,
      followRedirects: saved.followRedirects,
    }));
  };

  const replayProxyEntry = (entry: ProxyTrafficEntry) => {
    setActiveRequest(buildReplayRequestSpec(entry, dictRef.current.replayPrefix, settings));
    setMode("http");
  };

  return {
    mode, setMode, appInfo, settings, settingsLoaded, saveSettingsAndSync, workspacePath,
    collections, setCollections, environments, setEnvironments,
    activeEnvVars, activeEnvName, activeCollectionId, setActiveCollectionId,
    activeRequest, setActiveRequest, response, httpError, httpLoading,
    baseline, pinBaseline, clearBaseline: () => setBaseline(null),
    autoApplyExtractors, setAutoApplyExtractors, applyExtractedVars, refreshEnvironments,
    history, setHistory, license, setLicense, proxyStat, setProxyStat,
    proxyEntries, setProxyEntries, mockStat, setMockStat, toast, notify,
    sendHttp, saveActiveRequest, createCollection, createRequest,
    trashCollection, chooseWorkspace, replayProxyEntry,
  };
}
