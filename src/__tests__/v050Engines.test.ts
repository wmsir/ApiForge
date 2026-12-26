import { describe, expect, it } from "vitest";
import * as v050Bridge from "../services/v050Bridge";
import type { CollectionFile, HttpRequestSpec, HttpResponseData } from "../types/api";
import type { FlowNode, SavedTestFlow } from "../types/v028";
import type { ScenarioBucket, SchemaModelDef } from "../types/v050";
import { runPostResponseScriptAsync, runPreRequestScriptAsync } from "../utils/asyncScriptRunner";
import { executeTestFlow } from "../utils/flowEngine";
import {
  connectDagBranchEdge, createDagUndoStack, disconnectDagBranchEdge,
  pushDagHistory, redoDagHistory, undoDagHistory,
} from "../utils/freeDagEngine";
import { formatScenarioCsv, formatScenarioMarkdown, runScenarioBenchmark } from "../utils/scenarioBenchmark";
import {
  generateMockFromModel, generateServerScaffold, modelToJsonSchema,
  resolveSchemaModel, reverseModelFromJson,
} from "../utils/schemaModels";
import { validateJsonAgainstSchema } from "../utils/schemaValidator";
import { buildTrpcRequest, unwrapTrpcResponse } from "../utils/trpcClient";

function makeReq(id: string, name: string, url = "https://api.example.test/v1/items"): HttpRequestSpec {
  return {
    id, name, method: "GET", url, params: [], headers: [],
    auth: { type: "none" }, body: { mode: "none" }, assertions: [],
    timeoutMs: 10000, followRedirects: true,
  };
}

function makeResp(status = 200, body = '{"ok":true}', durationMs = 12): HttpResponseData {
  return {
    status, statusText: status < 400 ? "OK" : "ERR", durationMs, sizeBytes: body.length,
    headers: [{ key: "content-type", value: "application/json", enabled: true }],
    body, contentType: "application/json", finalUrl: "https://api.example.test/v1/items",
    assertions: [], cookies: [{ name: "sid", value: "abc123", domain: "api.example.test", path: "/", expires: "", httpOnly: true, secure: true, sameSite: "Lax" }],
  };
}

describe("v0.5.0 Script require() ecosystem & Postman APIs", () => {
  it("supports lodash, crypto-js (RFC vectors), uuid, dayjs, ajv, xml2js, cheerio in sandbox", async () => {
    const out = await runPostResponseScriptAsync(
      `
      if (typeof window !== "undefined" || typeof fetch !== "undefined") throw new Error("escape");
      const _ = require("lodash"), CryptoJS = require("crypto-js"), uuid = require("uuid");
      const dayjs = require("dayjs"), Ajv = require("ajv"), xml2js = require("xml2js"), cheerio = require("cheerio");
      pm.environment.set("nested", _.get({ a: { b: [10, 42] } }, "a.b[1]"));
      pm.environment.set("camel", _.camelCase("hello_world-test"));
      pm.environment.set("sha256", CryptoJS.SHA256("abc").toString());
      pm.environment.set("md5", CryptoJS.MD5("abc").toString());
      pm.environment.set("hmac", CryptoJS.HmacSHA256("The quick brown fox jumps over the lazy dog", "key").toString());
      const b64 = CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse("hello"));
      pm.environment.set("b64", b64);
      pm.environment.set("b64Dec", CryptoJS.enc.Base64.parse(b64).toString(CryptoJS.enc.Utf8));
      pm.environment.set("uuidValid", String(uuid.validate(uuid.v4())));
      pm.environment.set("dayFmt", dayjs("2026-06-15T10:00:00Z").add(2, "day").format("YYYY-MM-DD"));
      const validate = new Ajv().compile({ type: "object", required: ["id"], properties: { id: { type: "integer" } } });
      pm.environment.set("ajvPass", String(validate({ id: 7 })));
      pm.environment.set("ajvFail", String(validate({ id: "bad" })));
      const xmlRes = await xml2js.parseStringPromise('<order id="9"><item>Book</item></order>', { explicitArray: false });
      pm.environment.set("xmlItem", xmlRes.order.item + ":" + xmlRes.order.$.id);
      const $ = cheerio.load('<div id="app"><ul class="nav"><li>Home</li><li><a href="/docs">Docs</a></li></ul></div>');
      pm.environment.set("domHref", $("#app ul.nav > li a").attr("href"));
      pm.environment.set("domCount", String($("ul.nav > li").length));
      `,
      makeReq("r-script", "Script Check"), makeResp(), [], []
    );
    expect(out.error).toBeNull();
    const env = Object.fromEntries(out.envUpdates.map((u) => [u.key, u.value]));
    expect(env.nested).toBe("42");
    expect(env.camel).toBe("helloWorldTest");
    expect(env.sha256).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(env.md5).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(env.hmac).toBe("f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
    expect(env.b64).toBe("aGVsbG8=");
    expect(env.b64Dec).toBe("hello");
    expect(env.uuidValid).toBe("true");
    expect(env.dayFmt).toBe("2026-06-17");
    expect(env.ajvPass).toBe("true");
    expect(env.ajvFail).toBe("false");
    expect(env.xmlItem).toBe("Book:9");
    expect(env.domHref).toBe("/docs");
    expect(env.domCount).toBe("2");
  });

  it("supports setNextRequest, collectionVariables, cookies, iterationData, and pm.info", async () => {
    const req = makeReq("req-flow-1", "Auth Step");
    const out1 = await runPostResponseScriptAsync(
      `
      pm.collectionVariables.set("colTok", "cv_99");
      pm.environment.set("seenIter", pm.iterationData.get("rowUser"));
      pm.environment.set("seenCookie", pm.cookies.get("sid"));
      pm.environment.set("seenReq", pm.info.requestName + ":" + pm.info.eventName);
      pm.execution.setNextRequest("Fetch Profile");
      `,
      req, makeResp(), [], [],
      { iterationData: { rowUser: "alice" }, collectionVars: [{ key: "seed", value: "1", secret: false, enabled: true }] }
    );
    expect(out1.error).toBeNull();
    expect(out1.nextRequest).toBe("Fetch Profile");
    expect(out1.collectionUpdates).toContainEqual({ key: "colTok", value: "cv_99" });
    const env = Object.fromEntries(out1.envUpdates.map((u) => [u.key, u.value]));
    expect(env.seenIter).toBe("alice");
    expect(env.seenCookie).toBe("abc123");
    expect(env.seenReq).toBe("Auth Step:test");

    const outStop = await runPreRequestScriptAsync(`postman.setNextRequest(null);`, req, [], []);
    expect(outStop.error).toBeNull();
    expect(outStop.nextRequest).toBeNull();
  });
});

describe("v0.5.0 Branching Condition DAG, Parallel Fan-out/Join & Undo/Redo", () => {
  const col: CollectionFile = { id: "c-dag", name: "DAG", fileName: "dag.yaml", description: "", requests: [makeReq("r1", "Start")] };

  it("manages branch edges, prevents cycles, and performs undo/redo cleanly", () => {
    const base: FlowNode[] = [
      { id: "c", type: "condition", name: "Check", enabled: true, expression: "true" },
      { id: "t", type: "script", name: "TruePath", enabled: true, scriptCode: "" },
      { id: "f", type: "script", name: "FalsePath", enabled: true, scriptCode: "" },
    ];
    let stack = createDagUndoStack(base);
    stack = pushDagHistory(stack, connectDagBranchEdge(stack.present, "c", "t", "true"));
    stack = pushDagHistory(stack, connectDagBranchEdge(stack.present, "c", "f", "false"));
    expect(stack.present.find((n) => n.id === "c")?.branchEdges).toHaveLength(2);
    expect(connectDagBranchEdge(stack.present, "t", "c", "next").find((n) => n.id === "t")?.branchEdges ?? []).toHaveLength(0);

    stack = undoDagHistory(stack);
    expect(stack.present.find((n) => n.id === "c")?.branchEdges).toHaveLength(1);
    stack = redoDagHistory(stack);
    expect(stack.present.find((n) => n.id === "c")?.branchEdges).toHaveLength(2);
    expect(disconnectDagBranchEdge(stack.present, "c", "f", "false").find((n) => n.id === "c")?.branchEdges?.map((e) => e.toId)).toEqual(["t"]);
  });

  it("routes true/false condition diamond and converges fan-out at join node", async () => {
    const buildFlow = (expr: string): SavedTestFlow => {
      let nodes: FlowNode[] = [
        { id: "cond", type: "condition", name: "Branch", enabled: true, expression: expr },
        { id: "okPath", type: "script", name: "OK Path", enabled: true, scriptCode: "pm.environment.set('picked', 'true-branch');" },
        { id: "errPath", type: "script", name: "Err Path", enabled: true, scriptCode: "pm.environment.set('picked', 'false-branch');" },
        { id: "join", type: "script", name: "Join", enabled: true, scriptCode: "pm.test('picked set', () => pm.expect(pm.environment.get('picked')).to.be.a('string'));" },
      ];
      nodes = connectDagBranchEdge(nodes, "cond", "okPath", "true");
      nodes = connectDagBranchEdge(nodes, "cond", "errPath", "false");
      nodes = connectDagBranchEdge(nodes, "okPath", "join", "next");
      nodes = connectDagBranchEdge(nodes, "errPath", "join", "next");
      return { id: "f-cond", name: "Diamond", description: "", collectionId: col.id, nodes, updatedAt: 1 };
    };

    const resTrue = await executeTestFlow(buildFlow("1 === 1"), col, [], []);
    expect(resTrue.steps.map((s) => s.nodeId)).toEqual(["cond", "okPath", "join"]);
    expect(resTrue.failedSteps).toBe(0);

    const resFalse = await executeTestFlow(buildFlow("1 === 2"), col, [], []);
    expect(resFalse.steps.map((s) => s.nodeId)).toEqual(["cond", "errPath", "join"]);
    expect(resFalse.failedSteps).toBe(0);

    let fanNodes: FlowNode[] = [
      { id: "root", type: "script", name: "Init", enabled: true, scriptCode: "pm.environment.set('seed', '1');" },
      { id: "p1", type: "script", name: "Parallel 1", enabled: true, scriptCode: "pm.environment.set('a', 'A');" },
      { id: "p2", type: "script", name: "Parallel 2", enabled: true, scriptCode: "pm.environment.set('b', 'B');" },
      { id: "merge", type: "script", name: "Merge", enabled: true, scriptCode: "pm.test('both merged', () => { pm.expect(pm.environment.get('a')).to.eql('A'); pm.expect(pm.environment.get('b')).to.eql('B'); });" },
    ];
    fanNodes = connectDagBranchEdge(fanNodes, "root", "p1", "next");
    fanNodes = connectDagBranchEdge(fanNodes, "root", "p2", "next");
    fanNodes = connectDagBranchEdge(fanNodes, "p1", "merge", "next");
    fanNodes = connectDagBranchEdge(fanNodes, "p2", "merge", "next");
    const fanRes = await executeTestFlow({ id: "f-fan", name: "FanOut", description: "", collectionId: col.id, nodes: fanNodes, updatedAt: 1 }, col, [], []);
    expect(fanRes.failedSteps).toBe(0);
    expect(fanRes.steps[fanRes.steps.length - 1]?.nodeId).toBe("merge");
  });
});

describe("v0.5.0 Schema Models Studio Engine", () => {
  const baseModel: SchemaModelDef = {
    id: "m-base", name: "BaseEntity", description: "Common fields", updatedAt: 1,
    fields: [{ name: "id", type: "string", required: true, mockRule: "{{$uuid}}" }],
  };
  const addrModel: SchemaModelDef = {
    id: "m-addr", name: "Address", description: "Postal address", updatedAt: 1,
    fields: [{ name: "city", type: "string", required: true, example: "Shanghai" }],
  };
  const userModel: SchemaModelDef = {
    id: "m-user", name: "UserProfile", description: "User entity", allOfIds: ["m-base"], updatedAt: 1,
    fields: [
      { name: "email", type: "string", required: true, mockRule: "@email" },
      { name: "age", type: "integer", required: false, example: "30" },
      { name: "address", type: "ref", required: true, refId: "m-addr" },
    ],
  };
  const allModels = [baseModel, addrModel, userModel];

  it("resolves allOf + $ref, converts to JSON Schema, mocks, reverses JSON, and scaffolds servers", () => {
    expect(resolveSchemaModel(userModel, allModels).fields.map((f) => f.name)).toEqual(["id", "email", "age", "address"]);
    const schema = modelToJsonSchema(userModel, allModels);
    expect(schema.$defs).toBeDefined();
    expect(schema.allOf).toBeDefined();

    const mock = generateMockFromModel(userModel, allModels);
    expect(typeof mock.id).toBe("string");
    expect(String(mock.email)).toContain("@");
    expect((mock.address as Record<string, unknown>).city).toBe("Shanghai");
    expect(validateJsonAgainstSchema(mock, schema)).toEqual([]);

    const reversed = reverseModelFromJson("Order", { orderId: 101, total: 19.5, paid: true, tags: ["vip"] });
    expect(reversed.fields.find((f) => f.name === "orderId")?.type).toBe("integer");
    expect(reversed.fields.find((f) => f.name === "total")?.type).toBe("number");
    expect(reversed.fields.find((f) => f.name === "tags")?.type).toBe("array");

    const tsCode = generateServerScaffold(userModel, "ts-express", "/api/users", "POST", allModels);
    const goCode = generateServerScaffold(userModel, "go-gin", "/api/users", "POST", allModels);
    const pyCode = generateServerScaffold(userModel, "python-fastapi", "/api/users", "POST", allModels);
    const javaCode = generateServerScaffold(userModel, "java-jaxrs", "/api/users", "POST", allModels);
    expect(tsCode).toContain("interface UserProfile");
    expect(goCode).toContain("type UserProfile struct");
    expect(pyCode).toContain("class UserProfile(BaseModel)");
    expect(javaCode).toContain('@Path("/api/users")');
    expect(javaCode).not.toMatch(/spring\s*boot/i);
  });
});

describe("v0.5.0 Scenario Benchmark, tRPC Client & Preview Bridge", () => {
  it("runs multi-stage ramp-up scenario benchmark and exports Markdown & CSV", async () => {
    const col: CollectionFile = {
      id: "c-bench", name: "Checkout Flow", fileName: "checkout.yaml", description: "",
      requests: [makeReq("s1", "Login"), makeReq("s2", "Order")],
    };
    const streamed: ScenarioBucket[] = [];
    let calls = 0;
    const report = await runScenarioBenchmark(
      {
        name: "Peak Load", requestIds: ["s1", "s2"], maxTotalRequests: 12,
        stages: [
          { id: "st1", label: "Warmup", durationSec: 1, targetVus: 2 },
          { id: "st2", label: "Peak", durationSec: 1, targetVus: 4 },
        ],
      },
      col, [],
      {
        tickMs: 15, onBucket: (b) => streamed.push(b),
        sendRequest: async () => { calls++; return makeResp(calls % 6 === 0 ? 500 : 200, '{"ok":true}', 10 + (calls % 5)); },
      }
    );
    expect(report.totalRequests).toBe(12);
    expect(report.totalErrors).toBe(2);
    expect(report.buckets.length).toBe(2);
    expect(streamed.length).toBe(2);
    expect(report.buckets[0]?.vus).toBe(2);
    expect(report.buckets[1]?.vus).toBe(4);
    expect(formatScenarioMarkdown(report)).toContain("# Scenario Benchmark Report");
    expect(formatScenarioCsv(report)).toContain("sec,vus,total,errors,rps,p50Ms,p95Ms,p99Ms,errorRate");
  });

  it("builds and unwraps single and batched tRPC queries/mutations", () => {
    const qReq = buildTrpcRequest({ baseUrl: "https://api.example.test/trpc/", procedure: "user.byId", type: "query", inputJson: '{"id":7}', batch: true });
    expect(qReq.method).toBe("GET");
    expect(qReq.url).toBe("https://api.example.test/trpc/user.byId");
    expect(qReq.params.find((p) => p.key === "batch")?.value).toBe("1");
    expect(qReq.params.find((p) => p.key === "input")?.value).toBe('{"0":{"id":7}}');

    const mReq = buildTrpcRequest({ baseUrl: "https://api.example.test/trpc", procedure: "user.create", type: "mutation", inputJson: '{"name":"Ada"}' });
    expect(mReq.method).toBe("POST");
    expect(mReq.body.mode).toBe("json");

    expect(unwrapTrpcResponse('[{"result":{"data":{"json":{"id":7,"name":"Ada"}}}}]', true)).toEqual({ ok: true, data: { id: 7, name: "Ada" } });
    const errRes = unwrapTrpcResponse('{"error":{"message":"Unauthorized","code":-32001}}');
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toBe("Unauthorized");
  });

  it("runs v0.5.0 bridge commands cleanly in preview mode", async () => {
    const br = await v050Bridge.launchIsolatedProxyBrowser({ proxyPort: 18888, browser: "chrome", startUrl: "", ignoreCertErrors: true });
    expect(br.ok && br.browser === "chrome").toBe(true);
    const merged = await v050Bridge.teamHubMergeCollection({ hubUrl: "http://127.0.0.1:18880", token: "tok", collectionJson: '{"id":"c1","name":"Orders","requests":[]}' });
    expect(merged.ok).toBe(true);
    expect((await v050Bridge.teamHubFetchHistory("http://127.0.0.1:18880", "tok")).length).toBeGreaterThanOrEqual(1);
    expect((await v050Bridge.amqpExecute({ host: "127.0.0.1", port: 5672, queue: "jobs", action: "publish", payload: "{}" })).ok).toBe(true);
    expect((await v050Bridge.stompExecute({ host: "127.0.0.1", port: 61613, destination: "/queue/a", action: "subscribe" })).frames.length).toBe(1);
    const tun = await v050Bridge.sshTunnelStart({ id: "t1", name: "DB", sshHost: "bastion", sshPort: 22, sshUser: "ops", remoteHost: "10.0.0.2", remotePort: 5432, localPort: 15432 });
    expect(tun.running && (await v050Bridge.sshTunnelList()).length === 1).toBe(true);
    expect(await v050Bridge.sshTunnelStop("t1")).toBe(true);
    const sub = await v050Bridge.graphqlSubOpen({ url: "wss://api.example.test/gql", query: "subscription { ping }" });
    expect(sub.connected && (await v050Bridge.graphqlSubPoll(sub.sessionId)).length === 1).toBe(true);
    expect(await v050Bridge.graphqlSubClose(sub.sessionId)).toBe(true);
    const imp = await v050Bridge.captureImportSession("auto", '{"log":{"entries":[{"request":{"method":"GET","url":"https://a.test/x"},"response":{"status":200},"time":5}]}}');
    expect(imp.ok && imp.importedCount === 1).toBe(true);
    expect((await v050Bridge.http3SendRequest({ url: "https://cloudflare.com", method: "GET", headers: [] })).ok).toBe(true);
    expect((await v050Bridge.aiAssistRun({ action: "generate_tests", prompt: "", requestJson: "{}", responseJson: "{}", provider: "offline", baseUrl: "", apiKey: "", model: "", language: "en" })).generatedScript).toContain("pm.test");
    expect(await v050Bridge.mockSaveExpectations([])).toBe(0);
    expect(await v050Bridge.proxySetSocksAuth("alice", "pw")).toBe(true);
  });
});
