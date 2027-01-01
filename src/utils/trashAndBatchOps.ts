import type { AuthConfig, HttpRequestSpec, KeyValueItem } from "../types/api";
import type {
  BatchMutationSpec, RunHistoryPoint, RunTrendStats, TrashedItem, TrashedItemKind,
} from "../types/v080";

export const TRASH_STORAGE_KEY = "apiforge.trash.v1";
export const RUN_HISTORY_STORAGE_KEY = "apiforge.runHistory.v1";
export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const MAX_TRASH_ITEMS = 200;
const MAX_HISTORY_ITEMS = 120;

let memoryTrash: TrashedItem[] = [];
let memoryHistory: RunHistoryPoint[] = [];

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null ? localStorage : null;
  } catch {
    return null;
  }
}

function isTrashKind(val: unknown): val is TrashedItemKind {
  return val === "collection" || val === "request" || val === "folder";
}

function isTrashedItem(val: unknown): val is TrashedItem {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.id === "string" && isTrashKind(r.kind) && typeof r.name === "string" &&
    typeof r.deletedAtMs === "number" && typeof r.expiresAtMs === "number"
  );
}

function saveTrashList(items: TrashedItem[]): void {
  const capped = items.slice(0, MAX_TRASH_ITEMS);
  const storage = getStorage();
  if (storage) {
    try { storage.setItem(TRASH_STORAGE_KEY, JSON.stringify(capped)); return; } catch { /* fallback */ }
  }
  memoryTrash = [...capped];
}

export function loadTrashItems(nowMs = Date.now()): TrashedItem[] {
  const storage = getStorage();
  let rawItems: TrashedItem[] = [];
  if (storage) {
    try {
      const raw = storage.getItem(TRASH_STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) rawItems = parsed.filter(isTrashedItem);
      }
    } catch { rawItems = []; }
  } else {
    rawItems = [...memoryTrash];
  }

  const valid = rawItems
    .filter((item) => item.expiresAtMs > nowMs && nowMs - item.deletedAtMs < TRASH_RETENTION_MS)
    .sort((a, b) => b.deletedAtMs - a.deletedAtMs);
  if (valid.length !== rawItems.length) saveTrashList(valid);
  return valid;
}

export type PushTrashInput = Omit<TrashedItem, "id" | "deletedAtMs" | "expiresAtMs"> & {
  id?: string;
  deletedAtMs?: number;
  expiresAtMs?: number;
};

export function pushTrashItem(input: PushTrashInput): TrashedItem {
  const now = input.deletedAtMs ?? Date.now();
  const item: TrashedItem = {
    ...input,
    id: input.id?.trim() || `trash-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    deletedAtMs: now,
    expiresAtMs: input.expiresAtMs ?? now + TRASH_RETENTION_MS,
  };
  const existing = loadTrashItems(now).filter((x) => x.id !== item.id);
  saveTrashList([item, ...existing].slice(0, MAX_TRASH_ITEMS));
  return item;
}

export function restoreTrashItem(id: string, nowMs = Date.now()): TrashedItem | null {
  const list = loadTrashItems(nowMs);
  const idx = list.findIndex((x) => x.id === id);
  if (idx < 0) return null;
  const restored = list[idx] ?? null;
  saveTrashList([...list.slice(0, idx), ...list.slice(idx + 1)]);
  return restored;
}

export function deleteTrashItem(id: string, nowMs = Date.now()): boolean {
  const list = loadTrashItems(nowMs);
  const next = list.filter((x) => x.id !== id);
  if (next.length === list.length) return false;
  saveTrashList(next);
  return true;
}

export function emptyTrash(): void {
  saveTrashList([]);
}

function defaultAuthForType(authType: AuthConfig["type"]): AuthConfig {
  switch (authType) {
    case "none": return { type: "none" };
    case "inherit": return { type: "inherit" };
    case "bearer": return { type: "bearer", token: "" };
    case "basic": return { type: "basic", username: "", password: "" };
    case "api_key": return { type: "api_key", key: "X-API-Key", value: "", in_location: "header" };
    case "aws_sigv4":
      return { type: "aws_sigv4", access_key: "", secret_key: "", region: "us-east-1", service: "execute-api", session_token: "" };
    case "jwt_bearer":
      return { type: "jwt_bearer", secret: "", algorithm: "HS256", payload: "{}", header_prefix: "Bearer", in_location: "header", query_param: "token" };
    case "digest": return { type: "digest", username: "", password: "", realm: "", algorithm: "MD5" };
    case "hawk": return { type: "hawk", id: "", key: "", algorithm: "sha256", ext: "" };
    case "ntlm": return { type: "ntlm", username: "", password: "", domain: "", workstation: "" };
    case "oauth1":
      return { type: "oauth1", consumerKey: "", consumerSecret: "", token: "", tokenSecret: "", signatureMethod: "HMAC-SHA1", realm: "" };
    case "akamai_edgegrid":
      return { type: "akamai_edgegrid", clientToken: "", clientSecret: "", accessToken: "", headersToSign: "" };
  }
}

export function applyBatchMutation(
  requests: HttpRequestSpec[],
  selectedIds: Set<string>,
  spec: BatchMutationSpec
): { updated: HttpRequestSpec[]; changedCount: number } {
  let changedCount = 0;

  const updated = requests.map((req) => {
    if (!selectedIds.has(req.id)) return req;
    let changed = false;
    let nextUrl = req.url;
    let nextHeaders: KeyValueItem[] = req.headers.map((h) => ({ ...h }));
    let nextStatusTag = req.statusTag;
    let nextAuth = req.auth;
    let nextTimeoutMs = req.timeoutMs;

    if (spec.replaceBaseUrl && spec.replaceBaseUrl.from.trim().length > 0) {
      const from = spec.replaceBaseUrl.from.trim();
      const to = spec.replaceBaseUrl.to;
      if (nextUrl.startsWith(from) && from !== to) {
        nextUrl = `${to}${nextUrl.slice(from.length)}`;
        changed = true;
      }
    }

    if (spec.addHeader && spec.addHeader.key.trim().length > 0) {
      const key = spec.addHeader.key.trim();
      const value = spec.addHeader.value;
      const overwrite = spec.addHeader.overwrite ?? true;
      const existingIdx = nextHeaders.findIndex((h) => h.key.trim().toLowerCase() === key.toLowerCase());
      if (existingIdx >= 0) {
        const cur = nextHeaders[existingIdx];
        if (overwrite && cur && (cur.value !== value || !cur.enabled)) {
          nextHeaders[existingIdx] = { key, value, enabled: true };
          changed = true;
        }
      } else {
        nextHeaders.push({ key, value, enabled: true });
        changed = true;
      }
    }

    if (spec.removeHeader && spec.removeHeader.trim().length > 0) {
      const targetKey = spec.removeHeader.trim().toLowerCase();
      const filtered = nextHeaders.filter((h) => h.key.trim().toLowerCase() !== targetKey);
      if (filtered.length !== nextHeaders.length) {
        nextHeaders = filtered;
        changed = true;
      }
    }

    if (spec.setStatusTag !== undefined && (req.statusTag ?? "") !== spec.setStatusTag) {
      nextStatusTag = spec.setStatusTag;
      changed = true;
    }

    if (spec.setAuthType !== undefined && req.auth.type !== spec.setAuthType) {
      nextAuth = defaultAuthForType(spec.setAuthType);
      changed = true;
    }

    if (typeof spec.setTimeoutMs === "number" && Number.isFinite(spec.setTimeoutMs) && spec.setTimeoutMs > 0) {
      const rounded = Math.round(spec.setTimeoutMs);
      if (req.timeoutMs !== rounded) { nextTimeoutMs = rounded; changed = true; }
    }

    if (!changed) return req;
    changedCount += 1;
    return { ...req, url: nextUrl, headers: nextHeaders, statusTag: nextStatusTag, auth: nextAuth, timeoutMs: nextTimeoutMs };
  });

  return { updated, changedCount };
}

function isRunHistoryPoint(val: unknown): val is RunHistoryPoint {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const r = val as Record<string, unknown>;
  return (
    typeof r.id === "string" && typeof r.runId === "string" && typeof r.collectionId === "string" &&
    typeof r.timestampMs === "number" && typeof r.totalSteps === "number" &&
    typeof r.passedSteps === "number" && typeof r.failedSteps === "number" && typeof r.passRatePct === "number"
  );
}

function saveRunHistory(points: RunHistoryPoint[]): void {
  const capped = points.slice(-MAX_HISTORY_ITEMS);
  const storage = getStorage();
  if (storage) {
    try { storage.setItem(RUN_HISTORY_STORAGE_KEY, JSON.stringify(capped)); return; } catch { /* fallback */ }
  }
  memoryHistory = [...capped];
}

export function loadRunHistory(collectionId?: string): RunHistoryPoint[] {
  const storage = getStorage();
  let items: RunHistoryPoint[] = [];
  if (storage) {
    try {
      const raw = storage.getItem(RUN_HISTORY_STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) items = parsed.filter(isRunHistoryPoint);
      }
    } catch { items = []; }
  } else {
    items = [...memoryHistory];
  }
  const sorted = items.sort((a, b) => a.timestampMs - b.timestampMs);
  return collectionId ? sorted.filter((p) => p.collectionId === collectionId) : sorted;
}

export type AppendRunHistoryInput = Omit<RunHistoryPoint, "id" | "passRatePct"> & {
  id?: string;
  passRatePct?: number;
};

export function appendRunHistory(input: AppendRunHistoryInput): RunHistoryPoint[] {
  const rate = input.totalSteps > 0 ? Number(((input.passedSteps / input.totalSteps) * 100).toFixed(1)) : 0;
  const entry: RunHistoryPoint = {
    ...input,
    id: input.id?.trim() || `runhist-${input.timestampMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    passRatePct: input.passRatePct ?? rate,
    failedRequestIds: Array.isArray(input.failedRequestIds) ? [...input.failedRequestIds] : [],
  };
  const all = [...loadRunHistory(), entry].sort((a, b) => a.timestampMs - b.timestampMs).slice(-MAX_HISTORY_ITEMS);
  saveRunHistory(all);
  return all;
}

export function computeRunTrendStats(points: RunHistoryPoint[]): RunTrendStats {
  if (points.length === 0) {
    return {
      runCount: 0, avgPassRatePct: 0, latestPassRatePct: 0, passRateDeltaPct: 0,
      avgP95LatencyMs: 0, latestP95LatencyMs: 0, totalFailedRuns: 0, maxP95LatencyMs: 0, minP95LatencyMs: 0,
    };
  }
  const ordered = [...points].sort((a, b) => a.timestampMs - b.timestampMs);
  const count = ordered.length;
  const sumRate = ordered.reduce((acc, p) => acc + p.passRatePct, 0);
  const sumP95 = ordered.reduce((acc, p) => acc + p.p95LatencyMs, 0);
  const p95Values = ordered.map((p) => p.p95LatencyMs);
  const latest = ordered[count - 1]!;
  const prev = count >= 2 ? ordered[count - 2] : undefined;

  return {
    runCount: count,
    avgPassRatePct: Number((sumRate / count).toFixed(1)),
    latestPassRatePct: latest.passRatePct,
    passRateDeltaPct: prev ? Number((latest.passRatePct - prev.passRatePct).toFixed(1)) : 0,
    avgP95LatencyMs: Math.round(sumP95 / count),
    latestP95LatencyMs: latest.p95LatencyMs,
    totalFailedRuns: ordered.filter((p) => p.failedSteps > 0).length,
    maxP95LatencyMs: Math.max(...p95Values),
    minP95LatencyMs: Math.min(...p95Values),
  };
}
