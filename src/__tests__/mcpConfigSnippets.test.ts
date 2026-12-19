import { describe, expect, it } from "vitest";
import {
  buildDefaultArgsFromSchema,
  buildDefaultPromptArgs,
  buildMcpConfigSnippet,
  EXPOSED_MCP_TOOLS,
  maskMcpToken,
} from "../components/mcp/McpConfigSnippets";
import {
  mcpClientCallTool,
  mcpClientConnect,
  mcpClientDisconnect,
  mcpClientGetPrompt,
  mcpClientReadResource,
  mcpServerClearAudit,
  mcpServerListAudit,
  mcpServerRotateToken,
  mcpServerStart,
  mcpServerStatus,
  mcpServerStop,
  subscribeMcpClientLog,
} from "../services/mcpBridge";
import { DEFAULT_MCP_SERVER_CONFIG, type McpClientLogEntry } from "../types/mcp";

describe("McpConfigSnippets", () => {
  it("masks tokens while keeping prefix and trailing characters", () => {
    const masked = maskMcpToken("af_mcp_1234567890abcdef1234567890abcd");
    expect(masked.startsWith("af_mcp_")).toBe(true);
    expect(masked.endsWith("abcd")).toBe(true);
    expect(masked).not.toContain("1234567890abcdef");
  });

  it("generates valid JSON snippets for Streamable HTTP, Claude Code, and Claude Desktop", () => {
    const url = "http://127.0.0.1:9199/mcp";
    const token = "af_mcp_secret_token_9999";

    const httpJson = JSON.parse(
      buildMcpConfigSnippet("streamable_http", url, token, false)
    ) as { mcpServers: { apiforge: { url: string; headers: { Authorization: string } } } };
    expect(httpJson.mcpServers.apiforge.url).toBe(url);
    expect(httpJson.mcpServers.apiforge.headers.Authorization).toBe(`Bearer ${token}`);

    const maskedHttp = buildMcpConfigSnippet("streamable_http", url, token, true);
    expect(maskedHttp).not.toContain(token);

    const claudeCode = buildMcpConfigSnippet("claude_code", url, token, false);
    expect(claudeCode).toContain("claude mcp add --transport http apiforge");
    expect(claudeCode).toContain(`Bearer ${token}`);

    const claudeDesktop = JSON.parse(
      buildMcpConfigSnippet("claude_desktop", url, token, false)
    ) as { mcpServers: { apiforge: { command: string; args: string[] } } };
    expect(claudeDesktop.mcpServers.apiforge.command).toBe("npx");
    expect(claudeDesktop.mcpServers.apiforge.args).toContain("mcp-remote");
    expect(claudeDesktop.mcpServers.apiforge.args).toContain(url);
  });

  it("builds starter JSON args from JSON Schema properties & required fields", () => {
    const template = buildDefaultArgsFromSchema({
      type: "object",
      required: ["collection_id", "request_id"],
      properties: {
        collection_id: { type: "string" },
        request_id: { type: "string" },
        limit: { type: "integer", default: 25 },
        method: { type: "string", enum: ["GET", "POST"] },
        dryRun: { type: "boolean" },
        tags: { type: "array" },
      },
    });
    const parsed = JSON.parse(template) as Record<string, unknown>;
    expect(parsed.collection_id).toBe("");
    expect(parsed.request_id).toBe("");
    expect(parsed.limit).toBe(25);
    expect(parsed.method).toBe("GET");
    expect(parsed.dryRun).toBe(false);
    expect(parsed.tags).toEqual([]);
    expect(buildDefaultArgsFromSchema({})).toBe("{}");
  });

  it("builds starter JSON args for MCP prompts and exposes all 11 tools", () => {
    const promptJson = JSON.parse(
      buildDefaultPromptArgs([{ name: "collection_id" }, { name: "language" }])
    ) as Record<string, string>;
    expect(promptJson).toEqual({ collection_id: "", language: "" });
    expect(EXPOSED_MCP_TOOLS).toHaveLength(11);
  });
});

describe("mcpBridge browser preview fallback", () => {
  it("supports start, rotate, connect, invoke, audit, and stop without native host", async () => {
    await mcpServerClearAudit();
    const started = await mcpServerStart({ ...DEFAULT_MCP_SERVER_CONFIG, port: 9299 });
    expect(started.running).toBe(true);
    expect(started.port).toBe(9299);
    const prevToken = started.authToken;

    const rotated = await mcpServerRotateToken();
    expect(rotated.authToken).not.toBe(prevToken);

    const logs: McpClientLogEntry[] = [];
    const unsub = await subscribeMcpClientLog((entry) => logs.push(entry));
    const session = await mcpClientConnect({
      url: rotated.endpointUrl,
      headers: [{ key: "Authorization", value: `Bearer ${rotated.authToken}`, enabled: true }],
      envVariables: [],
      timeoutMs: 30000,
      verifyTls: true,
    });
    expect(session.tools.length).toBeGreaterThan(0);
    expect(session.resources.length).toBeGreaterThan(0);

    const toolRes = await mcpClientCallTool(session.sessionId, "list_collections", {});
    expect(toolRes.ok).toBe(true);

    const resData = await mcpClientReadResource(session.sessionId, "apiforge://environments");
    expect(resData.ok).toBe(true);

    const promptRes = await mcpClientGetPrompt(session.sessionId, "generate-api-client", {
      collection_id: "col-1",
      language: "typescript",
    });
    expect(promptRes.ok).toBe(true);

    expect(logs.length).toBeGreaterThan(0);
    const audit = await mcpServerListAudit();
    expect(audit.length).toBeGreaterThan(0);

    await mcpClientDisconnect(session.sessionId);
    unsub();
    const stopped = await mcpServerStop();
    expect(stopped.running).toBe(false);
    expect((await mcpServerStatus()).running).toBe(false);
  });
});
