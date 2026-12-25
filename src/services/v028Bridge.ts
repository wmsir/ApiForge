import { Channel, invoke } from "@tauri-apps/api/core";
import type { GrpcInvokeResponse, ProtoSchema } from "../types/protocols";
import type {
  ClientCertConfig,
  GrpcReflectRequest,
  GrpcStreamFrame,
  GrpcStreamRequest,
  WorkspaceAssetKind,
} from "../types/v028";
import * as ohos from "./ohosBridge";

export const OHOS_GRPC_STREAM_FRAME_EVENT = "apiforge://grpc-stream-frame";

const ASSETS_STORAGE_PREFIX = "apiforge.assets.v1.";
const CERTS_STORAGE_KEY = "apiforge.client_certs.v1";
const memoryAssetStores = new Map<WorkspaceAssetKind, Record<string, unknown>>();
let memoryCertsStore: ClientCertConfig[] = [];

function invokeOrPreview<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  fallback: () => T | Promise<T>
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" && localStorage !== null ? localStorage : null;
  } catch {
    return null;
  }
}

function readAssetMap(kind: WorkspaceAssetKind): Record<string, unknown> {
  const storage = getStorage();
  if (!storage) return { ...(memoryAssetStores.get(kind) ?? {}) };
  try {
    const raw = storage.getItem(`${ASSETS_STORAGE_PREFIX}${kind}`);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch { /* ignore corrupt storage */ }
  return {};
}

function writeAssetMap(kind: WorkspaceAssetKind, map: Record<string, unknown>): void {
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(`${ASSETS_STORAGE_PREFIX}${kind}`, JSON.stringify(map));
      return;
    } catch { /* fall back to memory */ }
  }
  memoryAssetStores.set(kind, { ...map });
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

function previewReflectSchema(endpoint: string): ProtoSchema {
  const host = endpoint.replace(/^https?:\/\//i, "").split("/")[0] || "localhost";
  return {
    package: "apiforge.preview.v1",
    services: [
      {
        name: "HealthService",
        methods: [
          { name: "Check", inputType: "HealthCheckRequest", outputType: "HealthCheckResponse", clientStreaming: false, serverStreaming: false },
          { name: "Watch", inputType: "HealthCheckRequest", outputType: "HealthCheckResponse", clientStreaming: false, serverStreaming: true },
        ],
      },
    ],
    messages: [
      { name: "HealthCheckRequest", fields: [{ number: 1, name: "service", fieldType: "string", repeated: false }] },
      {
        name: "HealthCheckResponse",
        fields: [
          { number: 1, name: "status", fieldType: "string", repeated: false },
          { number: 2, name: "endpoint", fieldType: "string", repeated: false },
          { number: 3, name: "host", fieldType: "string", repeated: false },
        ],
      },
      {
        name: "PreviewMetadata",
        fields: [{ number: 1, name: host.replace(/[^a-zA-Z0-9_]/g, "_") || "host", fieldType: "string", repeated: false }],
      },
    ],
  };
}

export function grpcReflectServices(req: GrpcReflectRequest): Promise<ProtoSchema> {
  const request: GrpcReflectRequest = {
    endpoint: req.endpoint,
    metadata: req.metadata ?? [],
    timeoutMs: req.timeoutMs ?? 15000,
    verifyTls: req.verifyTls ?? true,
  };
  return invokeOrPreview("grpc_reflect_services", { request }, () => previewReflectSchema(request.endpoint));
}

export async function grpcInvokeStream(
  req: GrpcStreamRequest,
  onFrame: (frame: GrpcStreamFrame) => void
): Promise<GrpcInvokeResponse> {
  const request: GrpcStreamRequest = {
    endpoint: req.endpoint,
    protoSource: req.protoSource ?? "",
    protoImports: req.protoImports ?? {},
    serviceName: req.serviceName,
    methodName: req.methodName,
    messagesJson: req.messagesJson,
    metadata: req.metadata ?? [],
    timeoutMs: req.timeoutMs ?? 30000,
    verifyTls: req.verifyTls ?? true,
  };

  if (ohos.isTauriRuntime()) {
    const channel = new Channel<GrpcStreamFrame>();
    channel.onmessage = onFrame;
    return invoke<GrpcInvokeResponse>("grpc_invoke_stream", { request, onFrame: channel });
  }
  if (ohos.isOhosRuntime()) {
    return ohos.ohosInvokeChannel<GrpcInvokeResponse, GrpcStreamFrame>(
      "grpc_invoke_stream",
      { request },
      OHOS_GRPC_STREAM_FRAME_EVENT,
      "frame",
      onFrame
    );
  }

  const inputs = request.messagesJson.length > 0 ? request.messagesJson : ["{}"];
  const frames: unknown[] = [];
  const encoder = new TextEncoder();
  let totalBytes = 0;

  for (let i = 0; i < inputs.length; i++) {
    let parsed: unknown = {};
    const raw = inputs[i] ?? "{}";
    try { parsed = raw.trim() ? JSON.parse(raw) : {}; } catch { parsed = raw; }
    const obj = { preview: true, index: i, service: request.serviceName, method: request.methodName, echo: parsed };
    const payloadJson = JSON.stringify(obj, null, 2);
    const sizeBytes = encoder.encode(payloadJson).length;
    totalBytes += sizeBytes;
    frames.push(obj);
    onFrame({ index: i, payloadJson, sizeBytes, timestampMs: Date.now() });
  }

  const responseJson = JSON.stringify(frames, null, 2);
  return {
    grpcStatus: 0,
    grpcMessage: "OK (Preview)",
    httpStatus: 200,
    durationMs: Math.max(12, inputs.length * 10),
    sizeBytes: totalBytes,
    responseJson,
    responseHeaders: [
      { key: "content-type", value: "application/grpc", enabled: true },
      { key: "grpc-status", value: "0", enabled: true },
    ],
    rawHex: bytesToHex(encoder.encode(responseJson).slice(0, 256)),
  };
}

export function listWorkspaceAssets<T>(kind: WorkspaceAssetKind): Promise<T[]> {
  return invokeOrPreview("list_workspace_assets", { kind }, () => Object.values(readAssetMap(kind)) as T[]);
}

export function saveWorkspaceAsset<T>(kind: WorkspaceAssetKind, id: string, payload: T): Promise<T> {
  return invokeOrPreview("save_workspace_asset", { kind, id, payload }, () => {
    const cleanId = id.trim();
    if (!cleanId) throw new Error("Asset id is required");
    const map = readAssetMap(kind);
    map[cleanId] = payload;
    writeAssetMap(kind, map);
    return payload;
  });
}

export function deleteWorkspaceAsset(kind: WorkspaceAssetKind, id: string): Promise<boolean> {
  return invokeOrPreview("delete_workspace_asset", { kind, id }, () => {
    const cleanId = id.trim();
    const map = readAssetMap(kind);
    if (!(cleanId in map)) return false;
    delete map[cleanId];
    writeAssetMap(kind, map);
    return true;
  });
}

export function listClientCerts(): Promise<ClientCertConfig[]> {
  return invokeOrPreview("list_client_certs", undefined, () => {
    const storage = getStorage();
    if (!storage) return [...memoryCertsStore];
    try {
      const raw = storage.getItem(CERTS_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) return parsed as ClientCertConfig[];
    } catch { /* ignore corrupt storage */ }
    return [];
  });
}

export function saveClientCerts(certs: ClientCertConfig[]): Promise<ClientCertConfig[]> {
  return invokeOrPreview("save_client_certs", { certs }, () => {
    const cloned = structuredClone(certs);
    const storage = getStorage();
    if (storage) {
      try {
        storage.setItem(CERTS_STORAGE_KEY, JSON.stringify(cloned));
        return cloned;
      } catch { /* fall back to memory */ }
    }
    memoryCertsStore = cloned;
    return cloned;
  });
}
