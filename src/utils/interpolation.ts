import type { EnvVariable, HttpRequestSpec, KeyValueItem } from "../types/api";
import { applyPathParams } from "./pathParams";

export const SECRET_MASK = "••••••••";

export interface DynamicVarSpec {
  token: string;
  labelZh: string;
  labelEn: string;
  example: string;
}

export const DYNAMIC_VAR_SPECS: DynamicVarSpec[] = [
  { token: "{{$uuid}}", labelZh: "随机 UUID v4", labelEn: "Random UUID v4", example: "550e8400-e29b-..." },
  { token: "{{$guid}}", labelZh: "随机 GUID (UUID 别名)", labelEn: "Random GUID (UUID alias)", example: "550e8400-e29b-..." },
  { token: "{{$timestamp}}", labelZh: "Unix 秒级时间戳", labelEn: "Unix timestamp (sec)", example: "1797579000" },
  { token: "{{$timestampMs}}", labelZh: "Unix 毫秒时间戳", labelEn: "Unix timestamp (ms)", example: "1797579000123" },
  { token: "{{$isoTimestamp}}", labelZh: "ISO-8601 UTC 时间", labelEn: "ISO-8601 UTC timestamp", example: "2026-12-18T07:30:00Z" },
  { token: "{{$randomInt}}", labelZh: "随机整数 (1000–999999)", labelEn: "Random integer (1000–999999)", example: "482910" },
  { token: "{{$randomString}}", labelZh: "12 位随机字母数字", labelEn: "12-char alphanumeric", example: "aB9kQ2mX7pL4" },
  { token: "{{$randomHex}}", labelZh: "16 位小写十六进制", labelEn: "16-char lowercase hex", example: "4f9c2a01e8b3d712" },
  { token: "{{$randomEmail}}", labelZh: "随机测试邮箱", labelEn: "Random test email", example: "user_k9m2a4x1@example.test" },
];

export interface InterpolateOptions {
  /** When true, secret variables stay as `{{secret_var}}` placeholders instead of interpolating. */
  preserveSecretPlaceholders?: boolean;
  /** When true (default), evaluates built-in `{{$...}}` dynamic tokens freshly. */
  resolveDynamic?: boolean;
}

function randomBytes(len: number): Uint8Array {
  const bytes = new Uint8Array(len);
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < len; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytes;
}

function generateUuidV4(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const b = randomBytes(16);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function resolveDynamicVar(key: string): string | undefined {
  if (!key.startsWith("$")) return undefined;
  switch (key) {
    case "$uuid":
    case "$guid":
      return generateUuidV4();
    case "$timestamp":
      return String(Math.floor(Date.now() / 1000));
    case "$timestampMs":
      return String(Date.now());
    case "$isoTimestamp":
      return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    case "$randomInt": {
      const b = randomBytes(4);
      const raw = (((b[0] ?? 0) | ((b[1] ?? 0) << 8) | ((b[2] ?? 0) << 16) | ((b[3] ?? 0) << 24)) >>> 0);
      return String(1000 + (raw % 999_000));
    }
    case "$randomString": {
      const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      const b = randomBytes(12);
      return Array.from(b, (v) => chars[v % chars.length] ?? "a").join("");
    }
    case "$randomHex": {
      const b = randomBytes(8);
      return Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
    }
    case "$randomEmail": {
      const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
      const b = randomBytes(8);
      const suffix = Array.from(b, (v) => chars[v % chars.length] ?? "a").join("");
      return `user_${suffix}@example.test`;
    }
    default:
      return undefined;
  }
}

export function interpolateTemplate(
  input: string,
  vars: EnvVariable[],
  options: InterpolateOptions = {}
): string {
  if (!input.includes("{{")) return input;
  const { preserveSecretPlaceholders = false, resolveDynamic = true } = options;
  const map = new Map<string, EnvVariable>();
  for (const v of vars) {
    if (v.enabled && v.key.trim()) {
      map.set(v.key.trim(), v);
    }
  }
  return input.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (match, rawKey: string) => {
    const key = rawKey.trim();
    if (resolveDynamic && key.startsWith("$")) {
      const dyn = resolveDynamicVar(key);
      if (dyn !== undefined) return dyn;
    }
    const found = map.get(key);
    if (!found) return match;
    if (preserveSecretPlaceholders && found.secret) {
      return `{{${key}}}`;
    }
    return found.value;
  });
}

export function redactSecrets(input: string, vars: EnvVariable[], replacement = SECRET_MASK): string {
  const secrets = vars
    .filter((v) => v.enabled && v.secret && v.value.length > 0)
    .sort((a, b) => b.value.length - a.value.length);
  let out = input;
  for (const v of secrets) {
    out = out.replaceAll(v.value, replacement);
  }
  return out;
}

export function interpolatePreviewUrl(
  url: string,
  params: KeyValueItem[],
  vars: EnvVariable[],
  pathParams: KeyValueItem[] = []
): string {
  const interpolatedPathParams = pathParams.map((p) => ({
    ...p,
    key: interpolateTemplate(p.key, vars),
    value: interpolateTemplate(p.value, vars),
  }));
  let base = applyPathParams(interpolateTemplate(url, vars), interpolatedPathParams);
  const enabledParams = params.filter((p) => p.enabled && p.key.trim().length > 0);
  if (enabledParams.length > 0) {
    const sep = base.includes("?") ? "&" : "?";
    const qs = enabledParams
      .map(
        (p) =>
          `${encodeURIComponent(interpolateTemplate(p.key, vars))}=${encodeURIComponent(
            interpolateTemplate(p.value, vars)
          )}`
      )
      .join("&");
    base = `${base}${sep}${qs}`;
  }
  return redactSecrets(base, vars);
}

/** Merges global variables beneath active environment variables (active profile takes precedence). */
export function mergeGlobalsWithProfileVars(
  globals: EnvVariable[] | undefined,
  profileVars: EnvVariable[]
): EnvVariable[] {
  if (!globals || globals.length === 0) return profileVars;
  const map = new Map<string, EnvVariable>();
  for (const g of globals) {
    if (g.key.trim()) map.set(g.key.trim(), g);
  }
  for (const v of profileVars) {
    if (v.key.trim()) map.set(v.key.trim(), v);
  }
  return Array.from(map.values());
}

export function interpolateRequestSpec(
  req: HttpRequestSpec,
  vars: EnvVariable[],
  options: InterpolateOptions = {}
): HttpRequestSpec {
  const mapKv = (items: KeyValueItem[]) =>
    items.map((i) => ({
      ...i,
      key: interpolateTemplate(i.key, vars, options),
      value: interpolateTemplate(i.value, vars, options),
    }));

  const auth =
    req.auth.type === "bearer"
      ? { type: "bearer" as const, token: interpolateTemplate(req.auth.token, vars, options) }
      : req.auth.type === "basic"
        ? {
            type: "basic" as const,
            username: interpolateTemplate(req.auth.username, vars, options),
            password: interpolateTemplate(req.auth.password, vars, options),
          }
        : req.auth.type === "api_key"
          ? {
              type: "api_key" as const,
              key: interpolateTemplate(req.auth.key, vars, options),
              value: interpolateTemplate(req.auth.value, vars, options),
              in_location: req.auth.in_location,
            }
          : req.auth.type === "aws_sigv4"
            ? {
                type: "aws_sigv4" as const,
                access_key: interpolateTemplate(req.auth.access_key, vars, options),
                secret_key: interpolateTemplate(req.auth.secret_key, vars, options),
                region: interpolateTemplate(req.auth.region, vars, options),
                service: interpolateTemplate(req.auth.service, vars, options),
                session_token: interpolateTemplate(req.auth.session_token, vars, options),
              }
            : req.auth.type === "jwt_bearer"
              ? {
                  type: "jwt_bearer" as const,
                  secret: interpolateTemplate(req.auth.secret, vars, options),
                  algorithm: req.auth.algorithm,
                  payload: interpolateTemplate(req.auth.payload, vars, options),
                  header_prefix: req.auth.header_prefix,
                  in_location: req.auth.in_location,
                  query_param: interpolateTemplate(req.auth.query_param, vars, options),
                }
              : req.auth.type === "digest"
                ? {
                    type: "digest" as const,
                    username: interpolateTemplate(req.auth.username, vars, options),
                    password: interpolateTemplate(req.auth.password, vars, options),
                    realm: interpolateTemplate(req.auth.realm, vars, options),
                    algorithm: req.auth.algorithm,
                  }
                : req.auth.type === "hawk"
                  ? {
                      type: "hawk" as const,
                      id: interpolateTemplate(req.auth.id, vars, options),
                      key: interpolateTemplate(req.auth.key, vars, options),
                      algorithm: req.auth.algorithm,
                      ext: interpolateTemplate(req.auth.ext, vars, options),
                    }
                  : req.auth.type === "ntlm"
                    ? {
                        type: "ntlm" as const,
                        username: interpolateTemplate(req.auth.username, vars, options),
                        password: interpolateTemplate(req.auth.password, vars, options),
                        domain: interpolateTemplate(req.auth.domain, vars, options),
                        workstation: interpolateTemplate(req.auth.workstation, vars, options),
                      }
                    : req.auth.type === "oauth1"
                      ? {
                          type: "oauth1" as const,
                          consumerKey: interpolateTemplate(req.auth.consumerKey, vars, options),
                          consumerSecret: interpolateTemplate(req.auth.consumerSecret, vars, options),
                          token: interpolateTemplate(req.auth.token, vars, options),
                          tokenSecret: interpolateTemplate(req.auth.tokenSecret, vars, options),
                          signatureMethod: req.auth.signatureMethod,
                          realm: interpolateTemplate(req.auth.realm, vars, options),
                        }
                      : req.auth.type === "akamai_edgegrid"
                        ? {
                            type: "akamai_edgegrid" as const,
                            clientToken: interpolateTemplate(req.auth.clientToken, vars, options),
                            clientSecret: interpolateTemplate(req.auth.clientSecret, vars, options),
                            accessToken: interpolateTemplate(req.auth.accessToken, vars, options),
                            headersToSign: interpolateTemplate(req.auth.headersToSign, vars, options),
                          }
                        : req.auth.type === "inherit"
                          ? { type: "inherit" as const }
                          : { type: "none" as const };

  const body =
    req.body.mode === "json"
      ? { mode: "json" as const, content: interpolateTemplate(req.body.content, vars, options) }
      : req.body.mode === "raw"
        ? {
            mode: "raw" as const,
            content: interpolateTemplate(req.body.content, vars, options),
            content_type: interpolateTemplate(req.body.content_type, vars, options),
          }
        : req.body.mode === "form"
          ? { mode: "form" as const, fields: mapKv(req.body.fields) }
          : req.body.mode === "multipart"
            ? {
                mode: "multipart" as const,
                fields: req.body.fields.map((f) => ({
                  ...f,
                  key: interpolateTemplate(f.key, vars, options),
                  value: interpolateTemplate(f.value, vars, options),
                  contentType: interpolateTemplate(f.contentType, vars, options),
                })),
              }
            : req.body.mode === "graphql"
              ? {
                  mode: "graphql" as const,
                  query: interpolateTemplate(req.body.query, vars, options),
                  variables: interpolateTemplate(req.body.variables, vars, options),
                }
              : { mode: "none" as const };

  return {
    ...req,
    url: interpolateTemplate(req.url, vars, options),
    pathParams: mapKv(req.pathParams ?? []),
    params: mapKv(req.params),
    headers: mapKv(req.headers),
    auth,
    body,
  };
}
