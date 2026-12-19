import { DEFAULT_SETTINGS } from "../data/defaults";
import type {
  AppSettings,
  EnvironmentsFile,
  ExtractedVarResult,
  HttpRequestSpec,
  ProxyTrafficEntry,
} from "../types/api";

export function normalizeAppSettings(cfg: Partial<AppSettings>): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    ...cfg,
    autoCheckUpdates: cfg.autoCheckUpdates ?? true,
    telemetryEnabled: cfg.telemetryEnabled ?? true,
  };
}

export function mergeExtractedIntoEnvironments(
  environments: EnvironmentsFile,
  activeProfileId: string,
  matched: ExtractedVarResult[]
): EnvironmentsFile {
  const profile = environments.profiles.find((p) => p.id === activeProfileId);
  if (!profile) return environments;
  const nextVars = structuredClone(profile.variables);
  for (const item of matched) {
    const key = item.targetVar.trim();
    const val = item.value ?? "";
    const existing = nextVars.find((v) => v.key.trim() === key);
    if (existing) {
      existing.value = val;
      existing.enabled = true;
      if (item.secret) existing.secret = true;
    } else {
      nextVars.push({ key, value: val, secret: item.secret, enabled: true });
    }
  }
  return {
    ...environments,
    profiles: environments.profiles.map((p) =>
      p.id === activeProfileId ? { ...p, variables: nextVars } : p
    ),
  };
}

export function upsertEnvVarInEnvironments(
  environments: EnvironmentsFile,
  activeProfileId: string,
  key: string,
  value: string,
  secret: boolean
): EnvironmentsFile {
  const target =
    environments.profiles.find((p) => p.id === activeProfileId) ??
    environments.profiles[0] ??
    null;
  const trimmedKey = key.trim();
  if (!target || !trimmedKey) return environments;
  const nextVars = structuredClone(target.variables);
  const existing = nextVars.find((v) => v.key.trim() === trimmedKey);
  if (existing) {
    existing.value = value;
    existing.enabled = true;
    if (secret) existing.secret = true;
  } else {
    nextVars.push({ key: trimmedKey, value, secret, enabled: true });
  }
  return {
    ...environments,
    profiles: environments.profiles.map((p) =>
      p.id === target.id ? { ...p, variables: nextVars } : p
    ),
  };
}

export function buildReplayRequestSpec(
  entry: ProxyTrafficEntry,
  replayPrefix: string,
  settings: AppSettings
): HttpRequestSpec {
  return {
    id: `replay-${Date.now()}`,
    name: `${replayPrefix} ${entry.method}`,
    method: entry.method,
    url: entry.url,
    pathParams: [],
    params: [],
    headers: entry.requestHeaders.filter((h) => h.value !== "[REDACTED]"),
    auth: { type: "none" },
    body: entry.requestBodyPreview
      ? { mode: "raw", content: entry.requestBodyPreview, content_type: "application/json" }
      : { mode: "none" },
    assertions: [],
    extractors: [],
    timeoutMs: settings.defaultTimeoutMs,
    followRedirects: settings.followRedirects,
    verifyTls: true,
    useCookieJar: true,
    description: "",
  };
}
