import { Channel, invoke } from "@tauri-apps/api/core";
import type { OAuth2TokenResponse } from "../types/api";
import type { GrpcStreamFrame } from "../types/v028";
import type {
  GitStatusSummary,
  GitSyncAction,
  GrpcBidiOpenRequest,
  GrpcBidiSendRequest,
  MqttActionRequest,
  MqttActionResponse,
  MqttMessageItem,
  OAuth2RefreshTokenRequest,
  OAuth2RefreshTokenResponse,
} from "../types/v029";
import * as ohos from "./ohosBridge";

export const OHOS_GRPC_BIDI_FRAME_EVENT = "apiforge://grpc-bidi-frame";

interface PreviewGrpcBidiSession {
  endpoint: string;
  serviceName: string;
  methodName: string;
  onFrame: (frame: GrpcStreamFrame) => void;
  frameSeq: number;
  halfClosed: boolean;
}

const previewBidiSessions = new Map<string, PreviewGrpcBidiSession>();
const previewMqttTopics = new Map<string, MqttMessageItem[]>();
let previewSessionSeq = 0;

const previewGitState: GitStatusSummary = {
  isRepo: true,
  branch: "main",
  ahead: 0,
  behind: 0,
  changes: [{ path: "collections/sample.yaml", status: "M", staged: false }],
  remotes: ["origin"],
  recentCommits: ["a1b2c3d Initial workspace snapshot"],
};

function invokeOrPreview<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T | Promise<T>
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).length;

function topicMatchesFilter(topic: string, filter: string): boolean {
  if (filter === "#" || filter === topic) return true;
  const tp = topic.split("/");
  const fp = filter.split("/");
  for (let i = 0; i < fp.length; i++) {
    if (fp[i] === "#") return true;
    if (i >= tp.length || (fp[i] !== "+" && fp[i] !== tp[i])) return false;
  }
  return tp.length === fp.length;
}

export async function grpcStreamOpen(
  req: GrpcBidiOpenRequest,
  onFrame: (frame: GrpcStreamFrame) => void
): Promise<string> {
  const request: GrpcBidiOpenRequest = {
    endpoint: req.endpoint,
    protoSource: req.protoSource ?? "",
    protoImports: req.protoImports ?? {},
    serviceName: req.serviceName,
    methodName: req.methodName,
    metadata: req.metadata ?? [],
    verifyTls: req.verifyTls ?? true,
  };
  if (ohos.isTauriRuntime()) {
    const channel = new Channel<GrpcStreamFrame>();
    channel.onmessage = onFrame;
    return invoke<string>("grpc_stream_open", { request, onFrame: channel });
  }
  if (ohos.isOhosRuntime()) {
    return ohos.ohosOpenStreamChannel<GrpcStreamFrame>(
      "grpc_stream_open",
      { request },
      OHOS_GRPC_BIDI_FRAME_EVENT,
      "frame",
      onFrame
    );
  }
  const sessionId = `preview-grpc-bidi-${Date.now().toString(36)}-${++previewSessionSeq}`;
  previewBidiSessions.set(sessionId, {
    endpoint: request.endpoint,
    serviceName: request.serviceName,
    methodName: request.methodName,
    onFrame,
    frameSeq: 0,
    halfClosed: false,
  });
  return sessionId;
}

export async function grpcStreamSend(req: GrpcBidiSendRequest): Promise<void> {
  if (ohos.isTauriRuntime()) return invoke<void>("grpc_stream_send", { request: req });
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<void>("grpc_stream_send", { request: req });

  const session = previewBidiSessions.get(req.sessionId);
  if (!session) throw new Error("gRPC stream session is not open");
  if (session.halfClosed) throw new Error("gRPC stream is already half-closed");

  let parsed: unknown = {};
  try {
    parsed = req.messageJson.trim() ? JSON.parse(req.messageJson) : {};
  } catch {
    parsed = req.messageJson;
  }
  const index = session.frameSeq++;
  const payloadJson = JSON.stringify(
    { preview: true, index, service: session.serviceName, method: session.methodName, echo: parsed },
    null,
    2
  );
  session.onFrame({ index, payloadJson, sizeBytes: utf8ByteLength(payloadJson), timestampMs: Date.now() });
}

export async function grpcStreamHalfClose(sessionId: string): Promise<void> {
  if (ohos.isTauriRuntime()) return invoke<void>("grpc_stream_half_close", { sessionId });
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<void>("grpc_stream_half_close", { sessionId });
  const session = previewBidiSessions.get(sessionId);
  if (session) session.halfClosed = true;
}

export async function grpcStreamClose(sessionId: string): Promise<void> {
  if (ohos.isTauriRuntime()) return invoke<void>("grpc_stream_close", { sessionId });
  if (ohos.isOhosRuntime()) {
    try {
      await ohos.ohosInvoke<void>("grpc_stream_close", { sessionId });
    } finally {
      ohos.ohosCloseStreamChannel(sessionId);
    }
    return;
  }
  previewBidiSessions.delete(sessionId);
}

export function mqttExecuteAction(req: MqttActionRequest): Promise<MqttActionResponse> {
  const request: MqttActionRequest = {
    host: req.host,
    port: req.port ?? (req.useTls ? 8883 : 1883),
    clientId: req.clientId ?? "",
    username: req.username ?? "",
    password: req.password ?? "",
    action: req.action,
    topic: req.topic,
    payload: req.payload ?? "",
    listenMs: req.listenMs ?? 3000,
    useTls: req.useTls ?? false,
  };
  return invokeOrPreview("mqtt_execute_action", { request }, () => {
    const now = Date.now();
    if (request.action === "publish") {
      const payload = request.payload ?? "";
      const item: MqttMessageItem = { topic: request.topic, payload, sizeBytes: utf8ByteLength(payload), timestampMs: now };
      const existing = previewMqttTopics.get(request.topic) ?? [];
      previewMqttTopics.set(request.topic, [item, ...existing].slice(0, 20));
      return {
        ok: true, action: "publish", durationMs: 12,
        summary: `Published ${item.sizeBytes} bytes to ${request.topic} (preview)`,
        messages: [], error: null,
      };
    }
    const matched: MqttMessageItem[] = [];
    previewMqttTopics.forEach((items, topic) => {
      if (topicMatchesFilter(topic, request.topic)) matched.push(...items);
    });
    if (matched.length === 0) {
      const sample = JSON.stringify({ preview: true, topic: request.topic, status: "ok" });
      matched.push({
        topic: request.topic.replace(/[+#]/g, "sample"),
        payload: sample, sizeBytes: utf8ByteLength(sample), timestampMs: now,
      });
    }
    return {
      ok: true, action: "subscribe", durationMs: Math.min(request.listenMs ?? 3000, 120),
      summary: `Received ${matched.length} message(s) on ${request.topic} (preview)`,
      messages: matched, error: null,
    };
  });
}

export function refreshOAuth2Token(
  req: OAuth2RefreshTokenRequest
): Promise<OAuth2TokenResponse & { refreshToken?: string }> {
  const request: OAuth2RefreshTokenRequest = {
    tokenUrl: req.tokenUrl,
    clientId: req.clientId,
    clientSecret: req.clientSecret ?? "",
    refreshToken: req.refreshToken,
    scope: req.scope ?? "",
    verifyTls: req.verifyTls ?? true,
  };
  return invokeOrPreview<OAuth2RefreshTokenResponse>("refresh_oauth2_token", { request }, () => ({
    accessToken: `preview_refreshed_${Date.now().toString(36)}`,
    tokenType: "Bearer",
    expiresIn: 3600,
    scope: req.scope?.trim() || null,
    refreshToken: req.refreshToken,
  }));
}

export function gitWorkspaceStatus(): Promise<GitStatusSummary> {
  return invokeOrPreview("git_workspace_status", undefined, () => structuredClone(previewGitState));
}

export function gitWorkspaceDiff(filePath?: string): Promise<string> {
  return invokeOrPreview("git_workspace_diff", { filePath: filePath ?? null }, () => {
    const target = filePath?.trim() || previewGitState.changes[0]?.path || "collections/sample.yaml";
    return [
      `diff --git a/${target} b/${target}`,
      `--- a/${target}`,
      `+++ b/${target}`,
      "@@ -1,3 +1,4 @@",
      " name: Sample Collection",
      "-timeoutMs: 15000",
      "+timeoutMs: 30000",
      "+# Preview diff in browser mode",
    ].join("\n");
  });
}

export function gitWorkspaceCommit(message: string): Promise<string> {
  return invokeOrPreview("git_workspace_commit", { message }, () => {
    const clean = message.trim();
    if (!clean) throw new Error("Commit message is required");
    const shortSha = Date.now().toString(16).slice(-7);
    previewGitState.isRepo = true;
    previewGitState.changes = [];
    previewGitState.ahead += 1;
    previewGitState.recentCommits = [`${shortSha} ${clean}`, ...previewGitState.recentCommits].slice(0, 10);
    return `[${previewGitState.branch} ${shortSha}] ${clean} (preview)`;
  });
}

export function gitWorkspaceSync(action: GitSyncAction): Promise<string> {
  return invokeOrPreview("git_workspace_sync", { action }, () => {
    if (action === "init") { previewGitState.isRepo = true; return "Initialized Git repository (preview)"; }
    if (action === "pull") { previewGitState.behind = 0; return "Already up to date (preview)"; }
    previewGitState.ahead = 0;
    return `Pushed ${previewGitState.branch} to origin (preview)`;
  });
}
