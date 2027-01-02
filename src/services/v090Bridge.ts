import { invoke } from "@tauri-apps/api/core";
import type { ProxyTrafficEntry, StoredCookie } from "../types/api";
import type {
  DnsHostRule, DnsResolvePreview, GrpcCaptureDecodeRequest, GrpcCaptureDecodeResult,
  ProxyCookieSyncResult, TunRouteApplyRequest, TunRouteStatus,
} from "../types/v090";
import { decodeProtobufBytes } from "../utils/protobufDecode";
import * as ohos from "./ohosBridge";

let previewDnsRules: DnsHostRule[] = [];
let previewTunState: TunRouteStatus = {
  active: false, platform: "preview", listenPort: 8899, dryRun: true,
  appliedCommands: [], rollbackCommands: [], output: "TUN route guard is idle.", warning: null,
};

function invokeOrBridge<T>(
  cmd: string, args: Record<string, unknown> | undefined, fallback: () => T | Promise<T>
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

function matchHostGlob(pattern: string, host: string): boolean {
  const p = pattern.trim().toLowerCase();
  const h = host.trim().toLowerCase();
  if (!p || !h) return false;
  if (p === h) return true;
  if (p.startsWith("*.")) {
    const suffix = p.slice(1);
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  const parts = p.split("*");
  if (parts.length === 1) return false;
  let idx = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (!part) continue;
    if (i === 0) {
      if (!h.startsWith(part)) return false;
      idx = part.length;
    } else if (i === parts.length - 1) {
      if (!h.endsWith(part) || h.length - part.length < idx) return false;
      idx = h.length;
    } else {
      const found = h.indexOf(part, idx);
      if (found < 0) return false;
      idx = found + part.length;
    }
  }
  return true;
}

function decodeBase64Strict(raw: string): Uint8Array | null {
  const cleaned = raw.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;
  const pad = (4 - (cleaned.length % 4)) % 4;
  try {
    const bin = atob(cleaned + "=".repeat(pad));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function parseProtoFieldMap(protoSource?: string | null, messageType?: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!protoSource?.trim()) return map;
  let scope = protoSource;
  if (messageType?.trim()) {
    const target = messageType.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = protoSource.match(new RegExp(`message\\s+${target}\\s*\\{([\\s\\S]*?)\\}`, "m"));
    if (m?.[1]) scope = m[1];
  }
  const fieldRe = /\b(?:repeated\s+|optional\s+|required\s+)?[A-Za-z_][A-Za-z0-9_.<>]*\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)\s*(?:\[[^\]]*\])?\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = fieldRe.exec(scope)) !== null) {
    if (match[1] && match[2] && !map.has(match[2])) map.set(match[2], match[1]);
  }
  return map;
}

function remapDecodedFields(val: unknown, fieldMap: Map<string, string>): unknown {
  if (fieldMap.size === 0 || !val || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map((item) => remapDecodedFields(item, fieldMap));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    out[fieldMap.get(k) ?? k] = remapDecodedFields(v, fieldMap);
  }
  return out;
}

function previewDecodeGrpc(req: GrpcCaptureDecodeRequest): GrpcCaptureDecodeResult {
  const warnings: string[] = [];
  const bytes = decodeBase64Strict(req.bodyBase64);
  if (!bytes) {
    return {
      ok: false, compressed: false, frameCount: 0, totalBytes: 0,
      decodedMessages: [], prettyJson: "", warnings, error: "Invalid Base64 payload.",
    };
  }
  const enc = (req.contentEncoding ?? "").trim().toLowerCase();
  const res = decodeProtobufBytes(bytes);
  if (!res.ok) {
    return {
      ok: false, compressed: Boolean(res.compressed || enc === "gzip" || enc === "deflate"),
      frameCount: 0, totalBytes: bytes.length, decodedMessages: [], prettyJson: "",
      warnings, error: res.error ?? "Failed to decode binary wire payload.",
    };
  }
  const fieldMap = parseProtoFieldMap(req.protoSource, req.messageType);
  if (req.protoSource?.trim() && fieldMap.size === 0) {
    warnings.push("No matching field definitions found in provided schema text.");
  }
  const rawList = Array.isArray(res.value) ? res.value : [res.value ?? {}];
  const decodedMessages = rawList.map((m) => remapDecodedFields(m, fieldMap));
  const display = decodedMessages.length === 1 ? decodedMessages[0] : decodedMessages;
  return {
    ok: true, compressed: Boolean(res.compressed), frameCount: res.frameCount ?? decodedMessages.length,
    totalBytes: bytes.length, decodedMessages, prettyJson: JSON.stringify(display, null, 2),
    warnings, error: null,
  };
}

function extractHostFromEntry(entry: ProxyTrafficEntry): string {
  if (entry.host?.trim()) return entry.host.trim().toLowerCase();
  try { return new URL(entry.url).hostname.toLowerCase(); } catch { return "localhost"; }
}

function parseSetCookieLine(raw: string, fallbackHost: string, idSeed: number): StoredCookie | null {
  const parts = raw.split(";").map((p) => p.trim()).filter(Boolean);
  const first = parts[0];
  if (!first) return null;
  const eq = first.indexOf("=");
  if (eq <= 0) return null;
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  if (!name) return null;
  let domain = fallbackHost;
  let path = "/";
  let httpOnly = false;
  let secure = false;
  let sameSite = "Lax";
  let expiresAtMs: number | null = null;
  for (let i = 1; i < parts.length; i++) {
    const attr = parts[i] ?? "";
    const aEq = attr.indexOf("=");
    const k = (aEq >= 0 ? attr.slice(0, aEq) : attr).trim().toLowerCase();
    const v = aEq >= 0 ? attr.slice(aEq + 1).trim() : "";
    if (k === "domain" && v) domain = v.replace(/^\./, "").toLowerCase();
    else if (k === "path" && v) path = v;
    else if (k === "httponly") httpOnly = true;
    else if (k === "secure") secure = true;
    else if (k === "samesite" && v) sameSite = v;
    else if (k === "max-age") {
      const sec = Number(v);
      if (Number.isFinite(sec)) expiresAtMs = Date.now() + sec * 1000;
    } else if (k === "expires" && expiresAtMs === null) {
      const ts = Date.parse(v);
      if (Number.isFinite(ts)) expiresAtMs = ts;
    }
  }
  return {
    id: `pxc-${Date.now().toString(36)}-${idSeed}`,
    name, value, domain, path, expiresAtMs, httpOnly, secure, sameSite,
  };
}

function previewSyncCookies(entries: ProxyTrafficEntry[]): ProxyCookieSyncResult {
  const dedup = new Map<string, StoredCookie>();
  let seq = 0;
  for (const entry of entries) {
    const host = extractHostFromEntry(entry);
    for (const h of entry.responseHeaders ?? []) {
      if (!h.enabled || h.key.trim().toLowerCase() !== "set-cookie") continue;
      const parsed = parseSetCookieLine(h.value, host, ++seq);
      if (parsed) dedup.set(`${parsed.domain}|${parsed.path}|${parsed.name}`, parsed);
    }
    for (const h of entry.requestHeaders ?? []) {
      if (!h.enabled || h.key.trim().toLowerCase() !== "cookie") continue;
      for (const pair of h.value.split(";")) {
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (!name) continue;
        const key = `${host}|/|${name}`;
        if (!dedup.has(key)) {
          dedup.set(key, {
            id: `pxc-${Date.now().toString(36)}-${++seq}`, name, value, domain: host, path: "/",
            expiresAtMs: null, httpOnly: false, secure: entry.url.startsWith("https://"), sameSite: "Lax",
          });
        }
      }
    }
  }
  const cookies = Array.from(dedup.values());
  return {
    ok: true, scannedEntries: entries.length, extractedCount: cookies.length, cookies,
    summary: `Synced ${cookies.length} unique cookie(s) from ${entries.length} captured entry(ies).`,
  };
}

export function listDnsHostRules(): Promise<DnsHostRule[]> {
  return invokeOrBridge("list_dns_host_rules", undefined, () => previewDnsRules.map((r) => ({ ...r })));
}

export function saveDnsHostRules(rules: DnsHostRule[]): Promise<DnsHostRule[]> {
  const normalized = rules.map((r) => ({
    ...r, pattern: r.pattern.trim(), targetIp: r.targetIp.trim(),
    portOverride: r.portOverride ?? null, comment: r.comment ?? "",
  }));
  return invokeOrBridge("save_dns_host_rules", { rules: normalized }, () => {
    previewDnsRules = normalized.map((r) => ({ ...r }));
    return previewDnsRules.map((r) => ({ ...r }));
  });
}

export function resolveDnsHostPreview(host: string, port = 443): Promise<DnsResolvePreview> {
  const cleanHost = host.trim();
  const safePort = Number.isFinite(port) && port > 0 ? Math.min(65535, Math.round(port)) : 443;
  return invokeOrBridge("resolve_dns_host_preview", { host: cleanHost, port: safePort }, () => {
    const matched = previewDnsRules.find((r) => r.enabled && matchHostGlob(r.pattern, cleanHost));
    if (!matched) {
      return {
        host: cleanHost, port: safePort, matched: false,
        resolvedIp: null, resolvedPort: safePort, matchedRuleId: null, pattern: null,
      };
    }
    return {
      host: cleanHost, port: safePort, matched: true, resolvedIp: matched.targetIp,
      resolvedPort: matched.portOverride ?? safePort, matchedRuleId: matched.id, pattern: matched.pattern,
    };
  });
}

export function decodeCapturedGrpcBody(request: GrpcCaptureDecodeRequest): Promise<GrpcCaptureDecodeResult> {
  return invokeOrBridge("decode_captured_grpc_body", { request }, () => previewDecodeGrpc(request));
}

export function syncCookiesFromProxyTraffic(entries: ProxyTrafficEntry[]): Promise<ProxyCookieSyncResult> {
  return invokeOrBridge("sync_cookies_from_proxy_traffic", { entries }, () => previewSyncCookies(entries));
}

export function applyTunRoutes(request: TunRouteApplyRequest): Promise<TunRouteStatus> {
  const normalized: TunRouteApplyRequest = {
    listenPort: Math.max(1, Math.min(65535, Math.round(request.listenPort || 8899))),
    includeProcesses: request.includeProcesses.map((p) => p.trim()).filter(Boolean),
    dryRun: Boolean(request.dryRun),
  };
  return invokeOrBridge("apply_tun_routes", { request: normalized }, () => {
    const procNote = normalized.includeProcesses.length > 0 ? ` --processes ${normalized.includeProcesses.join(",")}` : "";
    const appliedCommands = [
      `route add 0.0.0.0 mask 128.0.0.0 127.0.0.1 metric 5 # proxy:${normalized.listenPort}${procNote}`,
      `netsh interface ip set dns "ApiForgeTUN" static 127.0.0.1`,
    ];
    const rollbackCommands = [
      `route delete 0.0.0.0 mask 128.0.0.0 127.0.0.1`,
      `netsh interface ip set dns "ApiForgeTUN" dhcp`,
    ];
    previewTunState = {
      active: !normalized.dryRun, platform: "preview", listenPort: normalized.listenPort,
      dryRun: normalized.dryRun, appliedCommands, rollbackCommands,
      output: normalized.dryRun
        ? `Dry-run generated ${appliedCommands.length} route command(s) for port ${normalized.listenPort}.`
        : `Applied TUN route rules for port ${normalized.listenPort} (preview).`,
      warning: normalized.dryRun ? "Dry-run mode: no OS routes were modified." : null,
    };
    return { ...previewTunState, appliedCommands: [...appliedCommands], rollbackCommands: [...rollbackCommands] };
  });
}

export function rollbackTunRoutes(): Promise<TunRouteStatus> {
  return invokeOrBridge("rollback_tun_routes", undefined, () => {
    previewTunState = { ...previewTunState, active: false, output: "Rolled back TUN routes cleanly.", warning: null };
    return {
      ...previewTunState,
      appliedCommands: [...previewTunState.appliedCommands],
      rollbackCommands: [...previewTunState.rollbackCommands],
    };
  });
}

export function getTunRouteStatus(): Promise<TunRouteStatus> {
  return invokeOrBridge("get_tun_route_status", undefined, () => ({
    ...previewTunState,
    appliedCommands: [...previewTunState.appliedCommands],
    rollbackCommands: [...previewTunState.rollbackCommands],
  }));
}
