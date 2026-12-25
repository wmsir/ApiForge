import { DEFAULT_SETTINGS } from "../data/defaults";
import type {
  AppSettings,
  CollectionFile,
  EnvironmentsFile,
  ExtractedVarResult,
  HttpRequestSpec,
  HttpResponseData,
  KeyValueItem,
  MockRule,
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

export function resolveEffectiveRequest(
  req: HttpRequestSpec,
  collection?: CollectionFile | null
): HttpRequestSpec {
  const effectiveAuth =
    req.auth.type === "inherit"
      ? collection?.auth && collection.auth.type !== "inherit"
        ? collection.auth
        : ({ type: "none" } as const)
      : req.auth;

  const colHeaders = collection?.headers ?? [];
  if (colHeaders.length === 0) {
    return effectiveAuth === req.auth ? req : { ...req, auth: effectiveAuth };
  }

  const existingKeys = new Set(
    req.headers
      .filter((h) => h.enabled && h.key.trim().length > 0)
      .map((h) => h.key.trim().toLowerCase())
  );
  const inheritedHeaders = colHeaders.filter(
    (h) => h.enabled && h.key.trim().length > 0 && !existingKeys.has(h.key.trim().toLowerCase())
  );
  if (inheritedHeaders.length === 0 && effectiveAuth === req.auth) {
    return req;
  }
  return {
    ...req,
    auth: effectiveAuth,
    headers: [...inheritedHeaders, ...req.headers],
  };
}

export function extractQueryParamsFromUrl(
  rawUrl: string,
  existingParams: KeyValueItem[]
): { cleanUrl: string; params: KeyValueItem[]; added: number } {
  const qIdx = rawUrl.indexOf("?");
  if (qIdx < 0) return { cleanUrl: rawUrl, params: existingParams, added: 0 };
  const hashIdx = rawUrl.indexOf("#", qIdx);
  const base = rawUrl.slice(0, qIdx);
  const queryPart = hashIdx >= 0 ? rawUrl.slice(qIdx + 1, hashIdx) : rawUrl.slice(qIdx + 1);
  const hashPart = hashIdx >= 0 ? rawUrl.slice(hashIdx) : "";
  if (!queryPart.trim()) return { cleanUrl: `${base}${hashPart}`, params: existingParams, added: 0 };

  const extracted: KeyValueItem[] = [];
  for (const seg of queryPart.split("&")) {
    if (!seg) continue;
    const eq = seg.indexOf("=");
    const rawKey = eq >= 0 ? seg.slice(0, eq) : seg;
    const rawVal = eq >= 0 ? seg.slice(eq + 1) : "";
    const decodeSafe = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, " "));
      } catch {
        return s;
      }
    };
    const key = decodeSafe(rawKey).trim();
    if (!key) continue;
    extracted.push({ key, value: decodeSafe(rawVal), enabled: true });
  }
  if (extracted.length === 0) {
    return { cleanUrl: rawUrl, params: existingParams, added: 0 };
  }
  return {
    cleanUrl: `${base}${hashPart}`,
    params: [...existingParams, ...extracted],
    added: extracted.length,
  };
}

export function buildMockRuleFromResponse(
  req: HttpRequestSpec,
  resp: HttpResponseData
): MockRule {
  let routePath = (req.url.split(/[?#]/)[0] ?? "/api/mock")
    .trim()
    .replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, "")
    .replace(/^\{\{[^}]+\}\}/, "");
  if (!routePath.startsWith("/")) routePath = `/${routePath}`;
  const ct = resp.contentType?.trim() || "application/json";
  return {
    id: `mock-resp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    name: `${req.name || req.method} (${resp.status})`,
    method: req.method.toUpperCase() || "GET",
    path: routePath,
    matchPrefix: false,
    status: resp.status || 200,
    delayMs: 0,
    headers: [{ key: "Content-Type", value: ct, enabled: true }],
    body: resp.body,
    enabled: true,
    hitCount: 0,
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

function applyVarListMutations(
  list: { key: string; value: string; secret: boolean; enabled: boolean }[],
  updates: { key: string; value: string | null }[]
) {
  let next = structuredClone(list);
  for (const upd of updates) {
    const k = upd.key.trim();
    if (!k) continue;
    if (upd.value === null) {
      next = next.filter((v) => v.key.trim() !== k);
    } else {
      const existing = next.find((v) => v.key.trim() === k);
      if (existing) {
        existing.value = upd.value;
        existing.enabled = true;
      } else {
        next.push({ key: k, value: upd.value, secret: false, enabled: true });
      }
    }
  }
  return next;
}

export function applyScriptVarMutations(
  environments: EnvironmentsFile,
  activeProfileId: string,
  envUpdates: { key: string; value: string | null }[],
  globalUpdates: { key: string; value: string | null }[]
): EnvironmentsFile {
  const target =
    environments.profiles.find((p) => p.id === activeProfileId) ?? environments.profiles[0] ?? null;
  const nextGlobals =
    globalUpdates.length > 0
      ? applyVarListMutations(environments.globals ?? [], globalUpdates)
      : (environments.globals ?? []);
  const nextProfiles =
    envUpdates.length > 0 && target
      ? environments.profiles.map((p) =>
          p.id === target.id ? { ...p, variables: applyVarListMutations(p.variables, envUpdates) } : p
        )
      : environments.profiles;
  return { ...environments, globals: nextGlobals, profiles: nextProfiles };
}

export function buildReplayRequestSpec(
  entry: ProxyTrafficEntry,
  replayPrefix: string,
  settings: AppSettings
): HttpRequestSpec {
  const rawBody = entry.requestBodyPreview;
  const ctHeader = entry.requestHeaders.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "";
  const isJsonBody =
    rawBody.length > 0 &&
    (ctHeader.toLowerCase().includes("json") ||
      rawBody.trimStart().startsWith("{") ||
      rawBody.trimStart().startsWith("["));
  return {
    id: `replay-${Date.now()}`,
    name: `${replayPrefix} ${entry.method}`,
    method: entry.method,
    url: entry.url,
    pathParams: [],
    params: [],
    headers: entry.requestHeaders.filter((h) => h.value !== "[REDACTED]"),
    auth: { type: "none" },
    body: rawBody
      ? isJsonBody
        ? { mode: "json", content: rawBody }
        : { mode: "raw", content: rawBody, content_type: ctHeader || "text/plain" }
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
