import { beforeEach, describe, expect, it } from "vitest";
import * as v030Bridge from "../services/v030Bridge";
import type { CollectionFile, HttpRequestSpec, HttpResponseData } from "../types/api";
import type { FlowNode } from "../types/v028";
import type { WorkspacePlugin } from "../types/v030";
import { generateCodeSnippet } from "../utils/codeGenerator";
import { buildCurlClient } from "../utils/curl";
import { duplicateFlowNode, findFlowNode, isDescendantNode, moveFlowNode, removeFlowNode } from "../utils/flowDragOps";
import { generateInteractiveHtmlDoc } from "../utils/htmlDocExport";
import { interpolateRequestSpec } from "../utils/interpolation";
import {
  canAutoRefreshOn401,
  clearOAuth2AutoRefresh,
  loadOAuth2AutoRefresh,
  saveOAuth2AutoRefresh,
  shouldProactivelyRefresh,
} from "../utils/oauth2AutoRefresh";
import {
  BUILTIN_PLUGIN_TEMPLATES,
  executePluginsAfterResponse,
  executePluginsBeforeRequest,
} from "../utils/pluginEngine";

const sampleReq: HttpRequestSpec = {
  id: "req-edge-1",
  name: "EdgeGrid Purge",
  method: "POST",
  url: "https://akab-test.luna.akamaiapis.net/ccu/v3/invalidate/url",
  pathParams: [],
  params: [],
  headers: [{ key: "Accept", value: "application/json", enabled: true }],
  auth: {
    type: "akamai_edgegrid",
    clientToken: "{{akClient}}",
    clientSecret: "{{akSecret}}",
    accessToken: "{{akAccess}}",
    headersToSign: "x-tenant-id",
  },
  body: { mode: "json", content: '{"objects":["/a"]}' },
  assertions: [],
  extractors: [],
  examples: [],
  timeoutMs: 10000,
  followRedirects: true,
};

const sampleResp: HttpResponseData = {
  status: 200,
  statusText: "OK",
  durationMs: 950,
  sizeBytes: 32,
  contentType: "application/json",
  body: '{"ok":true}',
  headers: [{ key: "content-type", value: "application/json", enabled: true }],
  finalUrl: sampleReq.url,
  redirected: false,
  truncated: false,
  assertions: [],
  cookies: [],
  sentHeaders: [],
  sentMethod: "POST",
};

describe("v0.3.0 Engines: Flow Drag-Drop, Plugins, OAuth2 Auto-Refresh, EdgeGrid & Bridge", () => {
  beforeEach(() => {
    clearOAuth2AutoRefresh("col-test");
  });

  it("reorders, reparents, duplicates, and guards cycles in DAG flow tree", () => {
    const tree: FlowNode[] = [
      { id: "n1", type: "request", name: "Login", enabled: true, requestId: "r1" },
      {
        id: "n2",
        type: "condition",
        name: "Check 200",
        enabled: true,
        expression: "status === 200",
        children: [{ id: "n3", type: "delay", name: "Wait", enabled: true, delayMs: 100 }],
        elseChildren: [],
      },
      { id: "n4", type: "script", name: "Cleanup", enabled: true, scriptCode: "" },
    ];

    const movedBefore = moveFlowNode(tree, "n4", "n1", "before");
    expect(movedBefore.map((n) => n.id)).toEqual(["n4", "n1", "n2"]);

    const movedElse = moveFlowNode(tree, "n4", "n2", "inside_else");
    expect(findFlowNode(movedElse, "n2")?.elseChildren?.map((c) => c.id)).toEqual(["n4"]);

    // Cycle guard: dropping parent n2 inside its own descendant n3 must be a safe no-op
    expect(isDescendantNode(tree, "n2", "n3")).toBe(true);
    expect(moveFlowNode(tree, "n2", "n3", "after")).toEqual(tree);

    const duped = duplicateFlowNode(tree, "n1");
    expect(duped.length).toBe(4);
    expect(duped[1]?.id).not.toBe("n1");
    expect(duped[1]?.name).toContain("Login");

    const removed = removeFlowNode(tree, "n3");
    expect(removed.removed?.id).toBe("n3");
    expect(findFlowNode(removed.next, "n2")?.children).toEqual([]);
  });

  it("executes local workspace plugins safely with sandbox isolation and secret redaction", () => {
    expect(BUILTIN_PLUGIN_TEMPLATES.length).toBe(4);
    const plugins: WorkspacePlugin[] = [
      {
        id: "p1",
        name: "Header Signer",
        version: "1.0.0",
        description: "",
        author: "test",
        enabled: true,
        phase: "before_request",
        code: 'ctx.setHeader("X-Custom-Plugin", "v030"); ctx.log("secret=" + ctx.env.apiSecret);',
        updatedAt: 1,
      },
      {
        id: "p2",
        name: "SLA Auditor",
        version: "1.0.0",
        description: "",
        author: "test",
        enabled: true,
        phase: "after_response",
        code: 'if (ctx.response && ctx.response.durationMs > 800) { ctx.log("SLOW:" + ctx.response.durationMs); }',
        updatedAt: 2,
      },
      {
        id: "p3",
        name: "Sandbox Probe",
        version: "1.0.0",
        description: "",
        author: "test",
        enabled: true,
        phase: "before_request",
        code: 'ctx.log("win=" + typeof window + ",fetch=" + typeof fetch);',
        updatedAt: 3,
      },
    ];
    const envVars = [{ key: "apiSecret", value: "SUPER_SECRET_TOKEN", secret: true, enabled: true }];

    const before = executePluginsBeforeRequest(plugins, sampleReq, envVars);
    expect(before.errors).toEqual([]);
    expect(before.request.headers.some((h) => h.key === "X-Custom-Plugin" && h.value === "v030")).toBe(true);
    expect(sampleReq.headers.some((h) => h.key === "X-Custom-Plugin")).toBe(false);
    expect(before.logs.join("\n")).not.toContain("SUPER_SECRET_TOKEN");
    expect(before.logs.join("\n")).toContain("win=undefined,fetch=undefined");

    const after = executePluginsAfterResponse(plugins, before.request, sampleResp, envVars);
    expect(after.errors).toEqual([]);
    expect(after.logs.some((l) => l.includes("SLOW:950"))).toBe(true);
  });

  it("evaluates OAuth 2.0 proactive and 401 auto-refresh storage logic", () => {
    const now = 1_700_000_000_000;
    const cfg = {
      enabled: true,
      tokenUrl: "https://auth.example.com/oauth/token",
      clientId: "cid-1",
      clientSecret: "csec-1",
      refreshToken: "rt-initial",
      scope: "read",
      expiresAtMs: now + 30_000,
      envVarName: "oauthAccessToken",
      verifyTls: true,
    };
    saveOAuth2AutoRefresh("col-test", cfg);
    expect(loadOAuth2AutoRefresh("col-test")?.refreshToken).toBe("rt-initial");
    expect(shouldProactivelyRefresh(cfg, now)).toBe(true);
    expect(shouldProactivelyRefresh({ ...cfg, expiresAtMs: now + 180_000 }, now)).toBe(false);
    expect(canAutoRefreshOn401(cfg)).toBe(true);
    expect(canAutoRefreshOn401({ ...cfg, enabled: false })).toBe(false);
  });

  it("supports Akamai EdgeGrid across interpolation, cURL, CodeGen, and HTML Docs", () => {
    const vars = [
      { key: "akClient", value: "akab-client", secret: false, enabled: true },
      { key: "akSecret", value: "akab-secret", secret: true, enabled: true },
      { key: "akAccess", value: "akab-access", secret: false, enabled: true },
    ];
    const resolved = interpolateRequestSpec(sampleReq, vars);
    expect(resolved.auth.type).toBe("akamai_edgegrid");
    if (resolved.auth.type === "akamai_edgegrid") {
      expect(resolved.auth.clientToken).toBe("akab-client");
      expect(resolved.auth.accessToken).toBe("akab-access");
    }
    const curl = buildCurlClient(sampleReq, vars, true);
    expect(curl).toContain("EG1-HMAC-SHA256");
    expect(curl).not.toContain("akab-secret");

    const code = generateCodeSnippet(sampleReq, vars, "javascript-fetch", { maskSecrets: true });
    expect(code).toContain("EG1-HMAC-SHA256");

    const col: CollectionFile = {
      fileName: "edge.yaml",
      id: "edge",
      name: "Edge Suite",
      description: "EdgeGrid test suite",
      requests: [sampleReq],
    };
    const html = generateInteractiveHtmlDoc(col, vars, true);
    expect(html).toContain("Akamai EdgeGrid");
    expect(html).not.toContain("akab-secret");
  });

  it("provides clean preview fallbacks across all v0.3.0 bridges", async () => {
    const prod = await v030Bridge.kafkaExecuteAction({ host: "127.0.0.1", action: "produce", topic: "orders", payload: '{"id":1}' });
    expect(prod.ok).toBe(true);
    const cons = await v030Bridge.kafkaExecuteAction({ host: "127.0.0.1", action: "consume", topic: "orders", offset: 0 });
    expect(cons.ok && cons.messages.length > 0).toBe(true);

    const dubbo = await v030Bridge.dubboInvoke({ host: "127.0.0.1", service: "com.demo.Echo", method: "sayHi", argsJson: '["ok"]' });
    expect(dubbo.ok && dubbo.statusCode === 20).toBe(true);

    const frames: string[] = [];
    const sid = await v030Bridge.socketIoConnect({ url: "http://127.0.0.1:3000" }, (f) => frames.push(f.event));
    await v030Bridge.socketIoEmit({ sessionId: sid, event: "ping", payloadJson: "{}" });
    await v030Bridge.socketIoDisconnect(sid);
    expect(frames).toContain("connect");
    expect(frames).toContain("ping");

    const smtp = await v030Bridge.sendMonitorEmailAlert({
      host: "smtp.example.com", tlsMode: "starttls", from: "a@example.com", to: "b@example.com", subject: "Alert", body: "Failed",
    });
    expect(smtp.ok).toBe(true);

    const br = await v030Bridge.gitWorkspaceBranches();
    expect(br.current).toBe("main");
    await v030Bridge.gitWorkspaceCheckout("feat/v030", true);
    expect((await v030Bridge.gitWorkspaceBranches()).current).toBe("feat/v030");

    const cmd = await v030Bridge.runProxiedCommand({ command: "curl -I https://example.com", proxyPort: 8899 });
    expect(cmd.ok).toBe(true);

    const lan = await v030Bridge.lanShareStart(18790, "Docs", "<html></html>", "{}");
    expect(lan.running && lan.port === 18790).toBe(true);
    expect((await v030Bridge.lanShareStop()).running).toBe(false);
  });
});
