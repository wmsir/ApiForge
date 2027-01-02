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
import type { WorkspacePlugin } from "../types/v030";
import type { FolderConfig } from "../types/v100";
import { runPostResponseScriptAsync, runPreRequestScriptAsync } from "../utils/asyncScriptRunner";
import { splitRequestPath } from "../utils/folderTree";
import { loadFolderConfigsMap } from "../utils/tabPersistence";
import { mergeGlobalsWithProfileVars, redactSecrets } from "../utils/interpolation";
import {
  canAutoRefreshOn401,
  executeOAuth2AutoRefresh,
  loadOAuth2AutoRefresh,
  shouldProactivelyRefresh,
} from "../utils/oauth2AutoRefresh";
import { executePluginsAfterResponse, executePluginsBeforeRequest } from "../utils/pluginEngine";
import { evaluatePluginWidgets } from "../utils/pluginRegistry";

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
  plugins?: WorkspacePlugin[];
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
    const activeCol = p.collections.find((c) => c.id === p.activeCollectionId) ?? null;
    const folderSegs = splitRequestPath(req.name).folders;
    const folderChain: FolderConfig[] = [];
    const mergedFolderMap = activeCol ? { ...loadFolderConfigsMap(activeCol.id), ...(activeCol.folderConfigs ?? {}) } : {};
    if (folderSegs.length > 0) {
      let acc = "";
      for (const seg of folderSegs) {
        acc = acc ? `${acc}/${seg}` : seg;
        const cfg = mergedFolderMap[acc] ?? mergedFolderMap[acc.replace(/\//g, " / ")];
        if (cfg) folderChain.push(cfg);
      }
    }
    const mergedPreScript = [...folderChain.map((f) => f.preRequestScript?.trim() || ""), req.preRequestScript?.trim() || ""].filter(Boolean).join("\n");
    const mergedPostScript = [...folderChain.map((f) => f.postResponseScript?.trim() || ""), req.postResponseScript?.trim() || ""].filter(Boolean).join("\n");
    const inheritedHeaders = [...(activeCol?.headers ?? []), ...folderChain.flatMap((f) => f.headers ?? [])];
    const inheritedAuth = [...folderChain].reverse().find((f) => f.auth && f.auth.type !== "inherit" && f.auth.type !== "none")?.auth ?? activeCol?.auth ?? null;

    const preOutcome = await runPreRequestScriptAsync(
      mergedPreScript,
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
    const pluginPreLogs: HttpResponseData["scriptLogs"] = [];
    const autoCfg = loadOAuth2AutoRefresh(p.activeCollectionId) ?? loadOAuth2AutoRefresh("default");
    const autoKey = loadOAuth2AutoRefresh(p.activeCollectionId) ? p.activeCollectionId : "default";
    let refreshedInThisCall = false;

    const applyRefreshedToken = async (
      reqSpec: HttpRequestSpec,
      token: string,
      envVarName: string
    ): Promise<HttpRequestSpec> => {
      if (envVarName) {
        await p.applyScriptMutations([{ key: envVarName, value: token }], []);
        const eIdx = mergedEnvVars.findIndex((v) => v.key === envVarName);
        if (eIdx >= 0) mergedEnvVars[eIdx] = { ...mergedEnvVars[eIdx]!, value: token, enabled: true };
        else mergedEnvVars.push({ key: envVarName, value: token, secret: true, enabled: true });
      }
      return reqSpec.auth.type === "bearer"
        ? { ...reqSpec, auth: { type: "bearer", token } }
        : reqSpec;
    };

    try {
      let effectiveReq: HttpRequestSpec = {
        ...preOutcome.request,
        timeoutMs: req.timeoutMs > 0 ? req.timeoutMs : p.settings.defaultTimeoutMs,
        followRedirects: req.followRedirects ?? p.settings.followRedirects,
        verifyTls: req.verifyTls ?? true,
        useCookieJar: req.useCookieJar ?? true,
      };
      if (autoCfg && shouldProactivelyRefresh(autoCfg)) {
        try {
          const refreshed = await executeOAuth2AutoRefresh(autoKey, autoCfg, mergedEnvVars);
          refreshedInThisCall = true;
          effectiveReq = await applyRefreshedToken(effectiveReq, refreshed.accessToken, autoCfg.envVarName);
          pluginPreLogs.push({ level: "info", phase: "pre", message: "[OAuth2] Proactively refreshed expiring access token" });
        } catch (refreshErr) {
          pluginPreLogs.push({ level: "warn", phase: "pre", message: `[OAuth2] Auto-refresh skipped: ${api.extractErrorMessage(refreshErr)}` });
        }
      }
      const pluginBefore = executePluginsBeforeRequest(p.plugins ?? [], effectiveReq, mergedEnvVars);
      effectiveReq = pluginBefore.request;
      for (const msg of pluginBefore.logs) pluginPreLogs.push({ level: "info", phase: "pre", message: msg });
      for (const msg of pluginBefore.errors) pluginPreLogs.push({ level: "error", phase: "pre", message: msg });

      let res = await api.sendHttpRequest(
        effectiveReq,
        mergedEnvVars,
        inheritedAuth,
        inheritedHeaders.length > 0 ? inheritedHeaders : null,
        requestId
      );
      if (sendSeqRef.current[targetTabId] !== seq) return;

      if (res.status === 401 && !refreshedInThisCall && autoCfg && canAutoRefreshOn401(autoCfg)) {
        try {
          const refreshed = await executeOAuth2AutoRefresh(autoKey, autoCfg, mergedEnvVars);
          effectiveReq = await applyRefreshedToken(effectiveReq, refreshed.accessToken, autoCfg.envVarName);
          pluginPreLogs.push({ level: "info", phase: "post", message: "[OAuth2] HTTP 401 detected — refreshed token and retried request" });
          res = await api.sendHttpRequest(
            effectiveReq,
            mergedEnvVars,
            inheritedAuth,
            inheritedHeaders.length > 0 ? inheritedHeaders : null,
            `${requestId}-retry`
          );
          if (sendSeqRef.current[targetTabId] !== seq) return;
        } catch (refreshErr) {
          pluginPreLogs.push({ level: "warn", phase: "post", message: `[OAuth2] 401 refresh failed: ${api.extractErrorMessage(refreshErr)}` });
        }
      }

      const pluginAfter = executePluginsAfterResponse(p.plugins ?? [], effectiveReq, res, mergedEnvVars);
      for (const msg of pluginAfter.logs) pluginPreLogs.push({ level: "info", phase: "post", message: msg });
      for (const msg of pluginAfter.errors) pluginPreLogs.push({ level: "error", phase: "post", message: msg });

      const postOutcome = await runPostResponseScriptAsync(
        mergedPostScript,
        effectiveReq,
        res,
        updatedProfile,
        updatedGlobals
      );
      if (sendSeqRef.current[targetTabId] !== seq) return;
      if (postOutcome.envUpdates.length > 0 || postOutcome.globalUpdates.length > 0) {
        await p.applyScriptMutations(postOutcome.envUpdates, postOutcome.globalUpdates);
      }
      const pluginWidgets = evaluatePluginWidgets(p.plugins ?? [], effectiveReq, res, mergedEnvVars);
      const allLogs = [...preOutcome.logs, ...pluginPreLogs, ...postOutcome.logs];
      const enriched: HttpResponseData = {
        ...res,
        scriptTests: postOutcome.tests,
        scriptLogs: allLogs,
        pluginWidgets,
        visualizer: postOutcome.visualizer ?? null,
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
