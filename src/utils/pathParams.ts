import type { EnvVariable, KeyValueItem } from "../types/api";
import { interpolateTemplate, redactSecrets } from "./interpolation";

const ENV_PLACEHOLDER_TOKEN = "__AF_ENV_VAR__";

interface UrlParts {
  prefix: string;
  path: string;
  suffix: string;
}

function splitUrlParts(url: string): UrlParts {
  const qIdx = url.indexOf("?");
  const hIdx = url.indexOf("#");
  let suffixStart = url.length;
  if (qIdx >= 0 && hIdx >= 0) suffixStart = Math.min(qIdx, hIdx);
  else if (qIdx >= 0) suffixStart = qIdx;
  else if (hIdx >= 0) suffixStart = hIdx;

  const base = url.slice(0, suffixStart);
  const suffix = url.slice(suffixStart);

  const schemeIdx = base.indexOf("://");
  if (schemeIdx >= 0) {
    const slashAfterHost = base.indexOf("/", schemeIdx + 3);
    if (slashAfterHost < 0) {
      return { prefix: base, path: "", suffix };
    }
    return {
      prefix: base.slice(0, slashAfterHost),
      path: base.slice(slashAfterHost),
      suffix,
    };
  }

  if (base.startsWith("/")) {
    return { prefix: "", path: base, suffix };
  }

  const firstSlash = base.indexOf("/");
  if (firstSlash < 0) {
    return { prefix: base, path: "", suffix };
  }

  const head = base.slice(0, firstSlash);
  const looksLikeHostOrVar =
    head.includes("{{") ||
    /^[a-zA-Z0-9.-]+:\d+$/.test(head) ||
    /^(?:localhost|\d+\.\d+\.\d+\.\d+)$/i.test(head);

  if (looksLikeHostOrVar) {
    return {
      prefix: head,
      path: base.slice(firstSlash),
      suffix,
    };
  }

  return { prefix: "", path: base, suffix };
}

/**
 * Detects `:param` and `{param}` tokens in the URL path portion,
 * strictly ignoring `{{envVar}}` placeholders and host:port numbers like `:8080`.
 */
export function extractPathParamNames(url: string): string[] {
  const { path } = splitUrlParts(url);
  if (!path) return [];

  const masked = path.replace(/\{\{[\s\S]*?\}\}/g, ENV_PLACEHOLDER_TOKEN);
  const seen = new Set<string>();
  const names: string[] = [];

  for (const segment of masked.split("/")) {
    if (!segment) continue;
    const colonMatch = segment.match(/^:([a-zA-Z_][a-zA-Z0-9_-]*)/);
    if (colonMatch?.[1] && !seen.has(colonMatch[1])) {
      seen.add(colonMatch[1]);
      names.push(colonMatch[1]);
    }
    const braceRe = /\{([a-zA-Z_][a-zA-Z0-9_-]*)\}/g;
    let m: RegExpExecArray | null = braceRe.exec(segment);
    while (m !== null) {
      const name = m[1];
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
      m = braceRe.exec(segment);
    }
  }

  return names;
}

/**
 * Syncs URL path param names against existing rows:
 * preserves values/enabled for matching keys, adds newly detected keys, drops stale keys.
 */
export function syncPathParams(url: string, existing: KeyValueItem[]): KeyValueItem[] {
  const names = extractPathParamNames(url);
  if (names.length === 0) return [];
  const existingMap = new Map<string, KeyValueItem>();
  for (const item of existing) {
    if (item.key.trim()) existingMap.set(item.key.trim(), item);
  }
  return names.map((name) => {
    const prev = existingMap.get(name);
    if (prev) return { ...prev, key: name };
    return { key: name, value: "", enabled: true };
  });
}

function encodePathValue(val: string, preservePlaceholders: boolean): string {
  const trimmed = val.trim();
  if (preservePlaceholders && /^\{\{[^}]+\}\}$/.test(trimmed)) {
    return trimmed;
  }
  return encodeURIComponent(val);
}

/**
 * Substitutes enabled `:param` and `{param}` tokens in the URL path portion only.
 * Never alters scheme/authority/port, query/hash, or `{{envVar}}` placeholders.
 */
export function applyPathParams(
  url: string,
  pathParams: KeyValueItem[] | undefined,
  preservePlaceholders = false
): string {
  if (!pathParams || pathParams.length === 0) return url;
  const active = new Map<string, string>();
  for (const item of pathParams) {
    const key = item.key.trim();
    if (item.enabled && key && item.value.length > 0) {
      active.set(key, encodePathValue(item.value, preservePlaceholders));
    }
  }
  if (active.size === 0) return url;

  const { prefix, path, suffix } = splitUrlParts(url);
  if (!path) return url;

  // Temporarily protect `{{...}}` placeholders so `{param}` never touches them.
  const envTokens: string[] = [];
  const protectedPath = path.replace(/\{\{[\s\S]*?\}\}/g, (match) => {
    const idx = envTokens.push(match) - 1;
    return `__AF_ENV_${idx}__`;
  });

  const replacedPath = protectedPath
    .split("/")
    .map((segment) => {
      let next = segment.replace(/^:([a-zA-Z_][a-zA-Z0-9_-]*)/, (match, name: string) => {
        const val = active.get(name);
        return val !== undefined ? val : match;
      });
      next = next.replace(/\{([a-zA-Z_][a-zA-Z0-9_-]*)\}/g, (match, name: string) => {
        const val = active.get(name);
        return val !== undefined ? val : match;
      });
      return next;
    })
    .join("/");

  const restoredPath = replacedPath.replace(/__AF_ENV_(\d+)__/g, (_, rawIdx: string) => {
    const idx = Number(rawIdx);
    return envTokens[idx] ?? "";
  });

  return `${prefix}${restoredPath}${suffix}`;
}

/**
 * Interpolates env variables and substitutes path params cleanly for URL preview,
 * redacting any secret variable values.
 */
export function applyPathParamsPreview(
  url: string,
  pathParams: KeyValueItem[],
  envVars: EnvVariable[]
): string {
  const interpolatedUrl = interpolateTemplate(url, envVars);
  const interpolatedParams = pathParams.map((p) => ({
    ...p,
    key: interpolateTemplate(p.key, envVars),
    value: interpolateTemplate(p.value, envVars),
  }));
  const substituted = applyPathParams(interpolatedUrl, interpolatedParams);
  return redactSecrets(substituted, envVars);
}

/**
 * Parses Postman/Apifox style bulk key-value text (`key: value` or `key=value`).
 * Lines prefixed with `#` are parsed as disabled rows.
 */
export function parseBulkKeyValue(text: string): KeyValueItem[] {
  const items: KeyValueItem[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let enabled = true;
    let body = trimmed;
    if (body.startsWith("#")) {
      enabled = false;
      body = body.slice(1).trim();
      if (!body) continue;
    }
    const colonIdx = body.indexOf(":");
    const eqIdx = body.indexOf("=");
    let sep = -1;
    if (colonIdx >= 0 && eqIdx >= 0) sep = Math.min(colonIdx, eqIdx);
    else if (colonIdx >= 0) sep = colonIdx;
    else if (eqIdx >= 0) sep = eqIdx;

    if (sep < 0) {
      items.push({ key: body, value: "", enabled });
    } else {
      items.push({
        key: body.slice(0, sep).trim(),
        value: body.slice(sep + 1).trim(),
        enabled,
      });
    }
  }
  return items;
}

/**
 * Formats KeyValueItem rows to bulk edit text (`key: value`, prefixed with `# ` if disabled).
 */
export function formatBulkKeyValue(items: KeyValueItem[]): string {
  return items
    .filter((item) => item.key.trim().length > 0 || item.value.trim().length > 0)
    .map((item) => `${item.enabled ? "" : "# "}${item.key}: ${item.value}`)
    .join("\n");
}
