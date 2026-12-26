import { invoke } from "@tauri-apps/api/core";
import type { MockRule } from "../types/api";
import type {
  EndpointComment, Http3ProbeRequest, Http3ProbeResponse, MonitorDaemonPreview,
  MonitorDaemonRequest, SslPinningGuide, TeamHubStatus, TeamHubSyncRequest,
  TeamHubSyncResult, TeamRole, TeamRoleToken, TransparentProxyConfig, TransparentProxyStatus,
} from "../types/v040";
import * as ohos from "./ohosBridge";

let previewSeq = 0;

let previewTransparentProxy: TransparentProxyStatus = {
  running: false, listenPort: 18899, activeConnections: 0, interceptedCount: 0,
  platform: "preview", elevated: false, routeSetupScript: "", routeTeardownScript: "", includeProcesses: [],
};

const previewInstalledDaemons = new Set<string>();

let previewTeamHub: TeamHubStatus = {
  running: false, port: 18880, url: "", localUrl: "", title: "ApiForge Team Hub",
  syncHits: 0, tokens: [], mockRulesCount: 0,
};

let previewHubCollections: unknown[] = [];
let previewHubComments: EndpointComment[] = [];

function invokeOrPreview<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T | Promise<T>
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

function makePreviewToken(label: string, role: TeamRole): TeamRoleToken {
  const suffix = `${Date.now().toString(36)}${(++previewSeq).toString(36)}`;
  return {
    id: `tok-${suffix}`,
    label: label.trim() || `${role}-token`,
    role,
    token: `afhub_${suffix}_${Math.random().toString(36).slice(2, 10)}`,
    createdAtMs: Date.now(),
  };
}

function normalizeMonitorRequest(request: MonitorDaemonRequest): MonitorDaemonRequest {
  return {
    monitorId: request.monitorId.trim(),
    monitorName: request.monitorName.trim(),
    collectionFile: request.collectionFile.trim(),
    intervalSec: Math.max(60, request.intervalSec),
    ...(request.cliPath?.trim() ? { cliPath: request.cliPath.trim() } : {}),
    ...(request.webhookUrl?.trim() ? { webhookUrl: request.webhookUrl.trim() } : {}),
  };
}

function buildPreviewMonitorDaemon(req: MonitorDaemonRequest): MonitorDaemonPreview {
  const safeId = req.monitorId.replace(/[^a-zA-Z0-9_-]/g, "") || "default";
  const mins = Math.max(1, Math.round(req.intervalSec / 60));
  const cli = req.cliPath?.trim() || "apiforge-cli";
  const col = req.collectionFile.trim() || "collection.yaml";
  const taskName = `ApiForge-Monitor-${safeId}`;
  const runCmd = `${cli} run "${col}"`;
  return {
    platform: "preview",
    taskName,
    windowsCmd: `schtasks /Create /F /SC MINUTE /MO ${mins} /TN "${taskName}" /TR "${runCmd}"`,
    macosPlist: [
      `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>`,
      `  <key>Label</key><string>cn.fwpt.apiforge.monitor.${safeId}</string>`,
      `  <key>ProgramArguments</key><array><string>${cli}</string><string>run</string><string>${col}</string></array>`,
      `  <key>StartInterval</key><integer>${Math.max(60, req.intervalSec)}</integer>`,
      `</dict></plist>`,
    ].join("\n"),
    linuxSystemdService: `[Unit]\nDescription=ApiForge Monitor ${req.monitorName}\n[Service]\nType=oneshot\nExecStart=${runCmd}`,
    linuxSystemdTimer: `[Unit]\nDescription=Timer for ${req.monitorName}\n[Timer]\nOnUnitActiveSec=${Math.max(60, req.intervalSec)}s\n[Install]\nWantedBy=timers.target`,
    crontabLine: `*/${mins} * * * * ${runCmd}`,
    githubActionsYaml: [
      `name: ApiForge Monitor (${req.monitorName})`,
      `on:\n  schedule:\n    - cron: '*/${mins} * * * *'\n  workflow_dispatch:`,
      `jobs:\n  monitor:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: ${runCmd}`,
    ].join("\n"),
    installed: previewInstalledDaemons.has(safeId),
  };
}

export async function http3ProbeEndpoint(request: Http3ProbeRequest): Promise<Http3ProbeResponse> {
  const normalized: Http3ProbeRequest = {
    url: request.url.trim(),
    timeoutMs: request.timeoutMs ?? 8_000,
    verifyTls: request.verifyTls ?? true,
  };
  return invokeOrPreview("http3_probe_endpoint", { request: normalized }, () => {
    const raw = normalized.url;
    try {
      const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      const port = parsed.port ? Number(parsed.port) : parsed.protocol === "http:" ? 80 : 443;
      const host = parsed.hostname;
      return {
        ok: true, host, port, altSvc: `h3=":${port}"; ma=86400`,
        supportsH3: true, quicReachable: true, quicVersion: "QUIC v1 (0x00000001)", quicRttMs: 16,
        summary: `HTTP/3 advertised and UDP QUIC v1 reachable on ${host}:${port} (preview)`, error: null,
      };
    } catch {
      return {
        ok: false, host: raw, port: 443, altSvc: null,
        supportsH3: false, quicReachable: false, quicVersion: "unknown", quicRttMs: null,
        summary: "Invalid target URL", error: "Please provide a valid HTTPS URL",
      };
    }
  });
}

export async function transparentProxyStart(config: TransparentProxyConfig): Promise<TransparentProxyStatus> {
  const normalized: TransparentProxyConfig = {
    listenPort: config.listenPort || 18899,
    includeProcesses: config.includeProcesses.map((p) => p.trim()).filter(Boolean),
    excludeHosts: config.excludeHosts.map((h) => h.trim()).filter(Boolean),
    mitmEnabled: config.mitmEnabled,
  };
  return invokeOrPreview("transparent_proxy_start", { config: normalized }, () => {
    const bypass = normalized.excludeHosts.length > 0 ? `# Bypass: ${normalized.excludeHosts.join(", ")}\n` : "";
    previewTransparentProxy = {
      running: true, listenPort: normalized.listenPort, activeConnections: 0,
      interceptedCount: previewTransparentProxy.interceptedCount, platform: "preview", elevated: false,
      routeSetupScript: `${bypass}iptables -t nat -A OUTPUT -p tcp --dport 443 -j REDIRECT --to-ports ${normalized.listenPort}`,
      routeTeardownScript: `iptables -t nat -D OUTPUT -p tcp --dport 443 -j REDIRECT --to-ports ${normalized.listenPort}`,
      includeProcesses: [...normalized.includeProcesses],
    };
    return structuredClone(previewTransparentProxy);
  });
}

export async function transparentProxyStop(): Promise<TransparentProxyStatus> {
  return invokeOrPreview("transparent_proxy_stop", undefined, () => {
    previewTransparentProxy = { ...previewTransparentProxy, running: false, activeConnections: 0 };
    return structuredClone(previewTransparentProxy);
  });
}

export async function transparentProxyStatus(): Promise<TransparentProxyStatus> {
  return invokeOrPreview("transparent_proxy_status", undefined, () => structuredClone(previewTransparentProxy));
}

export async function proxySslPinningGuide(host: string): Promise<SslPinningGuide> {
  const cleanHost = host.trim() || "api.example.com";
  return invokeOrPreview("proxy_ssl_pinning_guide", { host: cleanHost }, () => ({
    host: cleanHost,
    summary: `SSL Pinning mitigation guide for ${cleanHost} (preview)`,
    androidXml: [
      `<network-security-config><domain-config>`,
      `  <domain includeSubdomains="true">${cleanHost}</domain>`,
      `  <trust-anchors><certificates src="system"/><certificates src="user"/></trust-anchors>`,
      `</domain-config></network-security-config>`,
    ].join("\n"),
    iosHint: `Install the local Root CA profile, then enable full trust under Settings > General > About > Certificate Trust Settings for ${cleanHost}.`,
    fridaSnippet: `Java.perform(() => { console.log("Bypassing pinning check for ${cleanHost}"); });`,
    excludePattern: cleanHost,
  }));
}

export async function monitorDaemonPreview(request: MonitorDaemonRequest): Promise<MonitorDaemonPreview> {
  const normalized = normalizeMonitorRequest(request);
  return invokeOrPreview("monitor_daemon_preview", { request: normalized }, () =>
    buildPreviewMonitorDaemon(normalized)
  );
}

export async function monitorDaemonInstall(request: MonitorDaemonRequest, uninstall: boolean): Promise<string> {
  const normalized = normalizeMonitorRequest(request);
  return invokeOrPreview("monitor_daemon_install", { request: normalized, uninstall }, () => {
    const safeId = normalized.monitorId.replace(/[^a-zA-Z0-9_-]/g, "") || "default";
    if (uninstall) {
      previewInstalledDaemons.delete(safeId);
      return `Uninstalled schedule ApiForge-Monitor-${safeId} (preview)`;
    }
    previewInstalledDaemons.add(safeId);
    return `Installed schedule ApiForge-Monitor-${safeId} every ${normalized.intervalSec}s (preview)`;
  });
}

export async function teamHubStart(
  port: number, title: string, docsHtml: string, mockRules: MockRule[], tlsEnabled = false
): Promise<TeamHubStatus> {
  return invokeOrPreview("team_hub_start", { port, title, docsHtml, mockRules, tlsEnabled }, () => {
    const p = port || 18880;
    const localUrl = `${tlsEnabled ? "https" : "http"}://127.0.0.1:${p}`;
    const tokens = previewTeamHub.tokens.length > 0
      ? previewTeamHub.tokens
      : [makePreviewToken("Default Admin", "admin")];
    previewTeamHub = {
      running: true, port: p, url: localUrl, localUrl,
      title: title.trim() || "ApiForge Team Hub",
      syncHits: previewTeamHub.syncHits, tokens, mockRulesCount: mockRules.length,
    };
    return structuredClone(previewTeamHub);
  });
}

export async function teamHubStop(): Promise<TeamHubStatus> {
  return invokeOrPreview("team_hub_stop", undefined, () => {
    previewTeamHub = { ...previewTeamHub, running: false };
    return structuredClone(previewTeamHub);
  });
}

export async function teamHubStatus(): Promise<TeamHubStatus> {
  return invokeOrPreview("team_hub_status", undefined, () => structuredClone(previewTeamHub));
}

export async function teamHubIssueToken(label: string, role: TeamRole): Promise<TeamRoleToken> {
  return invokeOrPreview("team_hub_issue_token", { label, role }, () => {
    const issued = makePreviewToken(label, role);
    previewTeamHub = { ...previewTeamHub, tokens: [...previewTeamHub.tokens, issued] };
    return structuredClone(issued);
  });
}

export async function teamHubRevokeToken(tokenId: string): Promise<boolean> {
  return invokeOrPreview("team_hub_revoke_token", { tokenId }, () => {
    const before = previewTeamHub.tokens.length;
    previewTeamHub = { ...previewTeamHub, tokens: previewTeamHub.tokens.filter((t) => t.id !== tokenId) };
    return previewTeamHub.tokens.length < before;
  });
}

function resolvePreviewRole(token: string): TeamRole | null {
  const matched = previewTeamHub.tokens.find((t) => t.token === token.trim());
  if (matched) return matched.role;
  return previewTeamHub.tokens.length === 0 && token.trim().length > 0 ? "editor" : null;
}

export async function teamHubPull(request: TeamHubSyncRequest): Promise<TeamHubSyncResult> {
  const normalized: TeamHubSyncRequest = { hubUrl: request.hubUrl.trim(), token: request.token.trim() };
  return invokeOrPreview("team_hub_pull", { request: normalized }, () => {
    const role = resolvePreviewRole(normalized.token);
    if (!role) {
      return { ok: false, role: "", summary: "Unauthorized token", collections: [], comments: [], error: "Invalid token" };
    }
    previewTeamHub = { ...previewTeamHub, syncHits: previewTeamHub.syncHits + 1 };
    return {
      ok: true, role,
      summary: `Pulled ${previewHubCollections.length} collection(s) from ${normalized.hubUrl} (preview)`,
      collections: structuredClone(previewHubCollections),
      comments: structuredClone(previewHubComments),
      error: null,
    };
  });
}

export async function teamHubPush(request: TeamHubSyncRequest): Promise<TeamHubSyncResult> {
  const normalized: TeamHubSyncRequest = {
    hubUrl: request.hubUrl.trim(),
    token: request.token.trim(),
    ...(request.collectionJson !== undefined ? { collectionJson: request.collectionJson } : {}),
  };
  return invokeOrPreview("team_hub_push", { request: normalized }, () => {
    const role = resolvePreviewRole(normalized.token);
    if (!role) return { ok: false, role: "", summary: "Unauthorized token", collections: [], comments: [], error: "Invalid token" };
    if (role === "viewer") return { ok: false, role, summary: "Forbidden", collections: [], comments: [], error: "Viewer role is read-only" };
    if (normalized.collectionJson?.trim()) {
      try { previewHubCollections = [...previewHubCollections, JSON.parse(normalized.collectionJson)]; }
      catch { return { ok: false, role, summary: "Invalid collection JSON", collections: [], comments: [], error: "Malformed JSON" }; }
    }
    previewTeamHub = { ...previewTeamHub, syncHits: previewTeamHub.syncHits + 1 };
    return {
      ok: true, role, summary: `Pushed collection to ${normalized.hubUrl} as ${role} (preview)`,
      collections: structuredClone(previewHubCollections), comments: structuredClone(previewHubComments), error: null,
    };
  });
}

export async function teamHubFetchComments(hubUrl: string, token: string): Promise<EndpointComment[]> {
  return invokeOrPreview("team_hub_fetch_comments", { hubUrl: hubUrl.trim(), token: token.trim() }, () =>
    structuredClone(previewHubComments)
  );
}

export async function teamHubPostComment(
  hubUrl: string, token: string, comment: EndpointComment
): Promise<EndpointComment> {
  return invokeOrPreview("team_hub_post_comment", { hubUrl: hubUrl.trim(), token: token.trim(), comment }, () => {
    const saved = structuredClone(comment);
    previewHubComments = [...previewHubComments.filter((c) => c.id !== saved.id), saved];
    return structuredClone(saved);
  });
}
