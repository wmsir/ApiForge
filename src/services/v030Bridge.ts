import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  DubboInvokeRequest, DubboInvokeResponse, GitBranchInfo, GitMergeResult, GitResolveAction,
  KafkaActionRequest, KafkaActionResponse, KafkaMessageItem, LanShareStatus,
  ProxiedCommandRequest, ProxiedCommandResponse, SmtpEmailRequest, SmtpEmailResponse,
  SocketIoConnectRequest, SocketIoEmitRequest, SocketIoFrame,
} from "../types/v030";
import * as ohos from "./ohosBridge";

export const OHOS_SOCKETIO_FRAME_EVENT = "apiforge://socketio-frame";

interface PreviewSocketIoSession {
  url: string;
  namespace: string;
  onFrame: (frame: SocketIoFrame) => void;
}

const previewKafkaTopics = new Map<string, KafkaMessageItem[]>();
const previewSocketIoSessions = new Map<string, PreviewSocketIoSession>();
let previewSeq = 0;

const previewGitBranches: GitBranchInfo = {
  current: "main",
  local: ["main"],
  remote: ["origin/main"],
  merging: false,
  conflicts: [],
};

let previewLanShare: LanShareStatus = {
  running: false, port: 0, url: "", localUrl: "", title: "", hits: 0,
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

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

function makeSioFrame(
  sessionId: string,
  direction: SocketIoFrame["direction"],
  namespace: string,
  event: string,
  payload: string,
  packetType: string
): SocketIoFrame {
  return {
    id: `sio-${++previewSeq}`,
    sessionId,
    direction,
    namespace,
    event,
    payload,
    packetType,
    sizeBytes: utf8Bytes(payload),
    timestampMs: Date.now(),
  };
}

export async function kafkaExecuteAction(request: KafkaActionRequest): Promise<KafkaActionResponse> {
  const normalized: KafkaActionRequest = {
    host: request.host,
    port: request.port ?? (request.useTls ? 9093 : 9092),
    action: request.action,
    topic: request.topic ?? "",
    partition: request.partition ?? 0,
    key: request.key ?? "",
    payload: request.payload ?? "",
    offset: request.offset ?? -2,
    maxMessages: request.maxMessages ?? 50,
    useTls: request.useTls ?? false,
    verifyTls: request.verifyTls ?? true,
    timeoutMs: request.timeoutMs ?? 10_000,
  };
  return invokeOrPreview("kafka_execute_action", { request: normalized }, () => {
    const topic = normalized.topic?.trim() || "sample-events";
    if (normalized.action === "metadata") {
      const topics = Array.from(new Set(["sample-events", ...previewKafkaTopics.keys()]))
        .map((name) => ({ name, partitions: [0] }));
      return {
        ok: true, action: "metadata", durationMs: 14,
        summary: `Connected to ${normalized.host}:${normalized.port} (${topics.length} topic(s), preview)`,
        brokers: [{ id: 1, host: normalized.host, port: normalized.port }],
        topics, messages: [], error: null,
      };
    }
    if (normalized.action === "produce") {
      const list = previewKafkaTopics.get(topic) ?? [];
      const offset = list.length;
      const value = normalized.payload ?? "";
      const item: KafkaMessageItem = { offset, key: normalized.key ?? "", value, sizeBytes: utf8Bytes(value) };
      previewKafkaTopics.set(topic, [...list, item].slice(-100));
      return {
        ok: true, action: "produce", durationMs: 11,
        summary: `Produced record at offset ${offset} to ${topic} (preview)`,
        baseOffset: offset, messages: [], error: null,
      };
    }
    const start = Math.max(0, normalized.offset ?? 0);
    const limit = Math.max(1, normalized.maxMessages ?? 20);
    const stored = (previewKafkaTopics.get(topic) ?? []).filter((m) => m.offset >= start).slice(0, limit);
    const fallbackVal = JSON.stringify({ preview: true, topic });
    const messages: KafkaMessageItem[] = stored.length > 0
      ? stored
      : [{ offset: start, key: "sample", value: fallbackVal, sizeBytes: utf8Bytes(fallbackVal) }];
    return {
      ok: true, action: "consume", durationMs: 18,
      summary: `Consumed ${messages.length} message(s) from ${topic} (preview)`,
      messages, error: null,
    };
  });
}

export async function dubboInvoke(request: DubboInvokeRequest): Promise<DubboInvokeResponse> {
  const normalized: DubboInvokeRequest = {
    host: request.host,
    port: request.port ?? 20880,
    service: request.service,
    version: request.version ?? "",
    method: request.method,
    paramTypes: request.paramTypes ?? "",
    argsJson: request.argsJson ?? "[]",
    attachmentsJson: request.attachmentsJson ?? "{}",
    timeoutMs: request.timeoutMs ?? 15_000,
  };
  return invokeOrPreview("dubbo_invoke", { request: normalized }, () => {
    let args: unknown = [];
    try { args = normalized.argsJson?.trim() ? JSON.parse(normalized.argsJson) : []; } catch { args = normalized.argsJson; }
    const result = { preview: true, service: normalized.service, method: normalized.method, args };
    return { ok: true, statusCode: 20, durationMs: 16, result, rawText: JSON.stringify(result, null, 2), error: null };
  });
}

export async function socketIoConnect(
  request: SocketIoConnectRequest,
  onFrame: (frame: SocketIoFrame) => void
): Promise<string> {
  const normalized: SocketIoConnectRequest = {
    url: request.url,
    namespace: request.namespace?.trim() || "/",
    authJson: request.authJson ?? "",
    headers: request.headers ?? [],
  };
  if (ohos.isTauriRuntime()) {
    const channel = new Channel<SocketIoFrame>();
    channel.onmessage = onFrame;
    return invoke<string>("socketio_connect", { request: normalized, onFrame: channel });
  }
  if (ohos.isOhosRuntime()) {
    return ohos.ohosOpenStreamChannel<SocketIoFrame>(
      "socketio_connect", { request: normalized }, OHOS_SOCKETIO_FRAME_EVENT, "frame", onFrame
    );
  }
  const sessionId = `preview-sio-${Date.now().toString(36)}-${++previewSeq}`;
  const namespace = normalized.namespace ?? "/";
  previewSocketIoSessions.set(sessionId, { url: normalized.url, namespace, onFrame });
  const payload = JSON.stringify({ sid: sessionId, namespace, preview: true });
  onFrame(makeSioFrame(sessionId, "system", namespace, "connect", payload, "CONNECT"));
  return sessionId;
}

export async function socketIoEmit(request: SocketIoEmitRequest): Promise<void> {
  const normalized: SocketIoEmitRequest = {
    sessionId: request.sessionId,
    event: request.event,
    payloadJson: request.payloadJson ?? "",
  };
  if (ohos.isTauriRuntime()) return invoke<void>("socketio_emit", { request: normalized });
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<void>("socketio_emit", { request: normalized });
  const session = previewSocketIoSessions.get(normalized.sessionId);
  if (!session) throw new Error("Socket.IO session is not connected");
  const outPayload = normalized.payloadJson ?? "";
  session.onFrame(makeSioFrame(normalized.sessionId, "out", session.namespace, normalized.event, outPayload, "EVENT"));
  const echoPayload = JSON.stringify({ preview: true, echo: outPayload });
  session.onFrame(makeSioFrame(normalized.sessionId, "in", session.namespace, normalized.event, echoPayload, "EVENT"));
}

export async function socketIoDisconnect(sessionId: string): Promise<void> {
  if (ohos.isTauriRuntime()) return invoke<void>("socketio_disconnect", { sessionId });
  if (ohos.isOhosRuntime()) {
    try { await ohos.ohosInvoke<void>("socketio_disconnect", { sessionId }); }
    finally { ohos.ohosCloseStreamChannel(sessionId); }
    return;
  }
  const session = previewSocketIoSessions.get(sessionId);
  previewSocketIoSessions.delete(sessionId);
  if (session) {
    session.onFrame(makeSioFrame(sessionId, "system", session.namespace, "disconnect", "Disconnected", "DISCONNECT"));
  }
}

export async function sendMonitorEmailAlert(request: SmtpEmailRequest): Promise<SmtpEmailResponse> {
  const defaultPort = request.tlsMode === "implicit" ? 465 : request.tlsMode === "starttls" ? 587 : 25;
  const normalized: SmtpEmailRequest = {
    host: request.host, port: request.port ?? defaultPort, tlsMode: request.tlsMode,
    verifyTls: request.verifyTls ?? true, username: request.username ?? "", password: request.password ?? "",
    from: request.from, to: request.to, subject: request.subject, body: request.body,
    timeoutMs: request.timeoutMs ?? 15_000,
  };
  return invokeOrPreview("send_monitor_email_alert", { request: normalized }, () => ({
    ok: true, durationMs: 24,
    summary: `Preview email alert queued to ${normalized.to} via ${normalized.host}:${normalized.port}`,
    error: null,
  }));
}

export async function gitWorkspaceBranches(): Promise<GitBranchInfo> {
  return invokeOrPreview("git_workspace_branches", undefined, () => structuredClone(previewGitBranches));
}

export async function gitWorkspaceCheckout(branch: string, create: boolean): Promise<string> {
  return invokeOrPreview("git_workspace_checkout", { branch, create }, () => {
    const clean = branch.trim();
    if (!clean) throw new Error("Branch name is required");
    if (create && !previewGitBranches.local.includes(clean)) previewGitBranches.local.push(clean);
    previewGitBranches.current = clean;
    return `Switched to ${create ? "new " : ""}branch '${clean}' (preview)`;
  });
}

export async function gitWorkspaceMerge(branch: string): Promise<GitMergeResult> {
  return invokeOrPreview("git_workspace_merge", { branch }, () => ({
    ok: true,
    summary: `Merged '${branch.trim()}' into '${previewGitBranches.current}' (preview)`,
    conflicts: [],
  }));
}

export async function gitWorkspaceResolve(action: GitResolveAction, filePath?: string): Promise<string> {
  return invokeOrPreview("git_workspace_resolve", { action, filePath: filePath ?? null }, () => {
    if (action === "abort") {
      previewGitBranches.merging = false;
      previewGitBranches.conflicts = [];
      return "Aborted merge (preview)";
    }
    if (filePath?.trim()) {
      previewGitBranches.conflicts = previewGitBranches.conflicts.filter((f) => f !== filePath.trim());
    }
    return `Applied '${action}'${filePath?.trim() ? ` on ${filePath.trim()}` : ""} (preview)`;
  });
}

export async function runProxiedCommand(request: ProxiedCommandRequest): Promise<ProxiedCommandResponse> {
  const normalized: ProxiedCommandRequest = {
    command: request.command,
    proxyPort: request.proxyPort,
    caCertPath: request.caCertPath ?? "",
    ...(request.cwd?.trim() ? { cwd: request.cwd.trim() } : {}),
    timeoutMs: request.timeoutMs ?? 30_000,
  };
  return invokeOrPreview("run_proxied_command", { request: normalized }, () => ({
    ok: true, exitCode: 0,
    stdout: `Preview proxied command (port ${normalized.proxyPort}): ${normalized.command}`,
    stderr: "", durationMs: 18,
  }));
}

export async function lanShareStart(
  port: number, title: string, html: string, collectionJson: string
): Promise<LanShareStatus> {
  return invokeOrPreview("lan_share_start", { port, title, html, collectionJson }, () => {
    const p = port || 18790;
    const localUrl = `http://127.0.0.1:${p}/`;
    previewLanShare = { running: true, port: p, url: localUrl, localUrl, title, hits: 0 };
    return structuredClone(previewLanShare);
  });
}

export async function lanShareStop(): Promise<LanShareStatus> {
  return invokeOrPreview("lan_share_stop", undefined, () => {
    previewLanShare = { ...previewLanShare, running: false };
    return structuredClone(previewLanShare);
  });
}

export async function lanShareStatus(): Promise<LanShareStatus> {
  return invokeOrPreview("lan_share_status", undefined, () => structuredClone(previewLanShare));
}
