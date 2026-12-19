import { fmt, getDict } from "../i18n";
import { isOhosRuntime } from "./ohosBridge";

const FWPT_LICENSE_API = "https://fwpt.cn/api/v1/inquiry/license";
const APIFORGE_DEVICE_KEY = "apiforge_device_id_v1";
const APIFORGE_ONLINE_LIC_KEY = "apiforge_online_license_v1";

function getApiForgeDeviceMeta(): { deviceId: string; deviceName: string; platform: string } {
  let deviceId = "";
  try {
    deviceId = localStorage.getItem(APIFORGE_DEVICE_KEY) || "";
    if (!deviceId) {
      const rnd =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID().replace(/-/g, "")
          : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
      deviceId = `af-${rnd.slice(0, 24)}`;
      localStorage.setItem(APIFORGE_DEVICE_KEY, deviceId);
    }
  } catch {
    deviceId = `af-ephemeral-${Date.now().toString(36)}`;
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const platform = isOhosRuntime()
    ? "harmonyos"
    : /Windows/i.test(ua)
      ? "windows"
      : /Macintosh|Mac OS/i.test(ua)
        ? "macos"
        : /Linux/i.test(ua)
          ? "linux"
          : "desktop";
  return { deviceId, deviceName: `ApiForge (${platform})-${deviceId.slice(-6)}`, platform };
}

export async function resolveOnlineLicenseKey(
  keyText: string,
  appVersion?: string
): Promise<string> {
  const trimmed = keyText.trim();
  if (!/^(AF|FWP|FWPT)-[A-Z0-9-]{8,}$/i.test(trimmed) || trimmed.toUpperCase().startsWith("AF1-")) {
    return trimmed;
  }
  const dev = getApiForgeDeviceMeta();
  const resolvedVersion =
    appVersion?.trim() || (typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.2.1");
  const resp = await fetch(`${FWPT_LICENSE_API}/activate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      appKey: "apiforge",
      appVersion: resolvedVersion,
      licenseCode: trimmed,
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      platform: dev.platform,
    }),
  });
  const json = (await resp.json().catch(() => ({}))) as {
    code?: string;
    message?: string;
    data?: { signedToken?: string; licenseCode?: string };
  };
  if (!resp.ok || json.code !== "00000" || !json.data?.signedToken) {
    throw new Error(
      json.message || fmt(getDict().onlineVerifyFailed, { status: resp.status })
    );
  }
  try {
    localStorage.setItem(
      APIFORGE_ONLINE_LIC_KEY,
      JSON.stringify({ licenseCode: json.data.licenseCode || trimmed, deviceId: dev.deviceId })
    );
  } catch {
    // ignore storage errors
  }
  return json.data.signedToken;
}

export async function releaseOnlineLicense(): Promise<void> {
  try {
    const rawSaved = localStorage.getItem(APIFORGE_ONLINE_LIC_KEY);
    if (rawSaved) {
      const saved = JSON.parse(rawSaved) as { licenseCode?: string; deviceId?: string };
      if (saved.licenseCode && saved.deviceId) {
        await fetch(`${FWPT_LICENSE_API}/deactivate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            appKey: "apiforge",
            licenseCode: saved.licenseCode,
            deviceId: saved.deviceId,
          }),
        }).catch(() => {});
      }
      localStorage.removeItem(APIFORGE_ONLINE_LIC_KEY);
    }
  } catch {
    // ignore storage errors
  }
}
