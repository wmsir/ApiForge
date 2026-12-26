import { beforeEach, describe, expect, it, vi } from "vitest";
import * as tauriBridge from "../services/tauriBridge";
import * as v060Bridge from "../services/v060Bridge";
import type { HttpRequestSpec, HttpResponseData } from "../types/api";
import { runPreRequestScriptAsync } from "../utils/asyncScriptRunner";
import { evaluateMockScript } from "../utils/mockScriptEval";
import { createCryptoJsShim } from "../utils/scriptCryptoShim";
import { createScriptRequire } from "../utils/scriptModules";
import { runScriptedCollection } from "../utils/scriptedRunner";
import { WebRtcDebugSession } from "../utils/webrtcClient";

function makeReq(id: string, name: string, postResponseScript = "", preRequestScript = ""): HttpRequestSpec {
  return {
    id, name, method: "GET", url: `https://api.example.test/${id}`,
    params: [], headers: [], auth: { type: "none" }, body: { mode: "none" },
    assertions: [], timeoutMs: 5000, followRedirects: true, verifyTls: true,
    preRequestScript, postResponseScript,
  };
}

function makeResp(url: string, body = '{"ok":true}'): HttpResponseData {
  return {
    status: 200, statusText: "OK", durationMs: 5, sizeBytes: body.length,
    headers: [{ key: "content-type", value: "application/json", enabled: true }],
    body, contentType: "application/json", finalUrl: url, assertions: [],
  };
}

describe("v0.6.0 Scripted Collection Runner", () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it("jumps via pm.execution.setNextRequest and skips intermediate step", async () => {
    vi.spyOn(tauriBridge, "sendHttpRequest").mockImplementation(async (req) => makeResp(req.url));
    const requests = [
      makeReq("a", "Step A", 'pm.execution.setNextRequest("Step C");'),
      makeReq("b", "Step B", ""),
      makeReq("c", "Step C", 'pm.test("reached C", () => pm.expect(pm.response.code).to.equal(200));'),
    ];
    const report = await runScriptedCollection({
      collectionId: "col-1", collectionName: "Flow", requests, selectedRequestIds: [],
      envVariables: [], globalVars: [], delayMs: 0, stopOnFailure: false,
      isCancelled: () => false, onProgress: () => undefined,
    });
    expect(report.steps.map((s) => s.requestName)).toEqual(["Step A", "Step C"]);
    expect(report.passedSteps).toBe(2);
  });

  it("stops early on setNextRequest(null) and persists collectionVariables + iterationData", async () => {
    vi.spyOn(tauriBridge, "sendHttpRequest").mockImplementation(async (req) => makeResp(req.url));
    const requests = [
      makeReq(
        "s1", "First",
        'const row = pm.iterationData.get("tenant"); pm.collectionVariables.set("seenTenant", row); pm.execution.setNextRequest(null);'
      ),
      makeReq("s2", "Second", ""),
    ];
    const report = await runScriptedCollection({
      collectionId: "col-2", collectionName: "StopEarly", requests, selectedRequestIds: [],
      envVariables: [], globalVars: [],
      collectionVariables: [{ key: "initKey", value: "v1", secret: false, enabled: true }],
      iterationData: { tenant: "acme" },
      delayMs: 0, stopOnFailure: false, isCancelled: () => false, onProgress: () => undefined,
    });
    expect(report.steps.map((s) => s.requestName)).toEqual(["First"]);
    expect(report.finalCollectionVars?.find((v) => v.key === "seenTenant")?.value).toBe("acme");
    expect(report.finalCollectionVars?.find((v) => v.key === "initKey")?.value).toBe("v1");
  });

  it("enforces infinite-loop guard cap when setNextRequest loops back", async () => {
    vi.spyOn(tauriBridge, "sendHttpRequest").mockImplementation(async (req) => makeResp(req.url));
    const requests = [makeReq("loop", "LoopStep", 'pm.execution.setNextRequest("LoopStep");')];
    const report = await runScriptedCollection({
      collectionId: "col-3", collectionName: "Loop", requests, selectedRequestIds: [],
      envVariables: [], globalVars: [], delayMs: 0, stopOnFailure: false,
      isCancelled: () => false, onProgress: () => undefined,
    });
    expect(report.executedSteps).toBe(50);
  });
});

describe("v0.6.0 CryptoJS SHA-512, HMAC-SHA512, AES-256 & pm.external.run", () => {
  it("computes standard NIST SHA-512 and RFC 4231 HMAC-SHA512 vectors", () => {
    const CryptoJS = createCryptoJsShim();
    expect(CryptoJS.SHA512("abc").toString()).toBe(
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"
    );
    expect(CryptoJS.HmacSHA512("what do ya want for nothing?", "Jefe").toString()).toBe(
      "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737"
    );
  });

  it("roundtrips AES-256-CTR encrypt/decrypt synchronously via require('crypto-js')", () => {
    const req = createScriptRequire();
    const CryptoJS = req("crypto-js") as ReturnType<typeof createCryptoJsShim>;
    const secret = "top-secret-passphrase-2026";
    const plain = "Hello ApiForge v0.6.0 — multi-block payload 1234567890! 中文测试";
    const cipher = CryptoJS.AES.encrypt(plain, secret).toString();
    expect(cipher).not.toContain("ApiForge");
    const decrypted = CryptoJS.AES.decrypt(cipher, secret).toString(CryptoJS.enc.Utf8);
    expect(decrypted).toBe(plain);
    const wrong = CryptoJS.AES.decrypt(cipher, "wrong-pass").toString(CryptoJS.enc.Utf8);
    expect(wrong).not.toBe(plain);
  });

  it("delegates pm.external.run to custom extProgramRun hook", async () => {
    const reqSpec = makeReq("ext-1", "External");
    const out = await runPreRequestScriptAsync(
      'const r = await pm.external.run("python", "scripts/sign.py", { a: 1 }, ["--fast"]); pm.environment.set("sig", r.parsedJson.sig);',
      reqSpec,
      [],
      [],
      {
        extProgramRun: async (input) => ({
          ok: true, exitCode: 0, stdout: '{"sig":"ok-99"}', stderr: "",
          parsedJson: { sig: "ok-99", runtime: input.runtime, path: input.scriptPath }, durationMs: 3, error: null,
        }),
      }
    );
    expect(out.error).toBeNull();
    expect(out.envUpdates).toContainEqual({ key: "sig", value: "ok-99" });
  });
});

describe("v0.6.0 Mock JS Evaluator & WebRTC Client", () => {
  it("evaluates dynamic status, headers, JSON body, logs, and isolates globals", () => {
    const res = evaluateMockScript(
      `
      const data = req.json();
      console.log("method:", req.method, "win:", typeof window, "fetch:", typeof fetch);
      res.setHeader("X-Custom", "v060");
      res.delayMs = 25;
      res.json({ greet: "hi " + data.user, q: req.query.mode }, 201);
      `,
      { method: "POST", path: "/api/greet", query: { mode: "fast" }, headers: {}, body: '{"user":"Ada"}' }
    );
    expect(res.ok).toBe(true);
    expect(res.status).toBe(201);
    expect(res.delayMs).toBe(25);
    expect(res.headers.some((h) => h.key === "X-Custom" && h.value === "v060")).toBe(true);
    expect(JSON.parse(res.body)).toEqual({ greet: "hi Ada", q: "fast" });
    expect(res.logs[0]).toContain("win: undefined fetch: undefined");
  });

  it("handles runtime errors cleanly in evaluateMockScript", () => {
    const res = evaluateMockScript("throw new Error('boom');", {
      method: "GET", path: "/err", query: {}, headers: {}, body: "",
    });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(500);
    expect(res.error).toContain("boom");
  });

  it("degrades gracefully when RTCPeerConnection is unavailable", async () => {
    const orig = globalThis.RTCPeerConnection;
    // @ts-expect-error testing missing browser WebRTC global
    delete globalThis.RTCPeerConnection;
    try {
      const session = new WebRtcDebugSession();
      expect(session.getState()).toBe("idle");
      const sdp = await session.createOffer();
      expect(sdp).toBe("");
      expect(session.getState()).toBe("unsupported");
      expect(session.send("hello")).toBe(false);
      expect(await session.applyRemoteAnswer("v=0")).toBe(false);
      session.close();
      expect(session.getState()).toBe("closed");
    } finally {
      globalThis.RTCPeerConnection = orig;
    }
  });
});

describe("v0.6.0 Bridge Preview Wrappers (all 18 commands)", () => {
  it("invokes all 18 preview fallbacks cleanly", async () => {
    const wsdl = await v060Bridge.wsdlParseCollection(
      '<definitions targetNamespace="http://demo.test"><service name="DemoSvc"><port><address location="https://demo.test/soap"/></port></service><portType><operation name="GetUser"/></portType></definitions>'
    );
    expect(wsdl.ok).toBe(true);
    expect(wsdl.operations[0]?.name).toBe("GetUser");

    const thrift = await v060Bridge.thriftInvoke({ host: "127.0.0.1", port: 9090, methodName: "ping", argsJson: "{}" });
    expect(thrift.ok).toBe(true);

    const ow = await v060Bridge.openwireExecute({ host: "127.0.0.1", port: 61616, action: "probe" });
    expect(ow.ok).toBe(true);
    expect(ow.wireFormatVersion).toBe(12);

    const qa = await v060Bridge.deviceQaAction({ action: "devices" });
    expect(qa.ok).toBe(true);
    expect(qa.devices.length).toBeGreaterThan(0);

    const icons = await v060Bridge.proxyProcessIcons(["chrome", "node"]);
    expect(icons).toHaveLength(2);
    expect(icons[0]?.badgeSvgDataUri).toContain("data:image/svg+xml;base64,");

    const schema = await v060Bridge.dbIntrospectSchema({ engine: "sqlite", host: "", port: 0, database: "main", command: "" });
    expect(schema.ok).toBe(true);
    expect(schema.tables.length).toBeGreaterThan(0);

    const sr = await v060Bridge.kafkaSchemaRegistryFetch("http://localhost:8081", "orders-value");
    expect(sr.subject).toBe("orders-value");

    const usr = await v060Bridge.teamHubRegisterUser("alice", "pw123", "admin");
    expect(usr.username).toBe("alice");
    const login = await v060Bridge.teamHubLoginUser("http://127.0.0.1:9999", "alice", "pw123");
    expect(login.ok).toBe(true);
    expect(login.token.length).toBeGreaterThan(0);

    expect(await v060Bridge.teamHubSetAccessPolicy({ password: "p", allowedIps: ["127.0.0.1"] })).toBe(true);
    const pr = await v060Bridge.teamHubSubmitProposal("http://127.0.0.1:9999", login.token, "Add v2", '{"id":"c1","name":"API"}');
    expect(pr.status).toBe("open");
    const approved = await v060Bridge.teamHubApproveProposal("http://127.0.0.1:9999", login.token, pr.id);
    expect(approved.status).toBe("approved");
    expect((await v060Bridge.teamHubListProposals("http://127.0.0.1:9999", login.token)).length).toBeGreaterThan(0);
    expect((await v060Bridge.teamHubListAudit("http://127.0.0.1:9999", login.token)).length).toBeGreaterThan(0);

    const pushRes = await v060Bridge.teamHubSyncEncryptedEnv("http://127.0.0.1:9999", login.token, "pass", "push", '{"K":"V"}');
    expect(pushRes.ok).toBe(true);
    const pullRes = await v060Bridge.teamHubSyncEncryptedEnv("http://127.0.0.1:9999", login.token, "pass", "pull");
    expect(pullRes.envJson).toBe('{"K":"V"}');

    const ext = await v060Bridge.extProgramRun({ runtime: "node", scriptPath: "scripts/tool.js", stdinJson: '{"x":2}' });
    expect(ext.ok).toBe(true);

    const cat = await v060Bridge.pluginFetchCatalog("https://plugins.example.test/catalog.json");
    expect(cat.ok).toBe(true);
    expect(cat.verifiedCount).toBe(1);

    const bin = await v060Bridge.captureImportBinary("auto", "trace.saz", "UEs=");
    expect(bin.ok).toBe(true);
    expect(bin.detectedFormat).toBe("fiddler");
  });
});
