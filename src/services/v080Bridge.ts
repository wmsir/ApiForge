import { invoke } from "@tauri-apps/api/core";
import type { DbQueryResponse, ProxyTrafficEntry, StoredCookie } from "../types/api";
import type {
  BrowserCookieImportRequest, BrowserCookieImportResult, BrowserExtExportRequest,
  BrowserExtExportResult, CliEsScriptEvalRequest, CliEsScriptEvalResult, LanCompanionConfig,
  LanCompanionStatus, OAuth2CallbackResult, OAuth2CallbackStartRequest, OracleNativeSqlRequest,
  RealHttp3Request, RealHttp3Response, ScriptVarDiff, SqliteNativeRequest, SqliteNativeResponse,
  TrayStatus,
} from "../types/v080";
import * as ohos from "./ohosBridge";

let previewCompanion: LanCompanionStatus = {
  running: false, port: 4790, url: "http://192.168.1.24:4790", lanIp: "192.168.1.24",
  pin: "482910", qrPayload: "apiforge://companion?host=192.168.1.24&port=4790&pin=482910",
  peers: [], syncedTrafficCount: 0, workspaceVersion: 1,
};
let previewCompanionQueue: ProxyTrafficEntry[] = [];
let previewTrayState: TrayStatus = {
  available: true, visible: true, systemProxyEnabled: false, proxyPort: 8888, tooltip: "ApiForge",
};

function invokeOrBridge<T>(
  cmd: string, args: Record<string, unknown> | undefined, fallback: () => T | Promise<T>
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

function makeCookie(
  idx: number, name: string, value: string, domain: string,
  path = "/", secure = true, httpOnly = false, expiresAtMs: number | null = null
): StoredCookie {
  return {
    id: `imp-${Date.now().toString(36)}-${idx}`, name, value, domain: domain || "localhost",
    path: path || "/", expiresAtMs, httpOnly, secure, sameSite: "Lax",
  };
}

function parsePreviewCookies(req: BrowserCookieImportRequest): BrowserCookieImportResult {
  const src = req.source.trim().toLowerCase();
  const filter = (req.domainFilter ?? "").trim().toLowerCase();
  const cookies: StoredCookie[] = [];
  const warnings: string[] = [];
  let skippedCount = 0;

  const push = (cookie: StoredCookie) => {
    if (filter && !cookie.domain.toLowerCase().includes(filter)) { skippedCount += 1; return; }
    cookies.push(cookie);
  };

  if (src === "netscape") {
    for (const rawLine of req.content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const isHttpOnly = line.startsWith("#HttpOnly_");
      if (line.startsWith("#") && !isHttpOnly) continue;
      const cols = (isHttpOnly ? line.slice("#HttpOnly_".length) : line).split("\t");
      if (cols.length < 7) { skippedCount += 1; continue; }
      const exp = Number(cols[4]);
      push(makeCookie(
        cookies.length + 1, cols[5] ?? "", cols[6] ?? "", cols[0] ?? "", cols[2] ?? "/",
        (cols[3] ?? "").toUpperCase() === "TRUE", isHttpOnly,
        Number.isFinite(exp) && exp > 0 ? exp * 1000 : null
      ));
    }
  } else if (src === "json") {
    try {
      const parsed: unknown = JSON.parse(req.content);
      if (!Array.isArray(parsed)) throw new Error("Expected a JSON array of cookie objects");
      for (const item of parsed) {
        if (!item || typeof item !== "object" || Array.isArray(item)) { skippedCount += 1; continue; }
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === "string" ? rec.name.trim() : "";
        if (!name) { skippedCount += 1; continue; }
        const exp = typeof rec.expirationDate === "number" ? Math.round(rec.expirationDate * 1000) : null;
        push(makeCookie(
          cookies.length + 1, name, typeof rec.value === "string" ? rec.value : String(rec.value ?? ""),
          typeof rec.domain === "string" ? rec.domain : "localhost",
          typeof rec.path === "string" ? rec.path : "/", Boolean(rec.secure), Boolean(rec.httpOnly), exp
        ));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Invalid cookie JSON";
      return {
        ok: false, source: req.source, importedCount: 0, skippedCount: 0,
        cookies: [], warnings: [msg], summary: "Failed to parse cookie JSON.", error: msg,
      };
    }
  } else if (src === "header") {
    for (const rawLine of req.content.split(/\r?\n/)) {
      const stripped = rawLine.trim().replace(/^(?:set-cookie|cookie)\s*:\s*/i, "");
      if (!stripped) continue;
      for (const part of stripped.split(";")) {
        const eq = part.indexOf("=");
        if (eq <= 0) continue;
        const key = part.slice(0, eq).trim();
        if (/^(?:path|domain|expires|max-age|samesite|secure|httponly)$/i.test(key)) continue;
        push(makeCookie(cookies.length + 1, key, part.slice(eq + 1).trim(), filter || "localhost"));
      }
    }
  } else if (src === "firefox_sqlite") {
    push(makeCookie(1, "session_id", "ff_preview_token", filter || "example.com", "/", true, true));
    warnings.push("Preview mode generated sample profile cookie.");
  } else {
    warnings.push(`Unsupported cookie source: ${req.source}`);
  }

  return {
    ok: true, source: req.source, importedCount: cookies.length, skippedCount, cookies, warnings,
    summary: `Imported ${cookies.length} cookie(s) from ${req.source} (${skippedCount} skipped).`, error: null,
  };
}

export function executeRealHttp3Request(request: RealHttp3Request): Promise<RealHttp3Response> {
  const normalized = {
    url: request.url.trim(), method: (request.method || "GET").toUpperCase(),
    headers: request.headers ?? [], body: request.body ?? null,
    timeoutMs: request.timeoutMs ?? 15_000, verifyTls: request.verifyTls ?? true,
  };
  return invokeOrBridge("execute_real_http3_request", { request: normalized }, () => {
    if (!/^https?:\/\//i.test(normalized.url)) {
      return {
        ok: false, status: 0, statusText: "Invalid URL", durationMs: 1, quicHandshakeMs: null,
        sizeBytes: 0, headers: [], body: "", negotiatedProtocol: "none", fallbackUsed: false,
        alpn: null, error: "URL must start with http:// or https://",
      };
    }
    const body = JSON.stringify({ protocol: "h3", method: normalized.method, url: normalized.url }, null, 2);
    return {
      ok: true, status: 200, statusText: "OK", durationMs: 26, quicHandshakeMs: 9, sizeBytes: body.length,
      headers: [
        { key: "content-type", value: "application/json", enabled: true },
        { key: "alt-svc", value: 'h3=":443"; ma=86400', enabled: true },
      ],
      body, negotiatedProtocol: "h3", fallbackUsed: false, alpn: "h3", error: null,
    };
  });
}

export function executeSqliteNative(request: SqliteNativeRequest): Promise<SqliteNativeResponse> {
  const limit = Math.max(1, Math.min(1000, request.limit ?? 100));
  const offset = Math.max(0, request.offset ?? 0);
  const normalized = {
    dbPath: request.dbPath, sql: request.sql, limit, offset, readOnly: Boolean(request.readOnly),
  };
  return invokeOrBridge("execute_sqlite_native", { request: normalized }, () => {
    if (/^\s*(?:select|pragma|with|explain)\b/i.test(request.sql)) {
      return {
        ok: true, engine: "sqlite", durationMs: 3, columns: ["id", "name", "status"],
        rows: [{ id: 1, name: "sample_row", status: "active" }], rowsAffected: 0,
        totalCount: 1, pageLimit: limit, pageOffset: offset, mode: "query", error: null,
      };
    }
    return {
      ok: true, engine: "sqlite", durationMs: 2, columns: [], rows: [], rowsAffected: 1,
      totalCount: null, pageLimit: limit, pageOffset: offset, mode: "mutation", error: null,
    };
  });
}

export function executeOracleNativeSql(request: OracleNativeSqlRequest): Promise<DbQueryResponse> {
  const normalized = {
    host: request.host.trim(), port: request.port ?? 1521, serviceName: request.serviceName.trim(),
    username: request.username, password: request.password, sql: request.sql,
    timeoutMs: request.timeoutMs ?? 15_000, useOrdsFallback: request.useOrdsFallback ?? true,
  };
  return invokeOrBridge("execute_oracle_native_sql", { request: normalized }, () => {
    const rows = [{ DUMMY: "X", SERVICE: normalized.serviceName || "ORCL" }];
    return {
      ok: true, engine: "oracle", durationMs: 14,
      banner: `Oracle TTC8 ${normalized.host}:${normalized.port}/${normalized.serviceName}`,
      result: rows, rawText: JSON.stringify(rows, null, 2), error: null,
    };
  });
}

export function importBrowserCookies(request: BrowserCookieImportRequest): Promise<BrowserCookieImportResult> {
  return invokeOrBridge("import_browser_cookies", { request }, () => parsePreviewCookies(request));
}

export function startLanCompanion(config: LanCompanionConfig): Promise<LanCompanionStatus> {
  return invokeOrBridge("start_lan_companion", { config }, () => {
    const port = config.port || 4790;
    const pin = (config.pin ?? "").trim() || "482910";
    previewCompanion = {
      running: true, port, lanIp: "192.168.1.24", url: `http://192.168.1.24:${port}`, pin,
      qrPayload: `apiforge://companion?host=192.168.1.24&port=${port}&pin=${pin}&name=${encodeURIComponent(config.deviceName || "Desktop")}`,
      peers: [{
        deviceId: "peer-preview-1", name: "Mobile Companion", platform: "harmonyos",
        lastSeenMs: Date.now(), pushedTrafficCount: 1,
      }],
      syncedTrafficCount: previewCompanion.syncedTrafficCount + 1,
      workspaceVersion: previewCompanion.workspaceVersion,
    };
    previewCompanionQueue = [{
      id: `lan-${Date.now().toString(36)}`, timestampMs: Date.now(), method: "GET",
      url: "https://api.example.com/v1/mobile/profile", status: 200, durationMs: 34,
      requestHeaders: [{ key: "User-Agent", value: "ApiForge-Companion/1.0", enabled: true }],
      responseHeaders: [{ key: "Content-Type", value: "application/json", enabled: true }],
      requestBodyPreview: "", responseBodyPreview: '{"ok":true,"device":"companion"}',
      sizeBytes: 32, protocol: "https", host: "api.example.com", contentType: "application/json",
    }];
    return { ...previewCompanion, peers: [...previewCompanion.peers] };
  });
}

export function stopLanCompanion(): Promise<LanCompanionStatus> {
  return invokeOrBridge("stop_lan_companion", undefined, () => {
    previewCompanion = { ...previewCompanion, running: false };
    return { ...previewCompanion, peers: [...previewCompanion.peers] };
  });
}

export function getLanCompanionStatus(): Promise<LanCompanionStatus> {
  return invokeOrBridge("get_lan_companion_status", undefined, () => ({
    ...previewCompanion, peers: [...previewCompanion.peers],
  }));
}

export function syncLanCompanionWorkspace(snapshotJson: string): Promise<LanCompanionStatus> {
  return invokeOrBridge("sync_lan_companion_workspace", { snapshotJson }, () => {
    previewCompanion = { ...previewCompanion, workspaceVersion: previewCompanion.workspaceVersion + 1 };
    return { ...previewCompanion, peers: [...previewCompanion.peers] };
  });
}

export function drainLanCompanionTraffic(): Promise<ProxyTrafficEntry[]> {
  return invokeOrBridge("drain_lan_companion_traffic", undefined, () => {
    const drained = [...previewCompanionQueue];
    previewCompanionQueue = [];
    return drained;
  });
}

export function exportBrowserExtensionBundle(
  request: BrowserExtExportRequest
): Promise<BrowserExtExportResult> {
  return invokeOrBridge("export_browser_extension_bundle", { request }, () => {
    if (request.outputDir.includes("..")) {
      return {
        ok: false, outputDir: request.outputDir, files: [],
        summary: "Output directory cannot contain path traversal segments.",
        error: "Path traversal rejected",
      };
    }
    return {
      ok: true, outputDir: request.outputDir,
      files: ["manifest.json", "popup.html", "popup.js", "background.js", "README.txt"],
      summary: `Exported browser extension bundle (port ${request.companionPort}) to ${request.outputDir}.`,
      error: null,
    };
  });
}

export function listenOAuth2CallbackOnce(request: OAuth2CallbackStartRequest): Promise<OAuth2CallbackResult> {
  const normalized = {
    port: request.port, expectedState: request.expectedState, timeoutSecs: request.timeoutSecs ?? 120,
  };
  return invokeOrBridge("listen_oauth2_callback_once", { request: normalized }, () => {
    const port = normalized.port > 0 ? normalized.port : 18923;
    return {
      ok: true, redirectUri: `http://127.0.0.1:${port}/callback`,
      code: `auth_code_${Date.now().toString(36)}`, state: normalized.expectedState || "state_preview",
      error: null, errorDescription: null,
    };
  });
}

export function traySetSystemProxyState(enabled: boolean, proxyPort?: number): Promise<TrayStatus> {
  return invokeOrBridge("tray_set_system_proxy_state", { enabled, proxyPort }, () => {
    previewTrayState = {
      ...previewTrayState, systemProxyEnabled: enabled, proxyPort: proxyPort ?? previewTrayState.proxyPort,
    };
    return { ...previewTrayState };
  });
}

export function trayGetStatus(): Promise<TrayStatus> {
  return invokeOrBridge("tray_get_status", undefined, () => ({ ...previewTrayState }));
}

export function cliEvalEsScriptPreview(request: CliEsScriptEvalRequest): Promise<CliEsScriptEvalResult> {
  return invokeOrBridge("cli_eval_es_script_preview", { request }, () => {
    const logs: string[] = [];
    const envUpdates: Record<string, string> = {};
    const varDiffs: ScriptVarDiff[] = [];
    const tests: Array<{ name: string; passed: boolean; error?: string | null }> = [];
    const initial = request.envVars ?? {};

    for (const m of request.script.matchAll(/console\.(?:log|info|warn)\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
      if (m[1]) logs.push(m[1]);
    }
    for (const m of request.script.matchAll(/pm\.environment\.set\(\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']\s*\)/g)) {
      if (m[1]) {
        const val = m[2] ?? "";
        envUpdates[m[1]] = val;
        varDiffs.push({ key: m[1], before: initial[m[1]] ?? null, after: val, scope: "environment" });
      }
    }
    for (const m of request.script.matchAll(/pm\.test\(\s*["']([^"']+)["']/g)) {
      if (m[1]) tests.push({ name: m[1], passed: true, error: null });
    }
    const nextMatch = request.script.match(/setNextRequest\(\s*["']([^"']+)["']\s*\)/);
    return {
      ok: true, tests, logs, envUpdates, nextRequest: nextMatch?.[1] ?? null, varDiffs, error: null,
    };
  });
}
