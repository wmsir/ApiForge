import type {
  McpAuditEntry,
  McpClientCallResult,
  McpClientConnectRequest,
  McpClientLogEntry,
  McpClientSessionInfo,
  McpPromptInfo,
  McpResourceInfo,
  McpServerConfig,
  McpServerStatus,
  McpToolInfo,
} from "../types/mcp";
import { DEFAULT_MCP_SERVER_CONFIG } from "../types/mcp";
import * as fb from "./fallbackMock";

function makeHexToken(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return `af_mcp_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function makeLogId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

let serverConfig: McpServerConfig = { ...DEFAULT_MCP_SERVER_CONFIG };
let serverRunning = false;
let authToken = makeHexToken();
let totalRequests = 0;
let rejectedRequests = 0;
let auditEntries: McpAuditEntry[] = [];

const activeSessions = new Map<string, McpClientSessionInfo>();
const auditListeners = new Set<(entry: McpAuditEntry) => void>();
const workspaceListeners = new Set<() => void>();
const clientLogListeners = new Set<(entry: McpClientLogEntry) => void>();

function emitAudit(entry: McpAuditEntry): void {
  auditEntries = [entry, ...auditEntries].slice(0, 200);
  auditListeners.forEach((cb) => cb(entry));
}

function emitClientLog(entry: McpClientLogEntry): void {
  clientLogListeners.forEach((cb) => cb(entry));
}

const PREVIEW_TOOLS: McpToolInfo[] = [
  {
    name: "list_collections",
    description: "List local YAML API collections with request counts.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "search_endpoints",
    description: "Search endpoints across collections by keyword or HTTP method.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
        limit: { type: "integer", default: 25 },
      },
    },
  },
  {
    name: "get_endpoint_detail",
    description: "Read a single endpoint definition with secrets automatically redacted.",
    inputSchema: {
      type: "object",
      required: ["collection_id", "request_id"],
      properties: { collection_id: { type: "string" }, request_id: { type: "string" } },
    },
  },
  {
    name: "list_environments",
    description: "List environment profiles and variable keys (secret values redacted).",
    inputSchema: { type: "object", properties: {} },
  },
];

const PREVIEW_PROMPTS: McpPromptInfo[] = [
  {
    name: "generate-api-client",
    description: "Generate a typed API client from a local collection",
    arguments: [
      { name: "collection_id", required: true },
      { name: "language", required: true },
    ],
  },
  {
    name: "debug-endpoint",
    description: "Analyze an endpoint configuration and propose diagnostic checks",
    arguments: [
      { name: "collection_id", required: true },
      { name: "request_id", required: true },
    ],
  },
];

export function previewMcpServerStatus(): McpServerStatus {
  return {
    running: serverRunning,
    port: serverConfig.port,
    endpointUrl: `http://127.0.0.1:${serverConfig.port}/mcp`,
    authToken,
    config: structuredClone(serverConfig),
    activeSessions: activeSessions.size,
    totalRequests,
    rejectedRequests,
  };
}

export function previewMcpServerStart(config: McpServerConfig): McpServerStatus {
  serverConfig = structuredClone(config);
  serverRunning = true;
  return previewMcpServerStatus();
}

export function previewMcpServerStop(): McpServerStatus {
  serverRunning = false;
  return previewMcpServerStatus();
}

export function previewMcpServerRotateToken(): McpServerStatus {
  authToken = makeHexToken();
  return previewMcpServerStatus();
}

export function previewMcpServerUpdateConfig(config: McpServerConfig): McpServerStatus {
  serverConfig = structuredClone(config);
  return previewMcpServerStatus();
}

export function previewMcpServerListAudit(): McpAuditEntry[] {
  return structuredClone(auditEntries);
}

export function previewMcpServerClearAudit(): McpServerStatus {
  auditEntries = [];
  return previewMcpServerStatus();
}

export function previewSubscribeAudit(handler: (entry: McpAuditEntry) => void): () => void {
  auditListeners.add(handler);
  return () => auditListeners.delete(handler);
}

export function previewSubscribeWorkspace(handler: () => void): () => void {
  workspaceListeners.add(handler);
  return () => workspaceListeners.delete(handler);
}

export function previewSubscribeClientLog(handler: (entry: McpClientLogEntry) => void): () => void {
  clientLogListeners.add(handler);
  return () => clientLogListeners.delete(handler);
}

export async function previewMcpClientConnect(
  request: McpClientConnectRequest
): Promise<McpClientSessionInfo> {
  const started = performance.now();
  const snap = fb.previewSnapshot();
  const resources: McpResourceInfo[] = [
    ...snap.collections.map((c) => ({
      uri: `apiforge://collections/${c.id}`,
      name: `${c.name} (OpenAPI 3.0)`,
      description: c.description || "Redacted OpenAPI specification",
      mimeType: "application/yaml",
    })),
    {
      uri: "apiforge://environments",
      name: "Workspace Environments",
      description: "Environment profiles with secret values redacted",
      mimeType: "application/json",
    },
  ];
  const sessionId = makeLogId("mcp-sess");
  emitClientLog({
    id: makeLogId("rpc-out"),
    timestampMs: Date.now(),
    direction: "out",
    method: "initialize",
    durationMs: null,
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  });
  await new Promise((r) => setTimeout(r, 45));
  const elapsed = Math.max(4, Math.round(performance.now() - started));
  const session: McpClientSessionInfo = {
    sessionId,
    url: request.url,
    serverName: "ApiForge MCP Preview",
    serverVersion: "0.2.8",
    protocolVersion: "2025-03-26",
    capabilities: { tools: {}, resources: {}, prompts: {} },
    tools: structuredClone(PREVIEW_TOOLS),
    resources,
    prompts: structuredClone(PREVIEW_PROMPTS),
  };
  activeSessions.set(sessionId, session);
  emitClientLog({
    id: makeLogId("rpc-in"),
    timestampMs: Date.now(),
    direction: "in",
    method: "initialize",
    durationMs: elapsed,
    payload: JSON.stringify({
      protocolVersion: session.protocolVersion,
      serverInfo: { name: session.serverName, version: session.serverVersion },
      capabilities: session.capabilities,
    }),
  });
  if (serverRunning && request.url.includes(`:${serverConfig.port}/mcp`)) {
    totalRequests += 1;
    emitAudit({
      id: makeLogId("aud"),
      timestampMs: Date.now(),
      method: "initialize",
      toolName: null,
      status: "ok",
      durationMs: elapsed,
      summary: "Client connected in preview mode",
    });
  }
  return structuredClone(session);
}

export function previewMcpClientDisconnect(sessionId: string): boolean {
  return activeSessions.delete(sessionId);
}

export async function previewMcpClientCallTool(
  sessionId: string,
  name: string,
  args: Record<string, unknown>
): Promise<McpClientCallResult> {
  if (!activeSessions.has(sessionId)) throw new Error("MCP session is not connected");
  const snap = fb.previewSnapshot();
  emitClientLog({
    id: makeLogId("rpc-out"),
    timestampMs: Date.now(),
    direction: "out",
    method: `tools/call:${name}`,
    durationMs: null,
    payload: JSON.stringify({ name, arguments: args }),
  });
  await new Promise((r) => setTimeout(r, 35));
  const content: unknown =
    name === "list_collections"
      ? snap.collections.map((c) => ({ id: c.id, name: c.name, requestCount: c.requests.length }))
      : name === "list_environments"
        ? snap.environments.profiles.map((p) => ({
            id: p.id,
            name: p.name,
            keys: p.variables.map((v) => ({ key: v.key, secret: v.secret })),
          }))
        : { preview: true, tool: name, arguments: args };
  const rawJson = JSON.stringify({ content }, null, 2);
  emitClientLog({
    id: makeLogId("rpc-in"),
    timestampMs: Date.now(),
    direction: "in",
    method: `tools/call:${name}`,
    durationMs: 35,
    payload: rawJson,
  });
  if (serverRunning) {
    totalRequests += 1;
    emitAudit({
      id: makeLogId("aud"),
      timestampMs: Date.now(),
      method: "tools/call",
      toolName: name,
      status: "ok",
      durationMs: 35,
      summary: `Executed ${name}`,
    });
  }
  return { ok: true, durationMs: 35, content, rawJson, error: null, truncated: false };
}

export async function previewMcpClientReadResource(
  sessionId: string,
  uri: string
): Promise<McpClientCallResult> {
  if (!activeSessions.has(sessionId)) throw new Error("MCP session is not connected");
  const snap = fb.previewSnapshot();
  const content: unknown = uri.endsWith("/environments")
    ? {
        activeId: snap.environments.activeId,
        profiles: snap.environments.profiles.map((p) => ({
          id: p.id,
          name: p.name,
          variables: p.variables.map((v) => ({
            key: v.key,
            value: v.secret ? "[REDACTED]" : v.value,
            secret: v.secret,
          })),
        })),
      }
    : { uri, preview: true };
  const rawJson = JSON.stringify(content, null, 2);
  emitClientLog({
    id: makeLogId("rpc-in"),
    timestampMs: Date.now(),
    direction: "in",
    method: "resources/read",
    durationMs: 16,
    payload: rawJson,
  });
  return { ok: true, durationMs: 16, content, rawJson, error: null, truncated: false };
}

export async function previewMcpClientGetPrompt(
  sessionId: string,
  name: string,
  args: Record<string, unknown>
): Promise<McpClientCallResult> {
  if (!activeSessions.has(sessionId)) throw new Error("MCP session is not connected");
  const content = {
    description: `Preview prompt for ${name}`,
    messages: [{ role: "user", content: { type: "text", text: `${name}: ${JSON.stringify(args)}` } }],
  };
  const rawJson = JSON.stringify(content, null, 2);
  emitClientLog({
    id: makeLogId("rpc-in"),
    timestampMs: Date.now(),
    direction: "in",
    method: "prompts/get",
    durationMs: 14,
    payload: rawJson,
  });
  return { ok: true, durationMs: 14, content, rawJson, error: null, truncated: false };
}
