import { refreshOAuth2Token } from "../services/v029Bridge";
import type { EnvVariable } from "../types/api";
import type { OAuth2AutoRefreshConfig } from "../types/v030";
import { interpolateTemplate } from "./interpolation";

export const OAUTH2_AUTO_REFRESH_STORAGE_KEY = "apiforge.oauth2.autoRefresh.v1";

const PROACTIVE_REFRESH_WINDOW_MS = 60_000;
let memoryStore: Record<string, OAuth2AutoRefreshConfig> = {};

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null ? localStorage : null;
  } catch {
    return null;
  }
}

function isValidConfig(value: unknown): value is OAuth2AutoRefreshConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.enabled === "boolean" &&
    typeof rec.tokenUrl === "string" &&
    typeof rec.clientId === "string" &&
    typeof rec.clientSecret === "string" &&
    typeof rec.refreshToken === "string" &&
    typeof rec.scope === "string" &&
    (rec.expiresAtMs === null || typeof rec.expiresAtMs === "number") &&
    typeof rec.envVarName === "string" &&
    typeof rec.verifyTls === "boolean"
  );
}

function readAllConfigs(): Record<string, OAuth2AutoRefreshConfig> {
  const storage = getStorage();
  if (!storage) return { ...memoryStore };
  try {
    const raw = storage.getItem(OAUTH2_AUTO_REFRESH_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, OAuth2AutoRefreshConfig> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidConfig(val)) out[key] = { ...val };
    }
    return out;
  } catch {
    return {};
  }
}

function writeAllConfigs(map: Record<string, OAuth2AutoRefreshConfig>): void {
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(OAUTH2_AUTO_REFRESH_STORAGE_KEY, JSON.stringify(map));
      return;
    } catch {
      // Fall back to memory store when storage quota is unavailable.
    }
  }
  memoryStore = { ...map };
}

export function loadOAuth2AutoRefresh(collectionId: string): OAuth2AutoRefreshConfig | null {
  const key = collectionId.trim();
  if (!key) return null;
  const map = readAllConfigs();
  const cfg = map[key];
  return cfg ? { ...cfg } : null;
}

export function saveOAuth2AutoRefresh(collectionId: string, cfg: OAuth2AutoRefreshConfig): void {
  const key = collectionId.trim();
  if (!key) return;
  const map = readAllConfigs();
  map[key] = { ...cfg };
  writeAllConfigs(map);
}

export function clearOAuth2AutoRefresh(collectionId: string): void {
  const key = collectionId.trim();
  if (!key) return;
  const map = readAllConfigs();
  if (!(key in map)) return;
  delete map[key];
  writeAllConfigs(map);
}

export function canAutoRefreshOn401(cfg: OAuth2AutoRefreshConfig | null): boolean {
  return Boolean(
    cfg &&
      cfg.enabled &&
      cfg.refreshToken.trim() &&
      cfg.tokenUrl.trim() &&
      cfg.clientId.trim()
  );
}

export function shouldProactivelyRefresh(cfg: OAuth2AutoRefreshConfig | null, nowMs?: number): boolean {
  if (!canAutoRefreshOn401(cfg) || !cfg || cfg.expiresAtMs === null) return false;
  const now = nowMs ?? Date.now();
  return cfg.expiresAtMs - now <= PROACTIVE_REFRESH_WINDOW_MS;
}

export async function executeOAuth2AutoRefresh(
  collectionId: string,
  cfg: OAuth2AutoRefreshConfig,
  envVars: EnvVariable[]
): Promise<{ accessToken: string; updatedConfig: OAuth2AutoRefreshConfig }> {
  const resolvedTokenUrl = interpolateTemplate(cfg.tokenUrl, envVars).trim();
  const resolvedClientId = interpolateTemplate(cfg.clientId, envVars).trim();
  const resolvedClientSecret = interpolateTemplate(cfg.clientSecret, envVars);
  const resolvedRefreshToken = interpolateTemplate(cfg.refreshToken, envVars).trim();
  const resolvedScope = interpolateTemplate(cfg.scope, envVars).trim();

  const resp = await refreshOAuth2Token({
    tokenUrl: resolvedTokenUrl,
    clientId: resolvedClientId,
    clientSecret: resolvedClientSecret,
    refreshToken: resolvedRefreshToken,
    scope: resolvedScope,
    verifyTls: cfg.verifyTls,
  });

  if (!resp.accessToken || !resp.accessToken.trim()) {
    throw new Error("OAuth 2.0 refresh token response did not include an access token");
  }

  const expiresAtMs =
    typeof resp.expiresIn === "number" && Number.isFinite(resp.expiresIn) && resp.expiresIn > 0
      ? Date.now() + resp.expiresIn * 1000
      : null;

  const returnedRefresh = typeof resp.refreshToken === "string" ? resp.refreshToken.trim() : "";
  const nextRefreshToken =
    returnedRefresh && returnedRefresh !== resolvedRefreshToken ? returnedRefresh : cfg.refreshToken;

  const updatedConfig: OAuth2AutoRefreshConfig = {
    ...cfg,
    refreshToken: nextRefreshToken,
    expiresAtMs,
  };

  saveOAuth2AutoRefresh(collectionId, updatedConfig);
  return { accessToken: resp.accessToken, updatedConfig };
}
