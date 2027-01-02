import { invoke } from "@tauri-apps/api/core";
import type {
  MapLocalRule, MapRemoteRule, MapRulePreviewResult,
  ProxyMapBundle, TlsInspectRequest, TlsInspectResult,
} from "../types/v100";
import * as ohos from "./ohosBridge";

let previewMapBundle: ProxyMapBundle = { mapLocal: [], mapRemote: [] };

function invokeOrBridge<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T | Promise<T>
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

const cloneBundle = (b: ProxyMapBundle): ProxyMapBundle => ({
  mapLocal: b.mapLocal.map((r) => ({ ...r, headers: (r.headers ?? []).map((h) => ({ ...h })) })),
  mapRemote: b.mapRemote.map((r) => ({ ...r })),
});

function normalizeLocalRule(r: MapLocalRule, idx: number): MapLocalRule {
  const sc = r.statusCode;
  return {
    id: r.id?.trim() || `map-local-${idx + 1}`,
    name: r.name?.trim() || `Map Local #${idx + 1}`,
    enabled: Boolean(r.enabled),
    urlPattern: r.urlPattern.trim(),
    method: r.method?.trim().toUpperCase() || "",
    localPath: r.localPath.trim(),
    statusCode: typeof sc === "number" && Number.isFinite(sc) && sc >= 100 && sc <= 599 ? Math.round(sc) : null,
    contentType: r.contentType?.trim() || null,
    headers: (r.headers ?? []).map((h) => ({ key: h.key.trim(), value: h.value, enabled: Boolean(h.enabled) })),
  };
}

function normalizeRemoteRule(r: MapRemoteRule, idx: number): MapRemoteRule {
  const port = r.targetPort;
  const scheme = (r.targetScheme || "https").trim().toLowerCase().replace(/:$/, "");
  return {
    id: r.id?.trim() || `map-remote-${idx + 1}`,
    name: r.name?.trim() || `Map Remote #${idx + 1}`,
    enabled: Boolean(r.enabled),
    sourcePattern: r.sourcePattern.trim(),
    method: r.method?.trim().toUpperCase() || "",
    targetScheme: scheme === "http" ? "http" : "https",
    targetHost: r.targetHost.trim(),
    targetPort: typeof port === "number" && Number.isFinite(port) && port >= 1 && port <= 65535 ? Math.round(port) : null,
    targetPathPrefix: r.targetPathPrefix?.trim() || "",
    preserveQuery: r.preserveQuery !== false,
  };
}

const normalizeBundle = (b: ProxyMapBundle): ProxyMapBundle => ({
  mapLocal: (b.mapLocal ?? []).map(normalizeLocalRule),
  mapRemote: (b.mapRemote ?? []).map(normalizeRemoteRule),
});

function matchMethod(ruleMethod: string, reqMethod: string): boolean {
  const rm = ruleMethod.trim().toUpperCase();
  return !rm || rm === "*" || rm === "ALL" || rm === reqMethod.trim().toUpperCase();
}

function matchWildcard(pattern: string, text: string): boolean {
  const p = pattern.trim().toLowerCase();
  const t = text.trim().toLowerCase();
  if (!p) return false;
  let pi = 0, ti = 0, star = -1, mark = 0;
  while (ti < t.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === t[ti])) { pi += 1; ti += 1; }
    else if (pi < p.length && p[pi] === "*") { star = pi; mark = ti; pi += 1; }
    else if (star !== -1) { pi = star + 1; mark += 1; ti = mark; }
    else return false;
  }
  while (pi < p.length && p[pi] === "*") pi += 1;
  return pi === p.length;
}

const MIME_BY_EXT: Array<[string, string]> = [
  [".json", "application/json; charset=utf-8"],
  [".js", "application/javascript; charset=utf-8"],
  [".mjs", "application/javascript; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".htm", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".xml", "application/xml; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".txt", "text/plain; charset=utf-8"],
];

function inferMimeType(pathStr: string): string {
  const lower = pathStr.trim().toLowerCase();
  return MIME_BY_EXT.find(([ext]) => lower.endsWith(ext))?.[1] ?? "application/octet-stream";
}

function rewriteRemoteUrl(url: string, rule: MapRemoteRule): string {
  const scheme = rule.targetScheme === "http" ? "http:" : "https:";
  const portPart = rule.targetPort ? `:${rule.targetPort}` : "";
  const rawPrefix = rule.targetPathPrefix.trim().replace(/\/+$/, "");
  const prefix = rawPrefix ? (rawPrefix.startsWith("/") ? rawPrefix : `/${rawPrefix}`) : "";
  try {
    const parsed = new URL(url);
    const host = rule.targetHost.trim() || parsed.hostname;
    const origPath = parsed.pathname.startsWith("/") ? parsed.pathname : `/${parsed.pathname}`;
    const finalPath = prefix ? `${prefix}${origPath === "/" ? "" : origPath}` : origPath;
    return `${scheme}//${host}${portPart}${finalPath}${rule.preserveQuery ? parsed.search : ""}`;
  } catch {
    return `${scheme}//${rule.targetHost.trim()}${portPart}${prefix}`;
  }
}

function previewMatchRule(url: string, method: string, bundle: ProxyMapBundle): MapRulePreviewResult {
  const cleanUrl = url.trim();
  const cleanMethod = method.trim().toUpperCase() || "GET";
  for (const r of bundle.mapLocal) {
    if (!r.enabled || !r.urlPattern || !r.localPath || !matchMethod(r.method, cleanMethod)) continue;
    if (matchWildcard(r.urlPattern, cleanUrl)) {
      const status = r.statusCode ?? 200;
      const mime = r.contentType?.trim() || inferMimeType(r.localPath);
      return {
        matched: true, kind: "map_local", ruleId: r.id, ruleName: r.name,
        target: r.localPath, statusCode: status, contentType: mime,
        detail: `Matched Map Local "${r.name}" -> ${r.localPath} (HTTP ${status})`,
      };
    }
  }
  for (const r of bundle.mapRemote) {
    if (!r.enabled || !r.sourcePattern || !r.targetHost || !matchMethod(r.method, cleanMethod)) continue;
    if (matchWildcard(r.sourcePattern, cleanUrl)) {
      const target = rewriteRemoteUrl(cleanUrl, r);
      return {
        matched: true, kind: "map_remote", ruleId: r.id, ruleName: r.name,
        target, statusCode: null, contentType: null,
        detail: `Matched Map Remote "${r.name}" -> ${target}`,
      };
    }
  }
  return {
    matched: false, kind: null, ruleId: null, ruleName: null, target: null,
    statusCode: null, contentType: null, detail: "No enabled Map Local or Map Remote rule matched.",
  };
}

function sanitizeHost(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    try { return new URL(trimmed).hostname; } catch {
      return trimmed.replace(/^https?:\/\//i, "").split("/")[0]?.split(":")[0] ?? "";
    }
  }
  return trimmed.split("/")[0]?.split(":")[0] ?? "";
}

function previewInspectTls(request: TlsInspectRequest): TlsInspectResult {
  const host = sanitizeHost(request.host);
  const p = request.port;
  const port = typeof p === "number" && Number.isFinite(p) && p >= 1 && p <= 65535 ? Math.round(p) : 443;
  if (!host) {
    return {
      ok: false, host: "", port, tlsVersion: "", cipherSuite: "", alpn: null,
      handshakeMs: 0, chain: [], error: "Host is required for TLS certificate inspection.",
    };
  }
  const sni = request.sni?.trim() || host;
  const now = Date.now();
  const notBefore = new Date(now - 30 * 86_400_000).toISOString();
  const notAfter = new Date(now + 89 * 86_400_000).toISOString();
  return {
    ok: true, host, port, tlsVersion: "TLSv1.3", cipherSuite: "TLS13_AES_256_GCM_SHA384",
    alpn: "h2", handshakeMs: 38, error: null,
    chain: [
      {
        subject: `CN=${sni}, O=Preview Endpoint`, issuer: "CN=Preview Intermediate CA, O=ApiForge Trust",
        sans: [sni, `*.${sni}`], notBefore, notAfter, daysRemaining: 89, expired: false,
        serialHex: "04:9A:2F:7C:11:E8:00:5D", signatureAlgorithm: "ecdsa-with-SHA256", isCa: false,
        sha256Fingerprint: "A1:B2:C3:D4:E5:F6:07:18:29:3A:4B:5C:6D:7E:8F:90:12:34:56:78:9A:BC:DE:F0:11:22:33:44:55:66:77:88",
      },
      {
        subject: "CN=Preview Intermediate CA, O=ApiForge Trust", issuer: "CN=Preview Root CA, O=ApiForge Trust",
        sans: [], notBefore, notAfter: new Date(now + 1825 * 86_400_000).toISOString(),
        daysRemaining: 1825, expired: false, serialHex: "01:00:00:00:00:00:00:01",
        signatureAlgorithm: "sha256WithRSAEncryption", isCa: true,
        sha256Fingerprint: "FF:EE:DD:CC:BB:AA:99:88:77:66:55:44:33:22:11:00:FE:DC:BA:98:76:54:32:10:AA:BB:CC:DD:EE:FF:00:11",
      },
    ],
  };
}

export function proxyGetMapRules(): Promise<ProxyMapBundle> {
  return invokeOrBridge("proxy_get_map_rules", undefined, () => cloneBundle(previewMapBundle));
}

export function proxySaveMapRules(bundle: ProxyMapBundle): Promise<ProxyMapBundle> {
  const normalized = normalizeBundle(bundle);
  return invokeOrBridge("proxy_save_map_rules", { bundle: normalized }, () => {
    previewMapBundle = cloneBundle(normalized);
    return cloneBundle(previewMapBundle);
  });
}

export function proxyTestMapRule(
  url: string, method: string, bundle?: ProxyMapBundle
): Promise<MapRulePreviewResult> {
  const payloadBundle = bundle ? normalizeBundle(bundle) : null;
  return invokeOrBridge(
    "proxy_test_map_rule",
    { url: url.trim(), method: method.trim().toUpperCase() || "GET", bundle: payloadBundle },
    () => previewMatchRule(url, method, payloadBundle ?? previewMapBundle)
  );
}

export function inspectTlsCertificate(request: TlsInspectRequest): Promise<TlsInspectResult> {
  const normalized: TlsInspectRequest = {
    host: sanitizeHost(request.host),
    port: request.port ?? 443,
    timeoutMs: request.timeoutMs ?? 6000,
    sni: request.sni?.trim() || null,
  };
  return invokeOrBridge("inspect_tls_certificate", { request: normalized }, () => previewInspectTls(normalized));
}
