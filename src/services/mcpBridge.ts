import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  McpAuditEntry,
  McpClientCallResult,
  McpClientConnectRequest,
  McpClientLogEntry,
  McpClientSessionInfo,
  McpServerConfig,
  McpServerStatus,
} from "../types/mcp";
import * as preview from "./mcpPreviewMock";

function isDesktopHost(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function mcpServerStatus(): Promise<McpServerStatus> {
  if (!isDesktopHost()) return preview.previewMcpServerStatus();
  return invoke<McpServerStatus>("mcp_server_status");
}

export async function mcpServerStart(config: McpServerConfig): Promise<McpServerStatus> {
  if (!isDesktopHost()) return preview.previewMcpServerStart(config);
  return invoke<McpServerStatus>("mcp_server_start", { config });
}

export async function mcpServerStop(): Promise<McpServerStatus> {
  if (!isDesktopHost()) return preview.previewMcpServerStop();
  return invoke<McpServerStatus>("mcp_server_stop");
}

export async function mcpServerRotateToken(): Promise<McpServerStatus> {
  if (!isDesktopHost()) return preview.previewMcpServerRotateToken();
  return invoke<McpServerStatus>("mcp_server_rotate_token");
}

export async function mcpServerUpdateConfig(config: McpServerConfig): Promise<McpServerStatus> {
  if (!isDesktopHost()) return preview.previewMcpServerUpdateConfig(config);
  return invoke<McpServerStatus>("mcp_server_update_config", { config });
}

export async function mcpServerListAudit(): Promise<McpAuditEntry[]> {
  if (!isDesktopHost()) return preview.previewMcpServerListAudit();
  return invoke<McpAuditEntry[]>("mcp_server_list_audit");
}

export async function mcpServerClearAudit(): Promise<McpServerStatus> {
  if (!isDesktopHost()) return preview.previewMcpServerClearAudit();
  return invoke<McpServerStatus>("mcp_server_clear_audit");
}

export async function subscribeMcpAudit(
  handler: (entry: McpAuditEntry) => void
): Promise<() => void> {
  if (!isDesktopHost()) return preview.previewSubscribeAudit(handler);
  return listen<McpAuditEntry>("apiforge://mcp-audit", (ev) => handler(ev.payload));
}

export async function subscribeMcpWorkspaceChanged(handler: () => void): Promise<() => void> {
  if (!isDesktopHost()) return preview.previewSubscribeWorkspace(handler);
  return listen<unknown>("apiforge://mcp-workspace-changed", () => handler());
}

export async function subscribeMcpClientLog(
  handler: (entry: McpClientLogEntry) => void
): Promise<() => void> {
  if (!isDesktopHost()) return preview.previewSubscribeClientLog(handler);
  return listen<McpClientLogEntry>("apiforge://mcp-client-log", (ev) => handler(ev.payload));
}

export async function mcpClientConnect(
  request: McpClientConnectRequest
): Promise<McpClientSessionInfo> {
  if (!isDesktopHost()) return preview.previewMcpClientConnect(request);
  return invoke<McpClientSessionInfo>("mcp_client_connect", { request });
}

export async function mcpClientDisconnect(sessionId: string): Promise<boolean> {
  if (!isDesktopHost()) return preview.previewMcpClientDisconnect(sessionId);
  return invoke<boolean>("mcp_client_disconnect", { sessionId });
}

export async function mcpClientCallTool(
  sessionId: string,
  name: string,
  args: Record<string, unknown>
): Promise<McpClientCallResult> {
  if (!isDesktopHost()) return preview.previewMcpClientCallTool(sessionId, name, args);
  return invoke<McpClientCallResult>("mcp_client_call_tool", { sessionId, name, args });
}

export async function mcpClientReadResource(
  sessionId: string,
  uri: string
): Promise<McpClientCallResult> {
  if (!isDesktopHost()) return preview.previewMcpClientReadResource(sessionId, uri);
  return invoke<McpClientCallResult>("mcp_client_read_resource", { sessionId, uri });
}

export async function mcpClientGetPrompt(
  sessionId: string,
  name: string,
  args: Record<string, unknown>
): Promise<McpClientCallResult> {
  if (!isDesktopHost()) return preview.previewMcpClientGetPrompt(sessionId, name, args);
  return invoke<McpClientCallResult>("mcp_client_get_prompt", { sessionId, name, args });
}
