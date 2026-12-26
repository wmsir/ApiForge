import { invoke } from "@tauri-apps/api/core";
import type { ProxyTrafficEntry } from "../types/api";
import type { TeamHubSyncRequest, TeamHubSyncResult } from "../types/v040";
import type {
  AiAssistRequest, AiAssistResponse, AmqpActionRequest, AmqpActionResponse,
  BrowserLaunchRequest, BrowserLaunchResult, CaptureImportRequest, CaptureImportResult,
  GraphqlSubEvent, GraphqlSubOpenRequest, GraphqlSubStatus, Http3RequestSpec, Http3ResponseData,
  MockExpectationRule, SshTunnelConfig, SshTunnelStatus, StompActionRequest, StompActionResponse,
  TeamHubRevision,
} from "../types/v050";
import * as ohos from "./ohosBridge";

let previewSeq = 0;
const previewRevisions: TeamHubRevision[] = [];
const previewTunnels = new Map<string, SshTunnelStatus>();
const previewGqlSubs = new Map<string, { status: GraphqlSubStatus; events: GraphqlSubEvent[] }>();
let previewExpectations: MockExpectationRule[] = [];
let previewSocksAuth: { username: string; password: string } | null = null;

function invokeOrPreview<T>(cmd: string, args: Record<string, unknown> | undefined, fallback: () => T | Promise<T>): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

export function launchIsolatedProxyBrowser(request: BrowserLaunchRequest): Promise<BrowserLaunchResult> {
  const req: BrowserLaunchRequest = {
    proxyPort: request.proxyPort || 18888, browser: request.browser.trim() || "auto",
    startUrl: request.startUrl.trim(), ignoreCertErrors: request.ignoreCertErrors,
  };
  return invokeOrPreview("launch_isolated_proxy_browser", { request: req }, () => ({
    ok: true, browser: req.browser === "auto" ? "chrome" : req.browser, pid: 42000 + (++previewSeq),
    profileDir: `/tmp/apiforge-browser-preview-${previewSeq}`,
    summary: `Launched isolated ${req.browser} pointing to 127.0.0.1:${req.proxyPort} (preview)`, error: null,
  }));
}

export function teamHubFetchHistory(hubUrl: string, token: string): Promise<TeamHubRevision[]> {
  return invokeOrPreview("team_hub_fetch_history", { hubUrl: hubUrl.trim(), token: token.trim() }, () => structuredClone(previewRevisions));
}

export function teamHubMergeCollection(request: TeamHubSyncRequest): Promise<TeamHubSyncResult> {
  const req: TeamHubSyncRequest = {
    hubUrl: request.hubUrl.trim(), token: request.token.trim(),
    ...(request.collectionJson !== undefined ? { collectionJson: request.collectionJson } : {}),
  };
  return invokeOrPreview("team_hub_merge_collection", { request: req }, () => {
    let colName = "Collection", colId = `col-${++previewSeq}`, reqCount = 0;
    if (req.collectionJson?.trim()) {
      try {
        const parsed = JSON.parse(req.collectionJson) as Record<string, unknown>;
        if (typeof parsed.name === "string") colName = parsed.name;
        if (typeof parsed.id === "string") colId = parsed.id;
        if (Array.isArray(parsed.requests)) reqCount = parsed.requests.length;
      } catch {
        return { ok: false, role: "editor", summary: "Invalid collection JSON", collections: [], comments: [], error: "Malformed JSON" };
      }
    }
    const rev: TeamHubRevision = {
      id: `rev-${Date.now().toString(36)}-${previewSeq}`, collectionId: colId, collectionName: colName,
      revision: previewRevisions.length + 1, author: "preview-user", role: "editor", timestampMs: Date.now(), requestCount: reqCount,
    };
    previewRevisions.unshift(rev);
    return { ok: true, role: "editor", summary: `Merged ${colName} (rev #${rev.revision}, preview)`, collections: [], comments: [], error: null };
  });
}

export function amqpExecute(request: AmqpActionRequest): Promise<AmqpActionResponse> {
  return invokeOrPreview("amqp_execute", { request }, () => ({
    ok: true, action: request.action, queue: request.queue, durationMs: 9,
    serverBanner: "AMQP 0-9-1 Preview Broker", messageCount: request.action === "get" ? 1 : 0,
    payload: request.action === "get" ? (request.payload || '{"event":"preview.amqp"}') : null,
    summary: `AMQP ${request.action} on ${request.queue} @ ${request.host}:${request.port} (preview)`, error: null,
  }));
}

export function stompExecute(request: StompActionRequest): Promise<StompActionResponse> {
  return invokeOrPreview("stomp_execute", { request }, () => ({
    ok: true, action: request.action, destination: request.destination, durationMs: 8, serverVersion: "1.2",
    frames: request.action === "subscribe" ? [{ command: "MESSAGE", headers: { destination: request.destination }, body: '{"preview":true}' }] : [],
    summary: `STOMP ${request.action} ${request.destination} @ ${request.host}:${request.port} (preview)`, error: null,
  }));
}

export function sshTunnelStart(config: SshTunnelConfig): Promise<SshTunnelStatus> {
  return invokeOrPreview("ssh_tunnel_start", { config }, () => {
    const status: SshTunnelStatus = {
      id: config.id || `tun-${++previewSeq}`, name: config.name || `${config.remoteHost}:${config.remotePort}`,
      running: true, localPort: config.localPort, remoteTarget: `${config.remoteHost}:${config.remotePort}`,
      sshBanner: "SSH-2.0-OpenSSH_Preview", pid: 51000 + (++previewSeq), error: null,
    };
    previewTunnels.set(status.id, status);
    return structuredClone(status);
  });
}

export function sshTunnelStop(tunnelId: string): Promise<boolean> {
  return invokeOrPreview("ssh_tunnel_stop", { tunnelId }, () => previewTunnels.delete(tunnelId));
}
export function sshTunnelList(): Promise<SshTunnelStatus[]> {
  return invokeOrPreview("ssh_tunnel_list", undefined, () => Array.from(previewTunnels.values()).map((t) => structuredClone(t)));
}

export function graphqlSubOpen(request: GraphqlSubOpenRequest): Promise<GraphqlSubStatus> {
  return invokeOrPreview("graphql_sub_open", { request }, () => {
    const sessionId = `gqlsub-${Date.now().toString(36)}-${++previewSeq}`;
    const status: GraphqlSubStatus = {
      sessionId, connected: true, protocol: request.protocol || "graphql-transport-ws",
      url: request.url, eventCount: 1, error: null,
    };
    previewGqlSubs.set(sessionId, {
      status,
      events: [{
        id: `gev-${++previewSeq}`, eventType: "next", timestampMs: Date.now(),
        payloadJson: JSON.stringify({ data: { preview: true, operation: request.operationName || "Subscription" } }),
      }],
    });
    return structuredClone(status);
  });
}

export function graphqlSubPoll(sessionId: string): Promise<GraphqlSubEvent[]> {
  return invokeOrPreview("graphql_sub_poll", { sessionId }, () => { const sub = previewGqlSubs.get(sessionId); return sub ? sub.events.splice(0, sub.events.length) : []; });
}
export function graphqlSubClose(sessionId: string): Promise<boolean> {
  return invokeOrPreview("graphql_sub_close", { sessionId }, () => previewGqlSubs.delete(sessionId));
}

export function captureImportSession(formatOrReq: string | CaptureImportRequest, content?: string): Promise<CaptureImportResult> {
  const request: CaptureImportRequest = typeof formatOrReq === "string"
    ? { format: formatOrReq.trim() || "auto", content: content ?? "" }
    : { format: formatOrReq.format.trim() || "auto", content: formatOrReq.content };
  return invokeOrPreview("capture_import_session", { request }, () => {
    const entries: ProxyTrafficEntry[] = [];
    const warnings: string[] = [];
    let detected = request.format === "auto" ? "har" : request.format;
    try {
      const log = (JSON.parse(request.content) as Record<string, unknown>)?.log as Record<string, unknown> | undefined;
      if (log && Array.isArray(log.entries)) {
        detected = "har";
        for (const item of log.entries as Record<string, unknown>[]) {
          const rq = (item.request as Record<string, unknown>) ?? {};
          const rs = (item.response as Record<string, unknown>) ?? {};
          const url = typeof rq.url === "string" ? rq.url : "";
          if (!url) continue;
          entries.push({
            id: `imp-${++previewSeq}`, timestampMs: Date.now(),
            method: typeof rq.method === "string" ? rq.method : "GET", url,
            status: typeof rs.status === "number" ? rs.status : 200,
            durationMs: typeof item.time === "number" ? Math.round(item.time) : 0,
            requestHeaders: [], responseHeaders: [], requestBodyPreview: "", responseBodyPreview: "", sizeBytes: 0,
          });
        }
      }
    } catch { warnings.push("Preview fallback only parses JSON HAR sessions."); }
    return { ok: true, detectedFormat: detected, importedCount: entries.length, entries, warnings };
  });
}

export function http3SendRequest(request: Http3RequestSpec): Promise<Http3ResponseData> {
  return invokeOrPreview("http3_send_request", { request }, () => ({
    ok: true, status: 200, statusText: "OK", durationMs: 24, sizeBytes: 42,
    headers: [{ key: "alt-svc", value: 'h3=":443"; ma=86400', enabled: true }],
    body: JSON.stringify({ preview: true, url: request.url, method: request.method }),
    negotiatedProtocol: "h3-probed+h2", altSvc: 'h3=":443"; ma=86400', quicRttMs: 14, h3FrameBytes: 38, error: null,
  }));
}

export function aiAssistRun(request: AiAssistRequest): Promise<AiAssistResponse> {
  return invokeOrPreview("ai_assist_run", { request }, () => {
    const mode = request.provider === "offline" || !request.apiKey ? "offline" : request.provider;
    if (request.action === "generate_tests") {
      const script = 'pm.test("Status is 2xx", () => {\n  pm.expect(pm.response.code).to.be.below(300);\n});';
      return { ok: true, mode, title: "Generated Assertions", markdown: `\`\`\`js\n${script}\n\`\`\``, generatedScript: script, generatedJson: null, error: null };
    }
    if (request.action === "generate_request") {
      const generatedJson = JSON.stringify({ method: "GET", url: "https://api.example.test/v1/items", headers: [] }, null, 2);
      return { ok: true, mode, title: "Generated Request", markdown: `Draft request for: ${request.prompt || "endpoint"}`, generatedJson, generatedScript: null, error: null };
    }
    return { ok: true, mode, title: `AI ${request.action}`, markdown: `Offline summary for ${request.action}: ${request.prompt || "ready"}`, generatedJson: null, generatedScript: null, error: null };
  });
}

export function mockSaveExpectations(expectations: MockExpectationRule[]): Promise<number> {
  return invokeOrPreview("mock_save_expectations", { expectations }, () => { previewExpectations = structuredClone(expectations); return previewExpectations.length; });
}
export function proxySetSocksAuth(username: string, password: string): Promise<boolean> {
  const cleanUser = username.trim();
  return invokeOrPreview("proxy_set_socks_auth", { username: cleanUser, password }, () => { previewSocksAuth = cleanUser ? { username: cleanUser, password } : null; return Boolean(previewSocksAuth || !cleanUser); });
}
