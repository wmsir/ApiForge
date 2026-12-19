import type { RuntimeInfo } from "../types/api";
import { isOhosRuntime, isTauriRuntime } from "./ohosBridge";

export const FWPT_DEVICE_PING_URL = "https://fwpt.cn/api/v1/inquiry/device-ping";
export const TELEMETRY_INITIAL_DELAY_MS = 5000;
export const TELEMETRY_HEARTBEAT_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;
const DEVICE_ID_STORAGE_KEY = "fwpt_apiforge_telemetry_id_v1";
const OPTOUT_STORAGE_KEY = "fwpt_telemetry_optout";

export interface TelemetryPingPayload {
  appKey: "apiforge";
  deviceId: string;
  appVersion: string;
  os: string;
  arch: string;
  channel: string;
  deviceName: string;
  deviceModel: string;
  locale: string;
  screen: string;
  userTag: string;
}

function randomHex32(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function getOrCreateTelemetryDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && /^[a-zA-Z0-9._:-]{16,64}$/.test(existing)) {
      return existing;
    }
    const fresh = randomHex32();
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return randomHex32();
  }
}

export function clearTelemetryDeviceId(): void {
  try {
    localStorage.removeItem(DEVICE_ID_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function isTelemetryOptedOut(): boolean {
  try {
    return localStorage.getItem(OPTOUT_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setTelemetryOptOut(optOut: boolean): void {
  try {
    if (optOut) {
      localStorage.setItem(OPTOUT_STORAGE_KEY, "1");
      clearTelemetryDeviceId();
    } else {
      localStorage.removeItem(OPTOUT_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function detectOs(rawOs: string | undefined): string {
  const p = (rawOs ?? "").trim().toLowerCase();
  if (p === "harmonyos" || p === "ohos" || p.includes("harmony")) return "harmonyos";
  if (p === "windows" || p === "macos" || p === "linux") return p;
  if (p.includes("win")) return "windows";
  if (p.includes("mac") || p.includes("darwin")) return "macos";
  if (p.includes("linux")) return "linux";
  if (isOhosRuntime()) return "harmonyos";
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS/i.test(ua)) return "macos";
  if (/Linux/i.test(ua)) return "linux";
  return "web";
}

function detectChannel(os: string, rawChannel?: string): string {
  if (rawChannel && rawChannel !== "direct") return rawChannel;
  if (isOhosRuntime()) return "harmonyos";
  if (isTauriRuntime()) {
    if (os === "windows" || os === "macos" || os === "linux") return `desktop-${os}`;
    return "desktop";
  }
  return "web";
}

function detectScreenSize(): string {
  if (typeof window === "undefined" || !window.screen) return "";
  const w = Math.round(window.screen.width || 0);
  const h = Math.round(window.screen.height || 0);
  return w > 0 && h > 0 ? `${w}x${h}` : "";
}

export function buildDevicePingPayload(
  info: RuntimeInfo | null,
  locale: string
): TelemetryPingPayload {
  const deviceId = getOrCreateTelemetryDeviceId();
  const os = detectOs(info?.os);
  const arch = (info?.arch ?? "").trim().slice(0, 32);
  const resolvedLocale = (
    locale ||
    (typeof navigator !== "undefined" ? navigator.language : "") ||
    "en"
  )
    .trim()
    .slice(0, 24);
  const fallbackVer = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.1";
  return {
    appKey: "apiforge",
    deviceId,
    appVersion: (info?.version || fallbackVer).trim().slice(0, 32),
    os,
    arch,
    channel: detectChannel(os, info?.channel),
    deviceName: `apiforge-${os}-${deviceId.slice(0, 8)}`,
    deviceModel: arch ? `${os} ${arch}` : os,
    locale: resolvedLocale,
    screen: detectScreenSize(),
    userTag: "",
  };
}

export interface TelemetryOptions {
  getInfo: () => RuntimeInfo | null;
  getLocale: () => string;
  isEnabled: () => boolean;
}

export async function pingPlatformDevice(opts: TelemetryOptions): Promise<boolean> {
  const info = opts.getInfo();
  if (!opts.isEnabled() || info?.telemetryOptOut || isTelemetryOptedOut()) {
    clearTelemetryDeviceId();
    return false;
  }
  if (typeof fetch !== "function") return false;

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;
  try {
    const payload = buildDevicePingPayload(info, opts.getLocale());
    await fetch(FWPT_DEVICE_PING_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
      signal: controller?.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
  }
}

export function startPlatformTelemetry(opts: TelemetryOptions): () => void {
  let disposed = false;
  const initialTimer = setTimeout(() => {
    if (!disposed) void pingPlatformDevice(opts);
  }, TELEMETRY_INITIAL_DELAY_MS);
  const intervalTimer = setInterval(() => {
    if (!disposed) void pingPlatformDevice(opts);
  }, TELEMETRY_HEARTBEAT_MS);

  return () => {
    disposed = true;
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
  };
}
