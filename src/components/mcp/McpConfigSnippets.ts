export type McpConfigTarget = "streamable_http" | "claude_code" | "claude_desktop";

export interface McpConfigTargetOption {
  id: McpConfigTarget;
  label: string;
}

export const MCP_CONFIG_TARGETS: readonly McpConfigTargetOption[] = [
  { id: "streamable_http", label: "Cursor / VS Code / Antigravity" },
  { id: "claude_code", label: "Claude Code" },
  { id: "claude_desktop", label: "Claude Desktop (mcp-remote)" },
] as const;

export type McpToolScope = "read" | "write" | "execute";

export interface ExposedMcpToolMeta {
  name: string;
  scope: McpToolScope;
}

export const EXPOSED_MCP_TOOLS: readonly ExposedMcpToolMeta[] = [
  { name: "list_collections", scope: "read" },
  { name: "search_endpoints", scope: "read" },
  { name: "get_endpoint_detail", scope: "read" },
  { name: "list_environments", scope: "read" },
  { name: "export_collection_openapi", scope: "read" },
  { name: "generate_code_snippet", scope: "read" },
  { name: "list_recent_history", scope: "read" },
  { name: "upsert_endpoint", scope: "write" },
  { name: "upsert_mock_rule", scope: "write" },
  { name: "send_saved_request", scope: "execute" },
  { name: "run_collection_tests", scope: "execute" },
] as const;

export function maskMcpToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return "af_mcp_••••••••";
  if (trimmed.length <= 12) return "••••••••••••";
  const prefix = trimmed.startsWith("af_mcp_") ? "af_mcp_" : trimmed.slice(0, 4);
  const tail = trimmed.slice(-4);
  return `${prefix}••••••••••••${tail}`;
}

export function buildMcpConfigSnippet(
  target: McpConfigTarget,
  endpointUrl: string,
  authToken: string,
  maskToken = false
): string {
  const safeUrl = endpointUrl.trim() || "http://127.0.0.1:9199/mcp";
  const tokenText = maskToken ? maskMcpToken(authToken) : authToken || "<YOUR_MCP_TOKEN>";

  if (target === "streamable_http") {
    return JSON.stringify(
      {
        mcpServers: {
          apiforge: {
            url: safeUrl,
            headers: {
              Authorization: `Bearer ${tokenText}`,
            },
          },
        },
      },
      null,
      2
    );
  }

  if (target === "claude_code") {
    const cli = [
      `claude mcp add --transport http apiforge ${safeUrl} \\`,
      `  --header "Authorization: Bearer ${tokenText}"`,
    ].join("\n");
    const mcpJson = JSON.stringify(
      {
        mcpServers: {
          apiforge: {
            type: "http",
            url: safeUrl,
            headers: {
              Authorization: `Bearer ${tokenText}`,
            },
          },
        },
      },
      null,
      2
    );
    return `# CLI\n${cli}\n\n# .mcp.json\n${mcpJson}`;
  }

  return JSON.stringify(
    {
      mcpServers: {
        apiforge: {
          command: "npx",
          args: [
            "-y",
            "mcp-remote",
            safeUrl,
            "--header",
            `Authorization:Bearer ${tokenText}`,
          ],
        },
      },
    },
    null,
    2
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sampleValueForSchema(propSchema: unknown, depth: number): unknown {
  if (!isRecord(propSchema)) return "";
  if ("default" in propSchema && propSchema.default !== undefined) {
    return propSchema.default;
  }
  if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) {
    return propSchema.enum[0];
  }
  const rawType = propSchema.type;
  const schemaType = Array.isArray(rawType)
    ? String(rawType.find((t) => t !== "null") ?? "string")
    : typeof rawType === "string"
      ? rawType
      : isRecord(propSchema.properties)
        ? "object"
        : "string";

  switch (schemaType) {
    case "string":
      return "";
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "array":
      return [];
    case "object": {
      if (depth >= 2 || !isRecord(propSchema.properties)) return {};
      const nested: Record<string, unknown> = {};
      const reqList = Array.isArray(propSchema.required)
        ? propSchema.required.map((r) => String(r))
        : [];
      const keys = Object.keys(propSchema.properties);
      const selectedKeys = reqList.length > 0 ? reqList : keys.slice(0, 4);
      for (const k of selectedKeys) {
        if (k in propSchema.properties) {
          nested[k] = sampleValueForSchema(propSchema.properties[k], depth + 1);
        }
      }
      return nested;
    }
    default:
      return "";
  }
}

export function buildDefaultArgsFromSchema(schema: Record<string, unknown>): string {
  if (!isRecord(schema)) return "{}";
  const props = schema.properties;
  if (!isRecord(props)) return "{}";
  const allKeys = Object.keys(props);
  if (allKeys.length === 0) return "{}";

  const requiredSet = new Set<string>(
    Array.isArray(schema.required) ? schema.required.map((item) => String(item)) : []
  );

  const orderedKeys = [
    ...allKeys.filter((k) => requiredSet.has(k)),
    ...allKeys.filter((k) => !requiredSet.has(k)),
  ];

  const includeKeys =
    orderedKeys.length <= 6
      ? orderedKeys
      : requiredSet.size > 0
        ? orderedKeys.filter((k) => requiredSet.has(k))
        : orderedKeys.slice(0, 6);

  const result: Record<string, unknown> = {};
  for (const key of includeKeys) {
    result[key] = sampleValueForSchema(props[key], 0);
  }
  return JSON.stringify(result, null, 2);
}

export function buildDefaultPromptArgs(promptArgs: Record<string, unknown>[]): string {
  if (!Array.isArray(promptArgs) || promptArgs.length === 0) return "{}";
  const obj: Record<string, string> = {};
  for (const item of promptArgs) {
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (name) obj[name] = "";
  }
  return JSON.stringify(obj, null, 2);
}
