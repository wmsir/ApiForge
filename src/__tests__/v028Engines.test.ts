import { describe, expect, it } from "vitest";
import type { CollectionFile, HttpRequestSpec, HttpResponseData } from "../types/api";
import type { SavedTestFlow } from "../types/v028";
import { runPostResponseScriptAsync, runPreRequestScriptAsync } from "../utils/asyncScriptRunner";
import {
  executeTestFlow,
  formatFlowReportJunit,
  formatFlowReportMarkdown,
} from "../utils/flowEngine";
import { generateInteractiveHtmlDoc } from "../utils/htmlDocExport";
import { validateJsonAgainstSchema } from "../utils/schemaValidator";
import { diffCollectionAgainstSpec } from "../utils/specDiff";

function makeReq(id: string, method: string, url: string, name = id): HttpRequestSpec {
  return {
    id,
    name,
    method,
    url,
    pathParams: [],
    params: [{ key: "page", value: "1", enabled: true }],
    headers: [{ key: "Authorization", value: "Bearer top-secret-token", enabled: true }],
    auth: { type: "none" },
    body: { mode: "json", content: '{"name":"Ada"}' },
    assertions: [],
    extractors: [],
    timeoutMs: 10000,
    followRedirects: true,
    verifyTls: true,
    useCookieJar: true,
    description: "Demo endpoint",
  };
}

function makeMockResp(status = 200, body = '{"ok":true,"token":"tok_99"}'): HttpResponseData {
  return {
    status,
    statusText: status === 200 ? "OK" : "ERR",
    durationMs: 18,
    sizeBytes: body.length,
    headers: [{ key: "content-type", value: "application/json", enabled: true }],
    body,
    contentType: "application/json",
    finalUrl: "https://api.example.test/v1/login",
    assertions: [],
    extractedVars: [],
    cookies: [],
    truncated: false,
    sentHeaders: [],
    sentMethod: "POST",
    redirected: false,
  };
}

describe("v0.2.8 async script runner (pm.sendRequest + pm.db.query)", () => {
  it("supports async pm.sendRequest (Promise + callback) and pm.db.query in isolated sandbox", async () => {
    const req = makeReq("r1", "GET", "https://api.example.test/profile");
    const pre = await runPreRequestScriptAsync(
      `
      if (typeof window !== "undefined" || typeof fetch !== "undefined") throw new Error("sandbox escape");
      const authRes = await pm.sendRequest({ url: "https://api.example.test/auth", method: "POST" });
      pm.environment.set("dynToken", authRes.json().token);
      const dbRes = await pm.db.query({ engine: "redis", host: "127.0.0.1", port: 6379, command: "GET flag" });
      pm.environment.set("dbFlag", String(dbRes.result));
      pm.sendRequest("https://api.example.test/ping", (err, res) => {
        if (!err && res.code === 200) pm.globals.set("pingOk", "yes");
      });
      `,
      req,
      [],
      [],
      {
        sendRequest: async () => makeMockResp(200, '{"token":"fresh-abc"}'),
        dbQuery: async () => ({
          ok: true,
          engine: "redis",
          durationMs: 4,
          banner: "Redis RESP2",
          result: "enabled",
          rawText: '"enabled"',
          error: null,
        }),
      }
    );
    expect(pre.error).toBeNull();
    expect(pre.envUpdates).toContainEqual({ key: "dynToken", value: "fresh-abc" });
    expect(pre.envUpdates).toContainEqual({ key: "dbFlag", value: "enabled" });
    expect(pre.globalUpdates).toContainEqual({ key: "pingOk", value: "yes" });
  });

  it("awaits async pm.test() assertions in post-response scripts", async () => {
    const req = makeReq("r2", "GET", "https://api.example.test/orders");
    const post = await runPostResponseScriptAsync(
      `
      pm.test("DB row matches response", async () => {
        const db = await fox.db.query({ engine: "mysql", host: "127.0.0.1", port: 3306, command: "SELECT 1" });
        pm.expect(db.ok).to.eql(true);
        pm.expect(pm.response.code).to.eql(200);
      });
      `,
      req,
      makeMockResp(200, '{"id":1}'),
      [],
      [],
      {
        dbQuery: async () => ({
          ok: true,
          engine: "mysql",
          durationMs: 5,
          banner: "MySQL",
          result: { columns: ["1"], rows: [{ "1": "1" }] },
          rawText: "{}",
          error: null,
        }),
      }
    );
    expect(post.error).toBeNull();
    expect(post.tests).toHaveLength(1);
    expect(post.tests[0]?.passed).toBe(true);
  });
});

describe("v0.2.8 offline interactive HTML doc exporter & Spec Diff", () => {
  const col: CollectionFile = {
    id: "col-demo",
    name: "Orders API <v1>",
    description: "",
    fileName: "orders.yaml",
    requests: [
      makeReq("r-list", "GET", "https://api.example.test/v1/users/:id", "Get User"),
      makeReq("r-create", "POST", "https://api.example.test/v1/orders", "Create Order"),
    ],
  };

  it("generates XSS-safe, secret-masked single-file interactive HTML documentation", () => {
    const html = generateInteractiveHtmlDoc(
      col,
      [{ key: "apiSecret", value: "top-secret-token", secret: true, enabled: true }],
      true
    );
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("Orders API &lt;v1&gt;");
    expect(html).toContain("Try It Out");
    expect(html).not.toContain("top-secret-token");
  });

  it("diffs collection against OpenAPI 3.0 spec classifying added, breaking, and unchanged endpoints", () => {
    const openApiSpec = JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Orders", version: "2.0" },
      paths: {
        "/v1/users/{id}": {
          get: { summary: "Get User", parameters: [{ name: "page", in: "query" }] },
        },
        "/v1/invoices": {
          post: { summary: "New Invoice" },
        },
      },
    });
    const diff = diffCollectionAgainstSpec(col, openApiSpec);
    expect(diff.sourceFormat).toMatch(/openapi/i);
    expect(diff.summary.added).toBe(1);
    expect(diff.summary.removed + diff.summary.breaking).toBeGreaterThanOrEqual(1);
  });
});

describe("v0.2.8 visual Test Flow engine & cross-model JSON Schema $ref", () => {
  it("executes condition (IF/ELSE), loop, delay, db_query, script, and parallel nodes", async () => {
    const col: CollectionFile = {
      id: "col-flow",
      name: "Flow Suite",
      description: "",
      fileName: "flow.yaml",
      requests: [makeReq("req-login", "POST", "https://api.example.test/login", "Login")],
    };
    const flow: SavedTestFlow = {
      id: "flow-1",
      name: "E2E Smoke Flow",
      description: "",
      collectionId: col.id,
      updatedAt: Date.now(),
      nodes: [
        { id: "n1", type: "request", name: "Login", enabled: true, requestId: "req-login" },
        {
          id: "n2",
          type: "condition",
          name: "Status OK?",
          enabled: true,
          expression: "status === 200",
          children: [
            { id: "n3", type: "delay", name: "Wait 1ms", enabled: true, delayMs: 1 },
            { id: "n4", type: "loop", name: "Repeat 2x", enabled: true, loopCount: 2, loopVar: "idx", children: [
              { id: "n5", type: "script", name: "Count", enabled: true, scriptCode: "pm.environment.set('ran', '1');" },
            ] },
          ],
          elseChildren: [],
        },
        {
          id: "n6",
          type: "parallel",
          name: "Concurrent DB + Req",
          enabled: true,
          children: [
            { id: "n7", type: "db_query", name: "Redis Ping", enabled: true, dbConfig: { engine: "redis", host: "127.0.0.1", port: 6379, command: "PING" } },
            { id: "n8", type: "request", name: "Login 2", enabled: true, requestId: "req-login" },
          ],
        },
      ],
    };
    const report = await executeTestFlow(flow, col, [], [], {
      sendRequest: async () => makeMockResp(200, '{"ok":true}'),
      dbQuery: async () => ({
        ok: true, engine: "redis", durationMs: 2, banner: "Redis", result: "PONG", rawText: '"PONG"', error: null,
      }),
    });
    expect(report.failedSteps).toBe(0);
    expect(report.passedSteps).toBeGreaterThanOrEqual(5);
    expect(formatFlowReportMarkdown(report)).toContain("E2E Smoke Flow");
    expect(formatFlowReportJunit(report)).toContain("<testsuites");
  });

  it("resolves cross-model $ref #/schemas/<ModelName> in JSON Schema validation", () => {
    const store = new Map<string, string>();
    store.set(
      "apiforge.schemas.v1",
      JSON.stringify([
        { id: "s-addr", name: "Address", description: "", updatedAt: 1, schema: JSON.stringify({ type: "object", required: ["city"], properties: { city: { type: "string" } } }) },
      ])
    );
    Object.defineProperty(globalThis, "localStorage", {
      value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
      configurable: true,
    });
    const rootSchema = {
      type: "object",
      required: ["addr"],
      properties: { addr: { $ref: "#/schemas/Address" } },
    };
    expect(validateJsonAgainstSchema({ addr: { city: "Shanghai" } }, rootSchema)).toEqual([]);
    expect(validateJsonAgainstSchema({ addr: {} }, rootSchema).length).toBeGreaterThan(0);
  });
});
