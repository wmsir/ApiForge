import { useEffect, useMemo, useState } from "react";
import {
  createEmptyRequest,
  DEFAULT_COLLECTIONS,
  DEFAULT_ENVIRONMENTS,
  DEFAULT_MOCK_RULES,
  DEFAULT_SETTINGS,
} from "../data/defaults";
import * as api from "../services/tauriBridge";
import type {
  AppInfo,
  AppSettings,
  CollectionFile,
  EnvironmentsFile,
  HistoryEntry,
  HttpRequestSpec,
  HttpResponseData,
  LicenseStatus,
  MockServerStatus,
  ProxyStatus,
  ProxyTrafficEntry,
  WorkbenchMode,
} from "../types/api";

export function useWorkbenchState() {
  const [mode, setMode] = useState<WorkbenchMode>("http");
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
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
  const [license, setLicense] = useState<LicenseStatus>({
    state: "free",
    edition: null,
    licenseId: null,
    issuedAt: null,
    expiresAt: null,
    seats: null,
    devKeyBuild: true,
  });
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

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  };

  useEffect(() => {
    let unlistenProxy: (() => void) | null = null;
    let unlistenMock: (() => void) | null = null;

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
        setAppInfo(info);
        setSettings(cfg);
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
        unlistenProxy = await api.subscribeProxyEntries((entry) => {
          setProxyEntries((prev) => [entry, ...prev].slice(0, 500));
          setProxyStat((s) => ({ ...s, capturedCount: s.capturedCount + 1 }));
        });
        unlistenMock = await api.subscribeMockHits(({ ruleId, hitCount }) => {
          setMockStat((s) => ({
            ...s,
            rules: s.rules.map((r) => (r.id === ruleId ? { ...r, hitCount } : r)),
          }));
        });
      } catch (err) {
        notify(api.extractErrorMessage(err));
      }
    };
    void boot();
    return () => {
      unlistenProxy?.();
      unlistenMock?.();
    };
  }, []);

  const activeEnvVars = useMemo(() => {
    const profile =
      environments.profiles.find((p) => p.id === environments.activeId) ??
      environments.profiles[0];
    return profile?.variables ?? [];
  }, [environments]);

  const sendHttp = async () => {
    setHttpLoading(true);
    setHttpError(null);
    try {
      const res = await api.sendHttpRequest(activeRequest, activeEnvVars);
      setResponse(res);
      setHistory(await api.listHistory());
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
      notify(`Saved ${saved.fileName}`);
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
        requests: [createEmptyRequest("Sample Request")],
      });
      setCollections((prev) => [...prev, created]);
      setActiveCollectionId(created.id);
      if (created.requests[0]) setActiveRequest(created.requests[0]);
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const createRequest = async (colId: string) => {
    const col = collections.find((c) => c.id === colId);
    if (!col) return;
    const req = createEmptyRequest();
    const saved = await api.saveCollection({ ...col, requests: [...col.requests, req] });
    setCollections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)));
    setActiveCollectionId(saved.id);
    setActiveRequest(req);
    setMode("http");
  };

  const trashCollection = async (fileName: string) => {
    try {
      await api.trashCollection(fileName);
      setCollections((prev) => prev.filter((c) => c.fileName !== fileName));
      notify(`Moved ${fileName} to OS Trash`);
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
    } catch (err) {
      notify(api.extractErrorMessage(err));
    }
  };

  const replayProxyEntry = (entry: ProxyTrafficEntry) => {
    setActiveRequest({
      id: `replay-${Date.now()}`,
      name: `Replay ${entry.method}`,
      method: entry.method,
      url: entry.url,
      params: [],
      headers: entry.requestHeaders.filter((h) => h.value !== "[REDACTED]"),
      auth: { type: "none" },
      body: entry.requestBodyPreview
        ? { mode: "raw", content: entry.requestBodyPreview, content_type: "application/json" }
        : { mode: "none" },
      assertions: [],
      timeoutMs: settings.defaultTimeoutMs,
      followRedirects: settings.followRedirects,
    });
    setMode("http");
  };

  return {
    mode,
    setMode,
    appInfo,
    settings,
    setSettings,
    workspacePath,
    collections,
    setCollections,
    environments,
    setEnvironments,
    activeEnvVars,
    activeCollectionId,
    setActiveCollectionId,
    activeRequest,
    setActiveRequest,
    response,
    httpError,
    httpLoading,
    history,
    setHistory,
    license,
    setLicense,
    proxyStat,
    setProxyStat,
    proxyEntries,
    setProxyEntries,
    mockStat,
    setMockStat,
    toast,
    notify,
    sendHttp,
    saveActiveRequest,
    createCollection,
    createRequest,
    trashCollection,
    chooseWorkspace,
    replayProxyEntry,
  };
}
