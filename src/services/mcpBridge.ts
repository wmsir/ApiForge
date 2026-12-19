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
import {
  isDesktopOrHarmonyRuntime,
  isOhosRuntime,
  isTauriRuntime,
  ohosInvoke,
  ohosListen,
} from "./ohosBridge";

function invokeNative<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return isTauriRuntime() ? invoke<T>(cmd, args) : ohosInvoke<T>(cmd, args);
}

export async function mcpServerStatus(): Promise<McpServerStatus> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpServerStatus();
  return invokeNative<McpServerStatus>("mcp_server_status");
}

export async function mcpServerStart(config: McpServerConfig): Promise<McpServerStatus> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpServerStart(config);
  return invokeNative<McpServerStatus>("mcp_server_start", { config });
}

export async function mcpServerStop(): Promise<McpServerStatus> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpServerStop();
  return invokeNative<McpServerStatus>("mcp_server_stop");
}

export async function mcpServerRotateToken(): Promise<McpServerStatus> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpServerRotateToken();
  return invokeNative<McpServerStatus>("mcp_server_rotate_token");
}

export async function mcpServerUpdateConfig(config: McpServerConfig): Promise<McpServerStatus> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpServerUpdateConfig(config);
  return invokeNative<McpServerStatus>("mcp_server_update_config", { config });
}

export async function mcpServerListAudit(): Promise<McpAuditEntry[]> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpServerListAudit();
  return invokeNative<McpAuditEntry[]>("mcp_server_list_audit");
}

export async function mcpServerClearAudit(): Promise<McpServerStatus> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpServerClearAudit();
  return invokeNative<McpServerStatus>("mcp_server_clear_audit");
}

export async function subscribeMcpAudit(
  handler: (entry: McpAuditEntry) => void
): Promise<() => void> {
  if (isTauriRuntime()) return listen<McpAuditEntry>("apiforge://mcp-audit", (ev) => handler(ev.payload));
  if (isOhosRuntime()) return ohosListen<McpAuditEntry>("apiforge://mcp-audit", handler);
  return preview.previewSubscribeAudit(handler);
}

export async function subscribeMcpWorkspaceChanged(handler: () => void): Promise<() => void> {
  if (isTauriRuntime()) return listen<unknown>("apiforge://mcp-workspace-changed", () => handler());
  if (isOhosRuntime()) return ohosListen<unknown>("apiforge://mcp-workspace-changed", () => handler());
  return preview.previewSubscribeWorkspace(handler);
}

export async function subscribeMcpClientLog(
  handler: (entry: McpClientLogEntry) => void
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<McpClientLogEntry>("apiforge://mcp-client-log", (ev) => handler(ev.payload));
  }
  if (isOhosRuntime()) return ohosListen<McpClientLogEntry>("apiforge://mcp-client-log", handler);
  return preview.previewSubscribeClientLog(handler);
}

export async function mcpClientConnect(
  request: McpClientConnectRequest
): Promise<McpClientSessionInfo> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpClientConnect(request);
  return invokeNative<McpClientSessionInfo>("mcp_client_connect", { request });
}

export async function mcpClientDisconnect(sessionId: string): Promise<boolean> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpClientDisconnect(sessionId);
  return invokeNative<boolean>("mcp_client_disconnect", { sessionId });
}

export async function mcpClientCallTool(
  sessionId: string,
  name: string,
  args: Record<string, unknown>
): Promise<McpClientCallResult> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpClientCallTool(sessionId, name, args);
  return invokeNative<McpClientCallResult>("mcp_client_call_tool", { sessionId, name, args });
}

export async function mcpClientReadResource(
  sessionId: string,
  uri: string
): Promise<McpClientCallResult> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpClientReadResource(sessionId, uri);
  return invokeNative<McpClientCallResult>("mcp_client_read_resource", { sessionId, uri });
}

export async function mcpClientGetPrompt(
  sessionId: string,
  name: string,
  args: Record<string, unknown>
): Promise<McpClientCallResult> {
  if (!isDesktopOrHarmonyRuntime()) return preview.previewMcpClientGetPrompt(sessionId, name, args);
  return invokeNative<McpClientCallResult>("mcp_client_get_prompt", { sessionId, name, args });
}