export interface ApiForgeOhosProxy {
  startCommand: (requestId: string, cmd: string, payloadJson: string) => string;
  invokeCommand: (cmd: string, payloadJson: string) => string;
  pollEvents: () => string;
  getPlatformInfo?: () => string;
  setWindowTheme?: (theme: string) => void;
  copyText?: (text: string) => boolean;
  openUrl?: (url: string) => boolean;
  setCanConsumeBack?: (canConsume: boolean) => void;
  startPickFiles?: (requestId: string, optionsJson: string) => string;
  startPickSaveText?: (requestId: string, defaultName: string, content: string) => string;
  takePendingImportText?: () => string;
}

export interface OhosLaunchImportItem {
  fileName: string;
  content: string;
}

export interface OhosPlatformInfo {
  platform: "harmonyos";
  deviceType: string;
  configDir: string;
  dataDir: string;
  workspaceDir: string;
  cacheDir: string;
  locale: string;
}

export interface OhosPickFilesOptions { directory?: boolean; multiple?: boolean; extensions?: string[]; }
export const OHOS_STREAM_FRAME_EVENT = "apiforge://stream-frame";
export const OHOS_BENCHMARK_PROGRESS_EVENT = "apiforge://benchmark-progress";
export const OHOS_LAUNCH_IMPORT_EVENT = "apiforge://launch-import";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    __APIFORGE_OHOS__?: ApiForgeOhosProxy;
    __APIFORGE_HANDLE_BACK__?: () => boolean;
  }
}

interface PendingReq {
  kind: "cmd" | "dlg"; resolve: (data: unknown) => void; reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const POLL_MS = 16;
const TIMEOUT_MS = 600_000;
const pendingReqs = new Map<string, PendingReq>();
const eventSubs = new Map<string, Set<(payload: unknown) => void>>();
const sessionChannels = new Map<string, () => void>();
let pollTimer: ReturnType<typeof setInterval> | null = null;
let reqSeq = 0;

const getProxy = (): ApiForgeOhosProxy | null =>
  typeof window !== "undefined" ? (window.__APIFORGE_OHOS__ ?? null) : null;
const nextId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${++reqSeq}`;

export const isTauriRuntime = (): boolean =>
  typeof window !== "undefined" && window.__TAURI_INTERNALS__ !== undefined;
export const isOhosRuntime = (): boolean => Boolean(getProxy());
export const isDesktopOrHarmonyRuntime = (): boolean => isTauriRuntime() || isOhosRuntime();

export function getOhosPlatformInfo(): OhosPlatformInfo | null {
  try {
    const raw = getProxy()?.getPlatformInfo?.();
    return raw ? (JSON.parse(raw) as OhosPlatformInfo) : null;
  } catch { return null; }
}

function stopPump(): void {
  if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
}
function maybeStopPump(): void {
  if (pollTimer === null || pendingReqs.size > 0) return;
  let subCount = 0;
  eventSubs.forEach((s) => { subCount += s.size; });
  if (subCount === 0) stopPump();
}
function ensurePump(): void {
  if (pollTimer === null && isOhosRuntime()) pollTimer = setInterval(drainEvents, POLL_MS);
}

function settle(kind: "cmd" | "dlg", payload: unknown): void {
  if (!payload || typeof payload !== "object") return;
  const p = payload as { id?: unknown; ok?: unknown; data?: unknown; error?: unknown };
  const req = typeof p.id === "string" ? pendingReqs.get(p.id) : undefined;
  if (!req || req.kind !== kind) return;
  pendingReqs.delete(p.id as string);
  clearTimeout(req.timer);
  if (p.ok === true) req.resolve(kind === "cmd" ? p.data : p);
  else req.reject(new Error(typeof p.error === "string" && p.error ? p.error : `HarmonyOS ${kind} failed`));
  maybeStopPump();
}

function drainEvents(): void {
  const proxy = getProxy();
  if (!proxy) return stopPump();
  let events: Array<{ type?: unknown; payload?: unknown }>;
  try {
    const raw = proxy.pollEvents();
    if (!raw || raw === "[]") return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    events = parsed as Array<{ type?: unknown; payload?: unknown }>;
  } catch { return; }
  for (const ev of events) {
    if (!ev || typeof ev.type !== "string") continue;
    if (ev.type === "cmd-result") settle("cmd", ev.payload);
    else if (ev.type === "ohos-dialog-result") settle("dlg", ev.payload);
    else {
      const subs = eventSubs.get(ev.type);
      if (subs) for (const fn of Array.from(subs)) { try { fn(ev.payload); } catch { /* ignore */ } }
    }
  }
}

function enqueue<T>(kind: "cmd" | "dlg", label: string, starter: (id: string) => string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = nextId(kind);
    const cleanup = () => { pendingReqs.delete(id); clearTimeout(timer); maybeStopPump(); };
    const timer = setTimeout(() => {
      if (!pendingReqs.has(id)) return;
      cleanup();
      reject(new Error(`HarmonyOS request timed out: ${label}`));
    }, TIMEOUT_MS);
    pendingReqs.set(id, { kind, resolve: resolve as (data: unknown) => void, reject, timer });
    ensurePump();
    try {
      const ackRaw = starter(id);
      const ack = ackRaw ? (JSON.parse(ackRaw) as { ok?: boolean; error?: string }) : null;
      if (ack?.ok === false) {
        cleanup();
        reject(new Error(ack.error || `HarmonyOS request rejected: ${label}`));
      }
    } catch (err) {
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export async function ohosInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const proxy = getProxy();
  if (!proxy) throw new Error(`HarmonyOS host unavailable: ${cmd}`);
  const payload = JSON.stringify(args ?? {});
  if (typeof proxy.startCommand === "function") {
    return enqueue<T>("cmd", cmd, (id) => proxy.startCommand(id, cmd, payload));
  }
  const parsed = JSON.parse(proxy.invokeCommand(cmd, payload)) as { ok?: boolean; data?: T; error?: string };
  if (!parsed.ok) throw new Error(parsed.error || `HarmonyOS command failed: ${cmd}`);
  return parsed.data as T;
}

export function ohosListen<T>(eventName: string, handler: (payload: T) => void): () => void {
  const set = eventSubs.get(eventName) ?? new Set<(payload: unknown) => void>();
  eventSubs.set(eventName, set);
  const wrapped = (payload: unknown) => handler(payload as T);
  set.add(wrapped);
  ensurePump();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    set.delete(wrapped);
    if (set.size === 0) eventSubs.delete(eventName);
    maybeStopPump();
  };
}
function listenChannel<P>(
  streamEvent: string, channelId: string, payloadField: string, onItem: (item: P) => void
): () => void {
  return ohosListen<Record<string, unknown>>(streamEvent, (ev) => {
    if (ev && typeof ev === "object" && ev.channelId === channelId && payloadField in ev) onItem(ev[payloadField] as P);
  });
}
export async function ohosInvokeChannel<T, P>(
  cmd: string, args: Record<string, unknown>, streamEvent: string, payloadField: string, onItem: (item: P) => void
): Promise<T> {
  const channelId = nextId("ch");
  const unsub = listenChannel<P>(streamEvent, channelId, payloadField, onItem);
  try { return await ohosInvoke<T>(cmd, { ...args, channelId }); } finally { unsub(); }
}

export async function ohosOpenStreamChannel<P>(
  cmd: string, args: Record<string, unknown>, streamEvent: string, payloadField: string, onItem: (item: P) => void
): Promise<string> {
  const channelId = nextId("ch");
  let closed = false;
  let boundSid: string | null = null;
  const unsub = listenChannel<P>(streamEvent, channelId, payloadField, (item) => {
    onItem(item);
    if (item && typeof item === "object" && (item as Record<string, unknown>).eventType === "disconnected") {
      closed = true;
      unsub();
      if (boundSid) sessionChannels.delete(boundSid);
    }
  });
  try {
    const sid = await ohosInvoke<string>(cmd, { ...args, channelId });
    boundSid = sid;
    if (closed) unsub();
    else { sessionChannels.get(sid)?.(); sessionChannels.set(sid, () => { closed = true; unsub(); }); }
    return sid;
  } catch (err) { unsub(); throw err; }
}

export function ohosCloseStreamChannel(sessionId: string): void {
  const off = sessionChannels.get(sessionId);
  if (off) { sessionChannels.delete(sessionId); off(); }
}

export async function ohosPickFiles(opts: OhosPickFilesOptions = {}): Promise<string[]> {
  const proxy = getProxy();
  if (!proxy?.startPickFiles) return [];
  const res = await enqueue<{ paths?: string[] }>("dlg", "pickFiles", (id) => proxy.startPickFiles!(id, JSON.stringify(opts)));
  return Array.isArray(res.paths) ? res.paths : [];
}

export async function ohosSaveText(defaultName: string, content: string): Promise<string | null> {
  const proxy = getProxy();
  if (!proxy?.startPickSaveText) return null;
  const res = await enqueue<{ path?: string | null }>("dlg", "saveText", (id) => proxy.startPickSaveText!(id, defaultName, content));
  return typeof res.path === "string" && res.path.length > 0 ? res.path : null;
}

export function ohosOpenExternalUrl(url: string): boolean {
  const clean = url.trim();
  if (!/^https?:\/\//i.test(clean)) return false;
  try { return Boolean(getProxy()?.openUrl?.(clean)); } catch { return false; }
}
export function ohosCopyText(text: string): boolean {
  try { return Boolean(getProxy()?.copyText?.(text)); } catch { return false; }
}
export async function copyTextToClipboard(text: string, requireClipboard = false): Promise<boolean> {
  if (isOhosRuntime() && ohosCopyText(text)) return true;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  if (requireClipboard) throw new Error("Clipboard unavailable");
  return false;
}
export function ohosSetWindowTheme(theme: string): void {
  try { getProxy()?.setWindowTheme?.(theme); } catch { /* ignore */ }
}
export function ohosSetCanConsumeBack(canConsume: boolean): void {
  try { getProxy()?.setCanConsumeBack?.(canConsume); } catch { /* ignore */ }
}
export function ohosRegisterBackHandler(handler: () => boolean): () => void {
  if (typeof window === "undefined") return () => {};
  window.__APIFORGE_HANDLE_BACK__ = handler;
  return () => { if (window.__APIFORGE_HANDLE_BACK__ === handler) delete window.__APIFORGE_HANDLE_BACK__; };
}
function parseLaunchImport(val: unknown): OhosLaunchImportItem | null {
  if (!val || typeof val !== "object") return null;
  const rec = val as Record<string, unknown>;
  if (typeof rec.content !== "string" || rec.content.length === 0) return null;
  return {
    fileName: typeof rec.fileName === "string" ? rec.fileName : "",
    content: rec.content,
  };
}
export function ohosTakePendingImport(): OhosLaunchImportItem | null {
  try {
    const raw = getProxy()?.takePendingImportText?.();
    if (!raw || !raw.trim()) return null;
    return parseLaunchImport(JSON.parse(raw));
  } catch { return null; }
}
export function ohosOnLaunchImport(handler: (item: OhosLaunchImportItem) => void): () => void {
  if (!isOhosRuntime()) return () => {};
  return ohosListen<unknown>(OHOS_LAUNCH_IMPORT_EVENT, (payload) => {
    const item = parseLaunchImport(payload);
    if (item) handler(item);
  });
}
export function resetOhosBridgeForTests(): void {
  stopPump();
  pendingReqs.forEach((p) => clearTimeout(p.timer));
  pendingReqs.clear();
  eventSubs.clear();
  sessionChannels.clear();
  reqSeq = 0;
  if (typeof window !== "undefined") delete window.__APIFORGE_HANDLE_BACK__;
}