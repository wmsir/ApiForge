import type { EnvVariable, HttpRequestSpec } from "../types/api";

export interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signature: string;
  issuedAt: string | null;
  expiresAt: string | null;
  notBefore: string | null;
  status: "valid" | "expired" | "not_yet_valid" | "no_exp";
}

function base64UrlToBytes(segment: string): Uint8Array {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function encodeBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function decodeBase64Utf8(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  return new TextDecoder("utf-8", { fatal: false }).decode(base64UrlToBytes(trimmed));
}

export function encodeUrlSafe(input: string): string {
  return encodeURIComponent(input);
}

export function decodeUrlSafe(input: string): string {
  return decodeURIComponent(input.replace(/\+/g, " "));
}

function formatEpochSec(val: unknown): string | null {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  const d = new Date(val * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function decodeJwt(rawToken: string): DecodedJwt | null {
  const cleaned = rawToken.trim().replace(/^Bearer\s+/i, "").trim();
  const parts = cleaned.split(".");
  if (parts.length < 2 || parts.length > 3) return null;
  try {
    const headerRaw = new TextDecoder().decode(base64UrlToBytes(parts[0] ?? ""));
    const payloadRaw = new TextDecoder().decode(base64UrlToBytes(parts[1] ?? ""));
    const headerParsed: unknown = JSON.parse(headerRaw);
    const payloadParsed: unknown = JSON.parse(payloadRaw);
    if (!headerParsed || typeof headerParsed !== "object" || Array.isArray(headerParsed)) return null;
    if (!payloadParsed || typeof payloadParsed !== "object" || Array.isArray(payloadParsed)) return null;
    const header = headerParsed as Record<string, unknown>;
    const payload = payloadParsed as Record<string, unknown>;
    const nowSec = Math.floor(Date.now() / 1000);
    const exp = typeof payload.exp === "number" ? payload.exp : null;
    const nbf = typeof payload.nbf === "number" ? payload.nbf : null;
    let status: DecodedJwt["status"] = "no_exp";
    if (exp !== null) {
      if (nowSec >= exp) status = "expired";
      else if (nbf !== null && nowSec < nbf) status = "not_yet_valid";
      else status = "valid";
    } else if (nbf !== null && nowSec < nbf) {
      status = "not_yet_valid";
    }
    return {
      header,
      payload,
      signature: parts[2] ?? "",
      issuedAt: formatEpochSec(payload.iat),
      expiresAt: formatEpochSec(payload.exp),
      notBefore: formatEpochSec(payload.nbf),
      status,
    };
  } catch {
    return null;
  }
}

export interface ParsedTimestamp {
  unixSec: number;
  unixMs: number;
  isoUtc: string;
  localText: string;
}

export function parseTimestampInput(raw: string): ParsedTimestamp | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let ms: number;
  if (/^-?\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return null;
    ms = Math.abs(num) >= 1e11 ? num : num * 1000;
  } else {
    ms = Date.parse(trimmed);
  }
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return {
    unixSec: Math.floor(ms / 1000),
    unixMs: Math.round(ms),
    isoUtc: d.toISOString(),
    localText: d.toLocaleString(),
  };
}

export interface TemplateVarRef {
  name: string;
  resolved: boolean;
  secret: boolean;
  value: string;
}

function collectVarNames(text: string, out: Set<string>): void {
  if (!text || !text.includes("{{")) return;
  const re = /\{\{\s*([^}]+?)\s*\}\}/g;
  let match = re.exec(text);
  while (match !== null) {
    const key = (match[1] ?? "").trim();
    if (key && !key.startsWith("$")) out.add(key);
    match = re.exec(text);
  }
}

export function findTemplateVarRefs(
  req: HttpRequestSpec,
  envVars: EnvVariable[]
): TemplateVarRef[] {
  const names = new Set<string>();
  collectVarNames(req.url, names);
  for (const p of req.pathParams ?? []) {
    if (p.enabled) collectVarNames(p.value, names);
  }
  for (const p of req.params) {
    if (p.enabled) {
      collectVarNames(p.key, names);
      collectVarNames(p.value, names);
    }
  }
  for (const h of req.headers) {
    if (h.enabled) {
      collectVarNames(h.key, names);
      collectVarNames(h.value, names);
    }
  }
  if (req.auth.type === "bearer") collectVarNames(req.auth.token, names);
  else if (req.auth.type === "basic") {
    collectVarNames(req.auth.username, names);
    collectVarNames(req.auth.password, names);
  } else if (req.auth.type === "api_key") {
    collectVarNames(req.auth.key, names);
    collectVarNames(req.auth.value, names);
  } else if (req.auth.type === "aws_sigv4") {
    collectVarNames(req.auth.access_key, names);
    collectVarNames(req.auth.secret_key, names);
    collectVarNames(req.auth.region, names);
    collectVarNames(req.auth.service, names);
    collectVarNames(req.auth.session_token, names);
  } else if (req.auth.type === "jwt_bearer") {
    collectVarNames(req.auth.secret, names);
    collectVarNames(req.auth.payload, names);
    collectVarNames(req.auth.query_param, names);
  } else if (req.auth.type === "digest") {
    collectVarNames(req.auth.username, names);
    collectVarNames(req.auth.password, names);
    collectVarNames(req.auth.realm, names);
  } else if (req.auth.type === "hawk") {
    collectVarNames(req.auth.id, names);
    collectVarNames(req.auth.key, names);
    collectVarNames(req.auth.ext, names);
  } else if (req.auth.type === "ntlm") {
    collectVarNames(req.auth.username, names);
    collectVarNames(req.auth.password, names);
    collectVarNames(req.auth.domain, names);
    collectVarNames(req.auth.workstation, names);
  }
  if (req.body.mode === "json" || req.body.mode === "raw") collectVarNames(req.body.content, names);
  else if (req.body.mode === "graphql") {
    collectVarNames(req.body.query, names);
    collectVarNames(req.body.variables, names);
  } else if (req.body.mode === "form" || req.body.mode === "multipart") {
    for (const f of req.body.fields) {
      if (f.enabled) {
        collectVarNames(f.key, names);
        collectVarNames(f.value, names);
      }
    }
  }

  const map = new Map<string, EnvVariable>();
  for (const v of envVars) {
    if (v.enabled && v.key.trim()) map.set(v.key.trim(), v);
  }
  return Array.from(names).map((name) => {
    const found = map.get(name);
    return {
      name,
      resolved: Boolean(found),
      secret: Boolean(found?.secret),
      value: found ? (found.secret ? "••••••••" : found.value) : "",
    };
  });
}
