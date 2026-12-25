import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../services/tauriBridge";
import { deleteWorkspaceAsset, listWorkspaceAssets, saveWorkspaceAsset } from "../services/v028Bridge";
import { sendMonitorEmailAlert } from "../services/v030Bridge";
import type { CollectionFile, EnvVariable } from "../types/api";
import type { MonitorRunRecord, WorkspaceAssetKind } from "../types/v028";
import type { MonitorScheduleV3 } from "../types/v030";
import { dispatchMonitorWebhook } from "../utils/monitorAlerts";
import { runScriptedCollection } from "../utils/scriptedRunner";

const LEGACY_STORAGE_KEY = "apiforge.monitors.v1";
const MONITORS_ASSET_KIND = "monitors" as unknown as WorkspaceAssetKind;
const MAX_HISTORY_RECORDS = 20;
const TICK_INTERVAL_MS = 5000;

export interface UseMonitorSchedulerParams {
  collections: CollectionFile[];
  envVariables: EnvVariable[];
  globalVars: EnvVariable[];
  onNotify: (msg: string) => void;
}

export interface UseMonitorSchedulerResult {
  monitors: MonitorScheduleV3[];
  runningIds: Set<string>;
  saveMonitor: (monitor: MonitorScheduleV3) => Promise<void>;
  deleteMonitor: (monitorId: string) => Promise<void>;
  runMonitorNow: (monitorId: string) => Promise<void>;
}

function readLegacyMonitors(): MonitorScheduleV3[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(LEGACY_STORAGE_KEY) : null;
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as MonitorScheduleV3[]) : [];
  } catch { return []; }
}

function writeLegacyMonitors(list: MonitorScheduleV3[]): void {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

function clearLegacyMonitors(): void {
  try { if (typeof localStorage !== "undefined") localStorage.removeItem(LEGACY_STORAGE_KEY); } catch { /* ignore */ }
}

function countConsecutiveFailures(history: MonitorRunRecord[]): number {
  let count = 0;
  for (const entry of history) {
    if (entry.passed) break;
    count += 1;
  }
  return count;
}

export function useMonitorScheduler({
  collections,
  envVariables,
  globalVars,
  onNotify,
}: UseMonitorSchedulerParams): UseMonitorSchedulerResult {
  const [monitors, setMonitors] = useState<MonitorScheduleV3[]>([]);
  const [runningIds, setRunningIds] = useState<Set<string>>(() => new Set());

  const stateRef = useRef({ monitors, collections, envVariables, globalVars, onNotify });
  stateRef.current = { monitors, collections, envVariables, globalVars, onNotify };
  const inFlightRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const workspaceReadyRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const legacy = readLegacyMonitors();
      try {
        const stored = await listWorkspaceAssets<MonitorScheduleV3>(MONITORS_ASSET_KIND);
        workspaceReadyRef.current = true;
        const merged = [...stored];
        if (legacy.length > 0) {
          const existingIds = new Set(stored.map((m) => m.id));
          let migratedAll = true;
          for (const item of legacy) {
            if (!item.id || existingIds.has(item.id)) continue;
            try {
              await saveWorkspaceAsset(MONITORS_ASSET_KIND, item.id, item);
              merged.push(item);
              existingIds.add(item.id);
            } catch { migratedAll = false; }
          }
          if (migratedAll) clearLegacyMonitors();
        }
        if (active) setMonitors(merged);
      } catch {
        workspaceReadyRef.current = false;
        if (active) setMonitors(legacy);
      }
    })();
    return () => { active = false; };
  }, []);

  const persistMonitor = useCallback(async (monitor: MonitorScheduleV3, nextList: MonitorScheduleV3[]) => {
    if (workspaceReadyRef.current) {
      try {
        await saveWorkspaceAsset(MONITORS_ASSET_KIND, monitor.id, monitor);
        return;
      } catch { workspaceReadyRef.current = false; }
    }
    writeLegacyMonitors(nextList);
  }, []);

  const saveMonitor = useCallback(async (monitor: MonitorScheduleV3) => {
    const prev = stateRef.current.monitors;
    const nextList = prev.some((m) => m.id === monitor.id)
      ? prev.map((m) => (m.id === monitor.id ? monitor : m))
      : [monitor, ...prev];
    if (mountedRef.current) setMonitors(nextList);
    await persistMonitor(monitor, nextList);
  }, [persistMonitor]);

  const deleteMonitor = useCallback(async (monitorId: string) => {
    const nextList = stateRef.current.monitors.filter((m) => m.id !== monitorId);
    if (mountedRef.current) setMonitors(nextList);
    if (workspaceReadyRef.current) {
      try {
        await deleteWorkspaceAsset(MONITORS_ASSET_KIND, monitorId);
        return;
      } catch { workspaceReadyRef.current = false; }
    }
    writeLegacyMonitors(nextList);
  }, []);

  const runMonitorNow = useCallback(async (monitorId: string) => {
    if (inFlightRef.current.has(monitorId)) return;
    const snap = stateRef.current;
    const mon = snap.monitors.find((m) => m.id === monitorId);
    const col = mon ? snap.collections.find((c) => c.id === mon.collectionId) : undefined;
    if (!mon || !col || col.requests.length === 0) return;

    inFlightRef.current.add(monitorId);
    if (mountedRef.current) setRunningIds(new Set(inFlightRef.current));
    const now = Date.now();
    let record: MonitorRunRecord;

    try {
      const hasScripts = col.requests.some((r) => Boolean(r.preRequestScript?.trim() || r.postResponseScript?.trim()));
      const base = {
        collectionId: col.id, collectionName: col.name, requests: col.requests,
        selectedRequestIds: col.requests.map((r) => r.id), envVariables: snap.envVariables,
        delayMs: 0, stopOnFailure: false, collectionAuth: col.auth ?? null, collectionHeaders: col.headers ?? null,
      };
      const report = hasScripts
        ? await runScriptedCollection({ ...base, globalVars: snap.globalVars, isCancelled: () => !mountedRef.current, onProgress: () => undefined })
        : await api.runCollection({ ...base, persistExtractedVars: false });
      const fail = report.steps.find((s) => !s.passed);
      record = {
        id: `run-${now}`, timestampMs: now, passed: report.failedSteps === 0,
        passedCount: report.passedSteps, totalCount: report.totalSteps,
        avgDurationMs: Math.round(report.totalDurationMs / Math.max(1, report.executedSteps)),
        errorSummary: fail ? fail.error || `${fail.requestName} (${fail.status ?? "ERR"})` : undefined,
      };
    } catch (err) {
      record = {
        id: `run-${now}`, timestampMs: now, passed: false, passedCount: 0,
        totalCount: col.requests.length, avgDurationMs: 0, errorSummary: api.extractErrorMessage(err),
      };
    } finally {
      inFlightRef.current.delete(monitorId);
      if (mountedRef.current) setRunningIds(new Set(inFlightRef.current));
    }

    if (!mountedRef.current) return;
    const latestMon = stateRef.current.monitors.find((m) => m.id === monitorId) ?? mon;
    const nextHistory = [record, ...latestMon.history].slice(0, MAX_HISTORY_RECORDS);
    const updatedMon: MonitorScheduleV3 = { ...latestMon, lastRunAt: now, history: nextHistory };
    const nextList = stateRef.current.monitors.map((m) => (m.id === monitorId ? updatedMon : m));
    setMonitors(nextList);
    await persistMonitor(updatedMon, nextList);

    if (!record.passed) {
      stateRef.current.onNotify(`Monitor failed: ${updatedMon.name}`);
      const consecutive = countConsecutiveFailures(nextHistory);
      const threshold = Math.max(1, updatedMon.alertThreshold || 1);
      if (consecutive >= threshold) {
        const failedCount = Math.max(1, record.totalCount - record.passedCount);
        const summary = record.errorSummary ?? "Monitor assertions failed";
        const webhookUrl = updatedMon.webhookUrl?.trim();
        if (webhookUrl) {
          try {
            await dispatchMonitorWebhook(webhookUrl, updatedMon.name, col.name, failedCount, record.totalCount, summary);
          } catch (err) {
            stateRef.current.onNotify(`Webhook alert failed: ${api.extractErrorMessage(err)}`);
          }
        }
        const smtp = updatedMon.smtp;
        if (smtp?.enabled && smtp.host.trim() && smtp.from.trim() && smtp.to.trim()) {
          try {
            await sendMonitorEmailAlert({
              host: smtp.host.trim(), port: smtp.port, tlsMode: smtp.tlsMode, verifyTls: smtp.verifyTls,
              username: smtp.username, password: smtp.password, from: smtp.from.trim(), to: smtp.to.trim(),
              subject: `[ApiForge Alert] ${updatedMon.name} failed (${failedCount}/${record.totalCount})`,
              body: `Monitor: ${updatedMon.name}\nCollection: ${col.name}\nFailed: ${failedCount}/${record.totalCount}\nError: ${summary}\nTime: ${new Date(now).toISOString()}`,
            });
          } catch (err) {
            stateRef.current.onNotify(`SMTP alert failed: ${api.extractErrorMessage(err)}`);
          }
        }
      }
    }
  }, [persistMonitor]);

  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      for (const m of stateRef.current.monitors) {
        if (m.enabled && !inFlightRef.current.has(m.id) && now - (m.lastRunAt ?? 0) >= Math.max(5, m.intervalSec) * 1000) {
          void runMonitorNow(m.id);
        }
      }
    }, TICK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [runMonitorNow]);

  return { monitors, runningIds, saveMonitor, deleteMonitor, runMonitorNow };
}
