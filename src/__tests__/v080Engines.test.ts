import { beforeEach, describe, expect, it } from "vitest";
import type { HttpRequestSpec } from "../types/api";
import { aggregateAiSseStream, isAiSseResponse } from "../utils/aiSseRenderer";
import { generateCiPipeline } from "../utils/ciPipelineGen";
import {
  TRASH_RETENTION_MS, appendRunHistory, applyBatchMutation, computeRunTrendStats,
  deleteTrashItem, emptyTrash, loadRunHistory, loadTrashItems, pushTrashItem, restoreTrashItem,
} from "../utils/trashAndBatchOps";
import {
  cliEvalEsScriptPreview, drainLanCompanionTraffic, executeOracleNativeSql,
  executeRealHttp3Request, executeSqliteNative, exportBrowserExtensionBundle,
  getLanCompanionStatus, importBrowserCookies, listenOAuth2CallbackOnce,
  startLanCompanion, stopLanCompanion, syncLanCompanionWorkspace,
  trayGetStatus, traySetSystemProxyState,
} from "../services/v080Bridge";

function makeReq(id: string, url: string): HttpRequestSpec {
  return {
    id, name: `Req ${id}`, method: "GET", url, params: [],
    headers: [{ key: "X-Trace", value: "old", enabled: true }],
    auth: { type: "none" }, body: { mode: "none" }, assertions: [],
    timeoutMs: 10_000, followRedirects: true, statusTag: "developing",
  };
}

describe("v0.8.0 aiSseRenderer", () => {
  it("parses OpenAI Chat Completions text, chunked tool_calls, usage, and metrics", () => {
    const raw = [
      'data: {"model":"gpt-4o","choices":[{"delta":{"content":"Hello "},"finish_reason":null}]}',
      'data: {"model":"gpt-4o","choices":[{"delta":{"content":"world!"},"finish_reason":null}]}',
      'data: {"model":"gpt-4o","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather","arguments":"{\\"city\\":"}}]},"finish_reason":null}]}',
      'data: {"model":"gpt-4o","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Tokyo\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":12,"completion_tokens":20,"total_tokens":32}}',
      "data: [DONE]",
    ].join("\n\n");

    expect(isAiSseResponse("text/event-stream", raw)).toBe(true);
    expect(isAiSseResponse("application/json", '{"ok":true}')).toBe(false);

    const state = aggregateAiSseStream(raw, 1000);
    expect(state.provider).toBe("openai");
    expect(state.model).toBe("gpt-4o");
    expect(state.contentMarkdown).toBe("Hello world!");
    expect(state.finishReason).toBe("tool_calls");
    expect(state.done).toBe(true);
    expect(state.toolCalls[0]).toMatchObject({ id: "call_1", name: "get_weather", parsedArguments: { city: "Tokyo" } });
    expect(state.estimatedTokens).toBe(20);
    expect(state.tokensPerSec).toBe(20);
    expect(state.ttftMs).toBeGreaterThan(0);
  });

  it("parses OpenAI Responses API events with reasoning and function calls", () => {
    const raw = [
      'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"Checking docs."}',
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Answer: 42"}',
      'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"fc_9","name":"lookup"}}',
      'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","output_index":0,"delta":"{\\"id\\":9}"}',
      'event: response.completed\ndata: {"type":"response.completed","response":{"model":"gpt-4.1","status":"completed","usage":{"input_tokens":10,"output_tokens":15,"total_tokens":25}}}',
    ].join("\n\n");

    const state = aggregateAiSseStream(raw, 500);
    expect(state.provider).toBe("openai_responses");
    expect(state.model).toBe("gpt-4.1");
    expect(state.reasoningText).toBe("Checking docs.");
    expect(state.contentMarkdown).toBe("Answer: 42");
    expect(state.toolCalls[0]?.parsedArguments).toEqual({ id: 9 });
    expect(state.finishReason).toBe("completed");
    expect(state.done).toBe(true);
  });

  it("parses DeepSeek reasoning_content and final answer chunks", () => {
    const raw = [
      'data: {"model":"deepseek-reasoner","choices":[{"delta":{"reasoning_content":"Step 1. "},"finish_reason":null}]}',
      'data: {"model":"deepseek-reasoner","choices":[{"delta":{"reasoning_content":"Step 2."},"finish_reason":null}]}',
      'data: {"model":"deepseek-reasoner","choices":[{"delta":{"content":"Final result"},"finish_reason":"stop"}]}',
      "data: [DONE]",
    ].join("\n\n");

    const state = aggregateAiSseStream(raw, 800);
    expect(state.provider).toBe("deepseek");
    expect(state.reasoningText).toBe("Step 1. Step 2.");
    expect(state.contentMarkdown).toBe("Final result");
    expect(state.finishReason).toBe("stop");
  });

  it("parses Anthropic Claude thinking_delta, text_delta, and tool input_json_delta", () => {
    const raw = [
      'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-3-7-sonnet","usage":{"input_tokens":18}}}',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Analyze query"}}',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Here is the plan."}}',
      'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"search_db"}}',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"q\\":\\"orders\\"}"}}',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":30}}',
      'event: message_stop\ndata: {"type":"message_stop"}',
    ].join("\n\n");

    const state = aggregateAiSseStream(raw, 1200);
    expect(state.provider).toBe("anthropic");
    expect(state.model).toBe("claude-3-7-sonnet");
    expect(state.reasoningText).toBe("Analyze query");
    expect(state.contentMarkdown).toBe("Here is the plan.");
    expect(state.toolCalls[0]).toMatchObject({ id: "toolu_1", name: "search_db", parsedArguments: { q: "orders" } });
    expect(state.finishReason).toBe("tool_use");
    expect(state.usage).toMatchObject({ promptTokens: 18, completionTokens: 30 });
    expect(state.done).toBe(true);
  });

  it("parses Google Gemini parts (thought, text, functionCall) and usageMetadata", () => {
    const raw =
      'data: {"modelVersion":"gemini-2.5-pro","candidates":[{"content":{"parts":[{"text":"Thinking...","thought":true},{"text":"Hello Gemini"},{"functionCall":{"name":"calc","args":{"x":7}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":14,"candidatesTokenCount":11,"totalTokenCount":25}}';
    const state = aggregateAiSseStream(raw, 400);
    expect(state.provider).toBe("gemini");
    expect(state.model).toBe("gemini-2.5-pro");
    expect(state.reasoningText).toBe("Thinking...");
    expect(state.contentMarkdown).toBe("Hello Gemini");
    expect(state.toolCalls[0]).toMatchObject({ name: "calc", parsedArguments: { x: 7 } });
    expect(state.finishReason).toBe("STOP");
  });

  it("parses MCP Streamable HTTP JSON-RPC notifications and tool result blocks", () => {
    const raw = [
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"message":"Indexing files"}}',
      'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"Indexed 42 endpoints."}]}}',
    ].join("\n\n");

    expect(isAiSseResponse("text/event-stream", raw)).toBe(true);
    const state = aggregateAiSseStream(raw, 250);
    expect(state.provider).toBe("mcp");
    expect(state.reasoningText).toContain("Indexing files");
    expect(state.contentMarkdown).toContain("Indexed 42 endpoints.");
    expect(state.mcpNotifications).toHaveLength(1);
    expect(state.done).toBe(true);
  });
});

describe("v0.8.0 ciPipelineGen", () => {
  const forbiddenRe = /\b(?:GitHub\s+Actions|GitHub\s+Releases|Rust|Tauri|React|WebView2|ArkTS)\b/i;

  it("generates all 4 CI pipeline targets with expected flags and zero forbidden copy", () => {
    const opts = {
      collectionPath: "collections/orders api.json",
      collectionName: "Orders API",
      envName: "staging.env.json",
      includeJunit: true,
      includeHtml: true,
      failOnError: true,
      scheduleCron: "0 2 * * *",
    };

    const cloud = generateCiPipeline("cloud_ci_yaml", opts);
    expect(cloud.filename).toBe(".github/workflows/api-tests.yml");
    expect(cloud.label).toBe("Cloud CI Workflow");
    expect(cloud.content).toContain("apiforge-cli run 'collections/orders api.json'");
    expect(cloud.content).toContain("--env staging.env.json");
    expect(cloud.content).toContain("--junit reports/apiforge-junit.xml");
    expect(cloud.content).toContain("--html reports/apiforge-report.html");
    expect(cloud.content).toContain("--fail-on-error");
    expect(cloud.content).toContain('cron: "0 2 * * *"');

    const gitlab = generateCiPipeline("gitlab_ci", opts);
    expect(gitlab.filename).toBe(".gitlab-ci.yml");
    expect(gitlab.content).toContain("junit: reports/apiforge-junit.xml");

    const jenkins = generateCiPipeline("jenkinsfile", opts);
    expect(jenkins.filename).toBe("Jenkinsfile");
    expect(jenkins.language).toBe("groovy");
    expect(jenkins.content).toContain("archiveArtifacts");

    const shell = generateCiPipeline("shell", opts);
    expect(shell.filename).toBe("run-api-tests.sh");
    expect(shell.content).toContain("#!/usr/bin/env bash");

    for (const out of [cloud, gitlab, jenkins, shell]) {
      expect(forbiddenRe.test(out.label)).toBe(false);
      expect(forbiddenRe.test(out.summary)).toBe(false);
      expect(forbiddenRe.test(out.content)).toBe(false);
    }
  });
});

describe("v0.8.0 trashAndBatchOps", () => {
  beforeEach(() => { emptyTrash(); });

  it("manages trash lifecycle and prunes items older than 30 days", () => {
    const now = Date.now();
    pushTrashItem({
      id: "old-1", kind: "request", name: "Expired Req",
      deletedAtMs: now - TRASH_RETENTION_MS - 1000, expiresAtMs: now - 1000, payload: {},
    });
    const fresh = pushTrashItem({
      id: "new-1", kind: "collection", name: "Orders", deletedAtMs: now, payload: { id: "c1" },
    });

    expect(loadTrashItems(now + 1000).map((i) => i.id)).toEqual([fresh.id]);
    expect(restoreTrashItem(fresh.id, now + 1000)?.name).toBe("Orders");
    expect(loadTrashItems(now + 1000)).toHaveLength(0);

    const tmp = pushTrashItem({ kind: "folder", name: "Admin", deletedAtMs: now, payload: {} });
    expect(deleteTrashItem(tmp.id, now + 1000)).toBe(true);
    expect(deleteTrashItem("nonexistent")).toBe(false);
  });

  it("applies batch mutations immutably to selected requests only", () => {
    const r1 = makeReq("r1", "https://old.example.com/v1/users");
    const r2 = makeReq("r2", "https://keep.example.com/v1/orders");

    const { updated, changedCount } = applyBatchMutation([r1, r2], new Set(["r1"]), {
      replaceBaseUrl: { from: "https://old.example.com", to: "https://new.example.com" },
      addHeader: { key: "X-Env", value: "prod" },
      removeHeader: "x-trace",
      setStatusTag: "completed",
      setAuthType: "bearer",
      setTimeoutMs: 25_000,
    });

    expect(changedCount).toBe(1);
    expect(r1.url).toBe("https://old.example.com/v1/users");
    expect(updated[0]?.url).toBe("https://new.example.com/v1/users");
    expect(updated[0]?.headers).toEqual([{ key: "X-Env", value: "prod", enabled: true }]);
    expect(updated[0]?.statusTag).toBe("completed");
    expect(updated[0]?.auth).toEqual({ type: "bearer", token: "" });
    expect(updated[0]?.timeoutMs).toBe(25_000);
    expect(updated[1]).toBe(r2);
  });

  it("appends run history and computes trend statistics accurately", () => {
    expect(computeRunTrendStats([]).runCount).toBe(0);
    appendRunHistory({
      id: "h1", runId: "run-1", collectionId: "col-trend", collectionName: "Core",
      timestampMs: 1000, totalSteps: 10, passedSteps: 8, failedSteps: 2,
      totalDurationMs: 400, p95LatencyMs: 120, failedRequestIds: ["a", "b"],
    });
    appendRunHistory({
      id: "h2", runId: "run-2", collectionId: "col-trend", collectionName: "Core",
      timestampMs: 2000, totalSteps: 10, passedSteps: 10, failedSteps: 0,
      totalDurationMs: 320, p95LatencyMs: 80, failedRequestIds: [],
    });

    const stats = computeRunTrendStats(loadRunHistory("col-trend"));
    expect(stats).toMatchObject({
      runCount: 2, avgPassRatePct: 90, latestPassRatePct: 100, passRateDeltaPct: 20,
      avgP95LatencyMs: 100, totalFailedRuns: 1, minP95LatencyMs: 80, maxP95LatencyMs: 120,
    });
  });
});

describe("v0.8.0 v080Bridge preview fallbacks", () => {
  it("executes all 14 v0.8.0 bridge commands cleanly in preview runtime", async () => {
    const h3 = await executeRealHttp3Request({ url: "https://cloudflare.com", method: "GET" });
    expect(h3.ok).toBe(true);
    expect(h3.negotiatedProtocol).toBe("h3");
    expect((await executeRealHttp3Request({ url: "ftp://bad", method: "GET" })).ok).toBe(false);

    const sq = await executeSqliteNative({ dbPath: ":memory:", sql: "SELECT * FROM users", limit: 20 });
    expect(sq).toMatchObject({ ok: true, mode: "query" });
    expect((await executeSqliteNative({ dbPath: ":memory:", sql: "INSERT INTO users VALUES (1)" })).rowsAffected).toBe(1);

    const ora = await executeOracleNativeSql({
      host: "127.0.0.1", serviceName: "ORCL", username: "scott", password: "pw", sql: "SELECT 1 FROM DUAL",
    });
    expect(ora).toMatchObject({ ok: true, engine: "oracle" });

    const netscape = await importBrowserCookies({
      source: "netscape",
      content: ".example.com\tTRUE\t/\tTRUE\t1900000000\tsid\tabc123\n.other.org\tTRUE\t/\tFALSE\t0\tx\t1",
      domainFilter: "example.com",
    });
    expect(netscape).toMatchObject({ importedCount: 1, skippedCount: 1 });
    expect((await importBrowserCookies({ source: "json", content: '[{"name":"jwt","value":"tok","domain":"api.example.com","secure":true}]' })).cookies[0]?.name).toBe("jwt");
    expect((await importBrowserCookies({ source: "header", content: "Cookie: a=1; b=2" })).importedCount).toBe(2);
    expect((await importBrowserCookies({ source: "firefox_sqlite", content: "" })).importedCount).toBe(1);

    const started = await startLanCompanion({ port: 4795, deviceName: "Studio", pin: "123456" });
    expect(started.running).toBe(true);
    expect((await getLanCompanionStatus()).pin).toBe("123456");
    expect((await syncLanCompanionWorkspace('{"collections":[]}')).workspaceVersion).toBeGreaterThan(started.workspaceVersion);
    expect((await drainLanCompanionTraffic()).length).toBeGreaterThan(0);
    expect((await drainLanCompanionTraffic()).length).toBe(0);
    expect((await stopLanCompanion()).running).toBe(false);

    expect((await exportBrowserExtensionBundle({ outputDir: "/tmp/ext", companionPort: 4795, companionPin: "123456" })).files).toContain("manifest.json");
    expect((await exportBrowserExtensionBundle({ outputDir: "../escape", companionPort: 4795, companionPin: "123456" })).ok).toBe(false);

    const cb = await listenOAuth2CallbackOnce({ port: 18923, expectedState: "st-99" });
    expect(cb).toMatchObject({ ok: true, redirectUri: "http://127.0.0.1:18923/callback", state: "st-99" });

    expect((await traySetSystemProxyState(true, 9090)).systemProxyEnabled).toBe(true);
    expect((await trayGetStatus()).proxyPort).toBe(9090);

    const evalRes = await cliEvalEsScriptPreview({
      script: 'console.log("hi"); pm.environment.set("tok", "xyz"); pm.test("ok", () => {}); pm.execution.setNextRequest("Step 2");',
      envVars: { tok: "old" },
    });
    expect(evalRes).toMatchObject({
      ok: true, logs: ["hi"], nextRequest: "Step 2",
      varDiffs: [{ key: "tok", before: "old", after: "xyz", scope: "environment" }],
    });
  });
});
