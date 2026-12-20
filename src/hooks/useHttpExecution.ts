import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { I18nDict } from "../i18n";
import * as api from "../services/tauriBridge";
import type {
  AppSettings,
  CollectionFile,
  EnvVariable,
  ExtractedVarResult,
  HistoryEntry,
  HttpRequestSpec,
  HttpResponseData,
} from "../types/api";

interface HttpExecutionParams {
  dictRef: MutableRefObject<I18nDict>;
  activeTabId: string;
  activeCollectionId: string;
  activeRequest: HttpRequestSpec;
  activeEnvVars: EnvVariable[];
  response: HttpResponseData | null;
  settings: AppSettings;
  collections: CollectionFile[];
  autoApplyExtractors: boolean;
  setTabResult: (tabId: string, response: HttpResponseData | null, error: string | null) => void;
  setHistory: Dispatch<SetStateAction<HistoryEntry[]>>;
  setCookieCount: Dispatch<SetStateAction<number>>;
  applyExtractedVars: (extracted: ExtractedVarResult[]) => Promise<void>;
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

    try {
      const effectiveReq: HttpRequestSpec = {
        ...req,
        timeoutMs: req.timeoutMs > 0 ? req.timeoutMs : p.settings.defaultTimeoutMs,
        followRedirects: req.followRedirects ?? p.settings.followRedirects,
        verifyTls: req.verifyTls ?? true,
        useCookieJar: req.useCookieJar ?? true,
      };
      const activeCol = p.collections.find((c) => c.id === p.activeCollectionId) ?? null;
      const res = await api.sendHttpRequest(
        effectiveReq,
        p.activeEnvVars,
        activeCol?.auth ?? null,
        activeCol?.headers ?? null,
        requestId
      );
      if (sendSeqRef.current[targetTabId] !== seq) return;
      p.setTabResult(targetTabId, res, null);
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
        p.setTabResult(targetTabId, null, api.extractErrorMessage(err));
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
