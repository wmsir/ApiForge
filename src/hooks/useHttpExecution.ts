import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { I18nDict } from "../i18n";
import * as api from "../services/tauriBridge";
import type {
  AppSettings,
  CollectionFile,
  ConsoleLogEntry,
  EnvVariable,
  ExtractedVarResult,
  HistoryEntry,
  HttpRequestSpec,
  HttpResponseData,
} from "../types/api";
import { runPostResponseScriptAsync, runPreRequestScriptAsync } from "../utils/asyncScriptRunner";
import { mergeGlobalsWithProfileVars, redactSecrets } from "../utils/interpolation";

interface HttpExecutionParams {
  dictRef: MutableRefObject<I18nDict>;
  activeTabId: string;
  activeCollectionId: string;
  activeRequest: HttpRequestSpec;
  profileEnvVars: EnvVariable[];
  globalVars: EnvVariable[];
  response: HttpResponseData | null;
  settings: AppSettings;
  collections: CollectionFile[];
  autoApplyExtractors: boolean;
  setTabResult: (tabId: string, response: HttpResponseData | null, error: string | null) => void;
  setHistory: Dispatch<SetStateAction<HistoryEntry[]>>;
  setCookieCount: Dispatch<SetStateAction<number>>;
  applyExtractedVars: (extracted: ExtractedVarResult[]) => Promise<void>;
  applyScriptMutations: (
    envUpdates: { key: string; value: string | null }[],
    globalUpdates: { key: string; value: string | null }[]
  ) => Promise<void>;
  onConsoleLog: (entry: ConsoleLogEntry) => void;
  notify: (msg: string) => void;
}

export function useHttpExecution(p: HttpExecutionParams) {
  const [loadingTabIds, setLoadingTabIds] = useState<Record<string, boolean>>({});
  const [loadingStartedAtMap, setLoadingStartedAtMap] = useState<Record<string, number>>({});

  const loadingRef = useRef<Record<string, boolean>>({});
  const sendSeqRef = useRef<Record<string, number>>({});
  const activeReqIdRef = useRef<Record<string, string>>({});

  const clearLoadingForTab = useCallback((tabId: string) => {
    delete loadingRef.current[tabId];
    delete activeReqIdRef.current[tabId];
    setLoadingTabIds((prev) => {
      if (!(tabId in prev)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
    setLoadingStartedAtMap((prev) => {
      if (!(tabId in prev)) return prev;
      const next = { ...prev };
      delete next[tabId];
      return next;
    });
  }, []);

  const sendHttp = async () => {
    const targetTabId = p.activeTabId;
    if (loadingRef.current[targetTabId]) return;
    const req = p.activeRequest;
    const seq = (sendSeqRef.current[targetTabId] ?? 0) + 1;
    const requestId = `http-${targetTabId}-${Date.now()}-${seq}`;
    sendSeqRef.current[targetTabId] = seq;
    loadingRef.current[targetTabId] = true;
    activeReqIdRef.current[targetTabId] = requestId;
    setLoadingTabIds((prev) => ({ ...prev, [targetTabId]: true }));
    setLoadingStartedAtMap((prev) => ({ ...prev, [targetTabId]: Date.now() }));
    p.setTabResult(targetTabId, p.response, null);

    const startedAt = Date.now();
    const preOutcome = await runPreRequestScriptAsync(
      req.preRequestScript ?? "",
      req,
      p.profileEnvVars,
      p.globalVars
    );
    if (sendSeqRef.current[targetTabId] !== seq) return;
    if (preOutcome.envUpdates.length > 0 || preOutcome.globalUpdates.length > 0) {
      await p.applyScriptMutations(preOutcome.envUpdates, preOutcome.globalUpdates);
    }

    const updatedGlobals = [...p.globalVars];
    for (const u of preOutcome.globalUpdates) {
      const idx = updatedGlobals.findIndex((g) => g.key === u.key);
      if (u.value === null) { if (idx >= 0) updatedGlobals.splice(idx, 1); }
      else if (idx >= 0) updatedGlobals[idx] = { ...updatedGlobals[idx]!, value: u.value, enabled: true };
      else updatedGlobals.push({ key: u.key, value: u.value, secret: false, enabled: true });
    }
    const updatedProfile = [...p.profileEnvVars];
    for (const u of preOutcome.envUpdates) {
      const idx = updatedProfile.findIndex((v) => v.key === u.key);
      if (u.value === null) { if (idx >= 0) updatedProfile.splice(idx, 1); }
      else if (idx >= 0) updatedProfile[idx] = { ...updatedProfile[idx]!, value: u.value, enabled: true };
      else updatedProfile.push({ key: u.key, value: u.value, secret: false, enabled: true });
    }
    const mergedEnvVars = mergeGlobalsWithProfileVars(updatedGlobals, updatedProfile);

    try {
      const effectiveReq: HttpRequestSpec = {
        ...preOutcome.request,
        timeoutMs: req.timeoutMs > 0 ? req.timeoutMs : p.settings.defaultTimeoutMs,
        followRedirects: req.followRedirects ?? p.settings.followRedirects,
        verifyTls: req.verifyTls ?? true,
        useCookieJar: req.useCookieJar ?? true,
      };
      const activeCol = p.collections.find((c) => c.id === p.activeCollectionId) ?? null;
      const res = await api.sendHttpRequest(
        effectiveReq,
        mergedEnvVars,
        activeCol?.auth ?? null,
        activeCol?.headers ?? null,
        requestId
      );
      if (sendSeqRef.current[targetTabId] !== seq) return;

      const postOutcome = await runPostResponseScriptAsync(
        req.postResponseScript ?? "",
        effectiveReq,
        res,
        updatedProfile,
        updatedGlobals
      );
      if (sendSeqRef.current[targetTabId] !== seq) return;
      if (postOutcome.envUpdates.length > 0 || postOutcome.globalUpdates.length > 0) {
        await p.applyScriptMutations(postOutcome.envUpdates, postOutcome.globalUpdates);
      }
      const allLogs = [...preOutcome.logs, ...postOutcome.logs];
      const enriched: HttpResponseData = {
        ...res,
        scriptTests: postOutcome.tests,
        scriptLogs: allLogs,
      };
      p.setTabResult(targetTabId, enriched, null);
      p.onConsoleLog({
        id: requestId,
        timestampMs: startedAt,
        method: res.sentMethod || effectiveReq.method,
        url: redactSecrets(effectiveReq.url, mergedEnvVars),
        finalUrl: redactSecrets(res.finalUrl, mergedEnvVars),
        status: res.status,
        statusText: res.statusText,
        durationMs: res.durationMs,
        sizeBytes: res.sizeBytes,
        redirected: res.redirected,
        sentHeaders: res.sentHeaders ?? [],
        responseHeaders: res.headers,
        responsePreview: redactSecrets(res.body.slice(0, 2000), mergedEnvVars),
        scriptLogs: allLogs,
        scriptTests: postOutcome.tests,
        error: postOutcome.error ?? preOutcome.error,
      });

      const [hist, cookies] = await Promise.all([
        api.listHistory(),
        api.listCookies().catch(() => null),
      ]);
      p.setHistory(hist);
      if (cookies) p.setCookieCount(cookies.length);
      if (p.autoApplyExtractors && res.extractedVars && res.extractedVars.length > 0) {
        await p.applyExtractedVars(res.extractedVars);
      }
    } catch (err) {
      if (sendSeqRef.current[targetTabId] === seq) {
        const msg = api.extractErrorMessage(err);
        p.setTabResult(targetTabId, null, msg);
        p.onConsoleLog({
          id: requestId,
          timestampMs: startedAt,
          method: preOutcome.request.method,
          url: redactSecrets(preOutcome.request.url, mergedEnvVars),
          finalUrl: redactSecrets(preOutcome.request.url, mergedEnvVars),
          status: null,
          statusText: "",
          durationMs: Math.max(1, Date.now() - startedAt),
          sizeBytes: 0,
          sentHeaders: [],
          responseHeaders: [],
          responsePreview: "",
          scriptLogs: preOutcome.logs,
          scriptTests: [],
          error: msg,
        });
      }
    } finally {
      if (sendSeqRef.current[targetTabId] === seq) {
        clearLoadingForTab(targetTabId);
      }
    }
  };

  const cancelHttp = () => {
    const targetTabId = p.activeTabId;
    if (!loadingRef.current[targetTabId]) return;
    const reqId = activeReqIdRef.current[targetTabId];
    sendSeqRef.current[targetTabId] = (sendSeqRef.current[targetTabId] ?? 0) + 1;
    clearLoadingForTab(targetTabId);
    if (reqId) {
      void api.cancelHttpRequest(reqId).catch(() => undefined);
    }
    p.notify(p.dictRef.current.requestCancelled);
  };

  return {
    httpLoading: Boolean(loadingTabIds[p.activeTabId]),
    httpLoadingStartedAt: loadingStartedAtMap[p.activeTabId] ?? null,
    sendHttp,
    cancelHttp,
  };
}
