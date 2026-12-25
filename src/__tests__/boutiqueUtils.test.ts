import { describe, expect, it } from "vitest";
import { createEmptyRequest, DEFAULT_ENVIRONMENTS, DEFAULT_SETTINGS } from "../data/defaults";
import {
  buildMockRuleFromResponse,
  extractQueryParamsFromUrl,
  resolveEffectiveRequest,
} from "../hooks/workbenchHelpers";
import type { CollectionFile, ProxyTrafficEntry, StreamFrame } from "../types/api";
import { formatBenchmarkJson, formatBenchmarkMarkdown } from "../utils/benchmarkReport";
import { buildSanitizedDiagnosticsReport } from "../utils/diagnostics";
import { buildGraphqlOperationStub, parseIntrospectionResponse } from "../utils/graphqlSchema";
import { exportProxyEntriesToHar } from "../utils/harExport";
import { assembleAiStream } from "../utils/sseAiParser";

describe("boutique workbench utilities", () => {
  it("resolves collection inherited auth and case-insensitive headers", () => {
    const col: CollectionFile = {
      id: "c1",
      name: "Core",
      fileName: "core.yaml",
      description: "",
      auth: { type: "bearer", token: "{{token}}" },
      headers: [
        { key: "X-Org", value: "fwpt", enabled: true },
        { key: "Accept", value: "application/xml", enabled: true },
      ],
      requests: [],
    };
    const req = {
      ...createEmptyRequest(),
      auth: { type: "inherit" as const },
      headers: [{ key: "accept", value: "application/json", enabled: true }],
    };
    const eff = resolveEffectiveRequest(req, col);
    expect(eff.auth).toEqual({ type: "bearer", token: "{{token}}" });
    expect(eff.headers.map((h) => `${h.key}:${h.value}`)).toEqual([
      "X-Org:fwpt",
      "accept:application/json",
    ]);
  });

  it("extracts URL query parameters cleanly while preserving hash", () => {
    const out = extractQueryParamsFromUrl("https://api.test/items?page=2&q=hello+world#top", []);
    expect(out.cleanUrl).toBe("https://api.test/items#top");
    expect(out.added).toBe(2);
    expect(out.params).toEqual([
      { key: "page", value: "2", enabled: true },
      { key: "q", value: "hello world", enabled: true },
    ]);
  });

  it("builds mock rule from HTTP response and exports HAR 1.2 from proxy entries", () => {
    const req = { ...createEmptyRequest(), method: "POST", url: "https://api.test/v1/orders/:id?dry=1" };
    const rule = buildMockRuleFromResponse(req, {
      status: 201,
      statusText: "Created",
      durationMs: 25,
      sizeBytes: 12,
      headers: [],
      body: '{"ok":true}',
      contentType: "application/json",
      finalUrl: req.url,
      assertions: [],
    });
    expect(rule.method).toBe("POST");
    expect(rule.path).toBe("/v1/orders/:id");
    expect(rule.status).toBe(201);

    const entries: ProxyTrafficEntry[] = [
      {
        id: "p1",
        timestampMs: 1700000000000,
        method: "GET",
        url: "https://api.test/ping?a=1",
        status: 200,
        durationMs: 18,
        requestHeaders: [{ key: "Authorization", value: "[REDACTED]", enabled: true }],
        responseHeaders: [{ key: "Content-Type", value: "application/json", enabled: true }],
        requestBodyPreview: "",
        responseBodyPreview: '{"pong":true}',
        sizeBytes: 13,
      },
    ];
    const har = JSON.parse(exportProxyEntriesToHar(entries)) as { log: { version: string; entries: unknown[] } };
    expect(har.log.version).toBe("1.2");
    expect(har.log.entries).toHaveLength(1);
  });

  it("assembles OpenAI/DeepSeek/Anthropic/Gemini AI SSE streams in chronological order", () => {
    const newestFirst: StreamFrame[] = [
      { id: "4", sessionId: "s", protocol: "sse", direction: "in", eventType: "message", payload: "[DONE]", timestampMs: 4 },
      { id: "3", sessionId: "s", protocol: "sse", direction: "in", eventType: "message", payload: JSON.stringify({ model: "deepseek-r1", choices: [{ delta: { content: "world!" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }), timestampMs: 3 },
      { id: "2", sessionId: "s", protocol: "sse", direction: "in", eventType: "message", payload: JSON.stringify({ model: "deepseek-r1", choices: [{ delta: { content: "Hello " } }] }), timestampMs: 2 },
      { id: "1", sessionId: "s", protocol: "sse", direction: "in", eventType: "message", payload: JSON.stringify({ model: "deepseek-r1", choices: [{ delta: { reasoning_content: "thinking..." } }] }), timestampMs: 1 },
    ];
    const assembled = assembleAiStream(newestFirst);
    expect(assembled.text).toBe("Hello world!");
    expect(assembled.reasoning).toBe("thinking...");
    expect(assembled.model).toBe("deepseek-r1");
    expect(assembled.usageSummary).toContain("total:7");
    expect(assembled.done).toBe(true);
  });

  it("parses GraphQL introspection schema and builds operation stubs", () => {
    const raw = JSON.stringify({
      data: {
        __schema: {
          queryType: { name: "Query" },
          mutationType: { name: "Mutation" },
          types: [
            {
              kind: "OBJECT",
              name: "Query",
              fields: [
                {
                  name: "user",
                  description: "Fetch user",
                  args: [{ name: "id", type: { kind: "NON_NULL", ofType: { kind: "SCALAR", name: "ID" } } }],
                  type: { kind: "OBJECT", name: "User" },
                },
              ],
            },
          ],
        },
      },
    });
    const schema = parseIntrospectionResponse(raw);
    expect(schema?.queries).toHaveLength(1);
    const stub = buildGraphqlOperationStub("query", schema!.queries[0]!);
    expect(stub.query).toContain("query GetUser($id: ID!)");
    expect(stub.query).toContain("user(id: $id)");
  });

  it("redacts secrets in benchmark reports and sanitized diagnostics", () => {
    const req = { ...createEmptyRequest(), url: "https://api.test/x?key=TOP_SECRET_999" };
    const report = {
      runId: "r1", cancelled: false, totalRequests: 10, completed: 10,
      succeeded: 10, failed: 0, elapsedMs: 100, qps: 100,
      minMs: 5, avgMs: 10, p50Ms: 9, p95Ms: 15, p99Ms: 19, maxMs: 20,
      statusHistogram: { "200": 10 },
    };
    const env = [{ key: "k", value: "TOP_SECRET_999", secret: true, enabled: true }];
    expect(formatBenchmarkMarkdown(req, report, env)).not.toContain("TOP_SECRET_999");
    expect(formatBenchmarkJson(req, report, env)).not.toContain("TOP_SECRET_999");

    const diag = buildSanitizedDiagnosticsReport({
      appInfo: { name: "ApiForge", version: "0.2.5", identifier: "cn.fwpt.apiforge", workspacePath: "/secret/user/path" },
      runtimeInfo: { os: "windows", arch: "x86_64", version: "0.2.5", channel: "desktop", telemetryOptOut: false },
      settings: DEFAULT_SETTINGS,
      license: { state: "free", edition: null, licenseId: null, issuedAt: null, expiresAt: null, seats: null, devKeyBuild: false },
      collections: [],
      environments: DEFAULT_ENVIRONMENTS,
      cookieCount: 2,
      historyCount: 5,
    });
    expect(diag).not.toContain("/secret/user/path");
    expect(diag).toContain('"cookieCount"'.replace("cookieCount", "sessionCookieCount"));
  });
});
