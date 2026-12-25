import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { OAuth2TokenResponse } from "../types/api";
import type {
  DbQueryRequest, DbQueryResponse, GrpcInvokeRequest, GrpcInvokeResponse,
  OAuth2PkceCompleteRequest, OAuth2PkceStartRequest, OAuth2PkceStartResult,
  ProtoField, ProtoMessage, ProtoMethod, ProtoSchema, ProtoService,
  ProxyScriptEvalEvent, ProxyScriptEvalResult,
  SocketConnectRequest, SocketFrame, SocketSendRequest,
} from "../types/protocols";
import * as ohos from "./ohosBridge";

export const PROXY_SCRIPT_EVAL_EVENT = "apiforge://proxy-script-eval";
export const OHOS_SOCKET_FRAME_EVENT = "apiforge://socket-frame";

interface PreviewSocketSession {
  protocol: string;
  host: string;
  port: number;
  onFrame: (frame: SocketFrame) => void;
}

const previewSockets = new Map<string, PreviewSocketSession>();
let previewFrameSeq = 0;

async function invokeOrPreview<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T | Promise<T>
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return fallback();
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

function textToHex(text: string): string {
  return bytesToHex(new TextEncoder().encode(text));
}

function hexToUtf8(hex: string): { text: string; byteLen: number; cleanHex: string } {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  const pairs = clean.length - (clean.length % 2);
  const bytes = new Uint8Array(pairs / 2);
  for (let i = 0; i < pairs; i += 2) bytes[i / 2] = parseInt(clean.slice(i, i + 2), 16);
  return {
    text: new TextDecoder("utf-8", { fatal: false }).decode(bytes),
    byteLen: bytes.length,
    cleanHex: bytesToHex(bytes),
  };
}

function previewParseProto(src: string): ProtoSchema {
  const cleaned = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const pkg = /\bpackage\s+([a-zA-Z0-9_.]+)\s*;/.exec(cleaned)?.[1] ?? "";
  const services: ProtoService[] = [];
  const messages: ProtoMessage[] = [];

  const svcRe = /\bservice\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/g;
  for (let sm = svcRe.exec(cleaned); sm; sm = svcRe.exec(cleaned)) {
    const methods: ProtoMethod[] = [];
    const rpcRe =
      /\brpc\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*(stream\s+)?([A-Za-z0-9_.]+)\s*\)\s*returns\s*\(\s*(stream\s+)?([A-Za-z0-9_.]+)\s*\)/g;
    const body = sm[2] ?? "";
    for (let rm = rpcRe.exec(body); rm; rm = rpcRe.exec(body)) {
      methods.push({
        name: rm[1] ?? "",
        inputType: rm[3] ?? "",
        outputType: rm[5] ?? "",
        clientStreaming: Boolean(rm[2]),
        serverStreaming: Boolean(rm[4]),
      });
    }
    services.push({ name: sm[1] ?? "", methods });
  }

  const msgRe = /\bmessage\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/g;
  for (let mm = msgRe.exec(cleaned); mm; mm = msgRe.exec(cleaned)) {
    const fields: ProtoField[] = [];
    const fieldRe =
      /\b(repeated\s+|optional\s+)?([A-Za-z0-9_.]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\d+)/g;
    const body = mm[2] ?? "";
    for (let fm = fieldRe.exec(body); fm; fm = fieldRe.exec(body)) {
      const fieldType = fm[2] ?? "";
      if (fieldType !== "reserved" && fieldType !== "option") {
        fields.push({
          repeated: (fm[1] ?? "").trim() === "repeated",
          fieldType,
          name: fm[3] ?? "",
          number: Number(fm[4] ?? 0),
        });
      }
    }
    messages.push({ name: mm[1] ?? "", fields });
  }
  return { package: pkg, services, messages };
}

export function proxyInstallCa(): Promise<string> {
  return invokeOrPreview(
    "proxy_install_ca",
    undefined,
    () => "Preview mode: One-click Root CA installation runs in the desktop application."
  );
}

export function proxyResolveScript(result: ProxyScriptEvalResult): Promise<boolean> {
  return invokeOrPreview("proxy_resolve_script", { result }, () => true);
}

export async function subscribeProxyScriptEval(
  handler: (event: ProxyScriptEvalEvent) => void
): Promise<() => void> {
  if (ohos.isTauriRuntime()) {
    return listen<ProxyScriptEvalEvent>(PROXY_SCRIPT_EVAL_EVENT, (ev) => handler(ev.payload));
  }
  if (ohos.isOhosRuntime()) {
    return ohos.ohosListen<ProxyScriptEvalEvent>(PROXY_SCRIPT_EVAL_EVENT, handler);
  }
  return () => {};
}

export function grpcParseProto(protoSource: string): Promise<ProtoSchema> {
  return invokeOrPreview("grpc_parse_proto", { protoSource }, () => previewParseProto(protoSource));
}

export function grpcInvokeUnary(request: GrpcInvokeRequest): Promise<GrpcInvokeResponse> {
  return invokeOrPreview("grpc_invoke_unary", { request }, () => {
    let parsedReq: unknown = {};
    try {
      parsedReq = request.requestJson.trim() ? JSON.parse(request.requestJson) : {};
    } catch {
      parsedReq = request.requestJson;
    }
    const payload = JSON.stringify(
      { preview: true, service: request.serviceName, method: request.methodName, echo: parsedReq },
      null,
      2
    );
    const encoded = new TextEncoder().encode(payload);
    return {
      grpcStatus: 0,
      grpcMessage: "OK (Preview)",
      httpStatus: 200,
      durationMs: 18,
      sizeBytes: encoded.length,
      responseJson: payload,
      responseHeaders: [
        { key: "content-type", value: "application/grpc", enabled: true },
        { key: "grpc-status", value: "0", enabled: true },
      ],
      rawHex: bytesToHex(encoded),
    };
  });
}

export async function socketConnect(
  request: SocketConnectRequest,
  onFrame: (frame: SocketFrame) => void
): Promise<string> {
  if (ohos.isTauriRuntime()) {
    const channel = new Channel<SocketFrame>();
    channel.onmessage = onFrame;
    return invoke<string>("socket_connect", { request, onFrame: channel });
  }
  if (ohos.isOhosRuntime()) {
    return ohos.ohosOpenStreamChannel<SocketFrame>(
      "socket_connect", { request }, OHOS_SOCKET_FRAME_EVENT, "frame", onFrame
    );
  }
  const sessionId = `preview-sock-${Date.now().toString(36)}-${++previewFrameSeq}`;
  previewSockets.set(sessionId, {
    protocol: request.protocol, host: request.host, port: request.port, onFrame,
  });
  const msg = `Connected (preview) to ${request.protocol.toUpperCase()} ${request.host}:${request.port}`;
  onFrame({
    id: `sf-${++previewFrameSeq}`, sessionId, protocol: request.protocol, direction: "system",
    encoding: "utf8", payload: msg, hex: textToHex(msg), sizeBytes: msg.length, timestampMs: Date.now(),
  });
  return sessionId;
}

export async function socketSend(request: SocketSendRequest): Promise<void> {
  if (ohos.isTauriRuntime()) return invoke<void>("socket_send", { request });
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<void>("socket_send", { request });
  const session = previewSockets.get(request.sessionId);
  if (!session) throw new Error("Socket session is not connected");
  const decoded = request.encoding === "hex" ? hexToUtf8(request.payload) : null;
  const text = decoded ? decoded.text : request.payload;
  const hex = decoded ? decoded.cleanHex : textToHex(request.payload);
  const sizeBytes = decoded ? decoded.byteLen : new TextEncoder().encode(request.payload).length;
  session.onFrame({
    id: `sf-${++previewFrameSeq}`, sessionId: request.sessionId, protocol: session.protocol,
    direction: "out", encoding: request.encoding, payload: text, hex, sizeBytes, timestampMs: Date.now(),
  });
  const echo = `ECHO: ${text}`;
  setTimeout(() => {
    const cur = previewSockets.get(request.sessionId);
    if (!cur) return;
    cur.onFrame({
      id: `sf-${++previewFrameSeq}`, sessionId: request.sessionId, protocol: cur.protocol,
      direction: "in", encoding: "utf8", payload: echo, hex: textToHex(echo),
      sizeBytes: new TextEncoder().encode(echo).length, timestampMs: Date.now(),
    });
  }, 40);
}

export async function socketDisconnect(sessionId: string): Promise<void> {
  if (ohos.isTauriRuntime()) return invoke<void>("socket_disconnect", { sessionId });
  if (ohos.isOhosRuntime()) {
    try { await ohos.ohosInvoke<void>("socket_disconnect", { sessionId }); }
    finally { ohos.ohosCloseStreamChannel(sessionId); }
    return;
  }
  const session = previewSockets.get(sessionId);
  previewSockets.delete(sessionId);
  if (session) {
    const msg = "Disconnected";
    session.onFrame({
      id: `sf-${++previewFrameSeq}`, sessionId, protocol: session.protocol, direction: "system",
      encoding: "utf8", payload: msg, hex: textToHex(msg), sizeBytes: msg.length, timestampMs: Date.now(),
    });
  }
}

export function oauth2PkceStart(request: OAuth2PkceStartRequest): Promise<OAuth2PkceStartResult> {
  return invokeOrPreview("oauth2_pkce_start", { request }, () => {
    const sessionId = `pkce-${Date.now().toString(36)}`;
    const state = `st_${Math.random().toString(36).slice(2, 10)}`;
    const path = request.redirectPath?.trim() || "/callback";
    const redirectUri = `http://127.0.0.1:43821${path.startsWith("/") ? path : `/${path}`}`;
    const codeVerifier = `preview_verifier_${Date.now().toString(36)}`;
    const codeChallenge = "preview_s256_challenge";
    const sep = request.authorizeUrl.includes("?") ? "&" : "?";
    const params = new URLSearchParams({
      response_type: "code", client_id: request.clientId, redirect_uri: redirectUri,
      scope: request.scope, state, code_challenge: codeChallenge, code_challenge_method: "S256",
    });
    for (const extra of request.extraParams ?? []) {
      if (extra.enabled && extra.key.trim()) params.append(extra.key.trim(), extra.value);
    }
    return {
      sessionId, authorizeUrl: `${request.authorizeUrl}${sep}${params.toString()}`,
      redirectUri, state, codeVerifier, codeChallenge,
    };
  });
}

export function oauth2PkceComplete(request: OAuth2PkceCompleteRequest): Promise<OAuth2TokenResponse> {
  return invokeOrPreview("oauth2_pkce_complete", { request }, () => ({
    accessToken: `preview_pkce_token_${Date.now().toString(36)}`,
    tokenType: "Bearer",
    expiresIn: 3600,
    scope: null,
  }));
}

export function dbExecuteQuery(request: DbQueryRequest): Promise<DbQueryResponse> {
  return invokeOrPreview("db_execute_query", { request }, () => {
    const cmd = request.command.trim();
    const upper = cmd.toUpperCase();
    let value: unknown = {
      preview: true, engine: request.engine, target: `${request.host}:${request.port}`, command: cmd,
    };
    if (request.engine === "redis") {
      if (upper === "PING") value = "PONG";
      else if (upper.startsWith("KEYS")) value = ["session:1001", "user:42", "cache:config"];
      else if (upper.startsWith("INFO")) value = { redis_version: "7.2.0-preview", role: "master" };
      else if (upper.startsWith("GET ")) value = "preview_value";
    }
    return {
      ok: true,
      engine: request.engine,
      durationMs: 6,
      banner: `Preview ${request.engine.toUpperCase()} (${request.host}:${request.port})`,
      result: value,
      rawText: JSON.stringify(value, null, 2),
      error: null,
    };
  });
}
