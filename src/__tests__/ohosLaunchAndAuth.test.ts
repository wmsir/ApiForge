import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyRequest } from "../data/defaults";
import {
  type ApiForgeOhosProxy,
  OHOS_LAUNCH_IMPORT_EVENT,
  ohosOnLaunchImport,
  ohosTakePendingImport,
  resetOhosBridgeForTests,
} from "../services/ohosBridge";
import * as api from "../services/tauriBridge";
import type { AuthConfig, KeyValueItem, OAuth2TokenRequest } from "../types/api";
import { generateCodeSnippet } from "../utils/codeGenerator";
import { buildCurlClient } from "../utils/curl";
import { interpolateRequestSpec } from "../utils/interpolation";

function createHost(pendingImportJson = "") {
  const queue: Array<{ type: string; payload: unknown }> = [];
  const started: Array<{ reqId: string; cmd: string; args: Record<string, unknown> }> = [];
  let pending = pendingImportJson;
  const proxy: ApiForgeOhosProxy = {
    startCommand: vi.fn((reqId: string, cmd: string, payloadJson: string) => {
      started.push({ reqId, cmd, args: JSON.parse(payloadJson) as Record<string, unknown> });
      return JSON.stringify({ ok: true });
    }),
    invokeCommand: vi.fn(() => JSON.stringify({ ok: true, data: null })),
    pollEvents: vi.fn(() =>
      queue.length === 0 ? "[]" : JSON.stringify(queue.splice(0, queue.length))
    ),
    takePendingImportText: vi.fn(() => {
      const val = pending;
      pending = "";
      return val;
    }),
  };
  const pushEvent = (type: string, payload: unknown) => queue.push({ type, payload });
  const resolveCmd = (reqId: string, data: unknown) =>
    pushEvent("cmd-result", { id: reqId, ok: true, data });
  return { proxy, started, pushEvent, resolveCmd };
}

function installWindow(init: Partial<Window> = {}) {
  vi.stubGlobal("window", { ...init } as unknown as Window);
}

describe("HarmonyOS launch import, OAuth2 bridge, and inherit auth", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetOhosBridgeForTests();
  });
  afterEach(() => {
    resetOhosBridgeForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("consumes pending HarmonyOS launch import and listens to launch-import events", async () => {
    const host = createHost(
      JSON.stringify({ fileName: "demo.openapi.yaml", content: "openapi: 3.0.3" })
    );
    installWindow({ __APIFORGE_OHOS__: host.proxy });

    expect(ohosTakePendingImport()).toEqual({
      fileName: "demo.openapi.yaml",
      content: "openapi: 3.0.3",
    });
    expect(ohosTakePendingImport()).toBeNull();

    const received: Array<{ fileName: string; content: string }> = [];
    const off = ohosOnLaunchImport((item) => received.push(item));
    host.pushEvent(OHOS_LAUNCH_IMPORT_EVENT, {
      fileName: "petstore.json",
      content: '{"info":{"name":"Petstore"}}',
    });
    await vi.advanceTimersByTimeAsync(16);
    expect(received).toEqual([
      { fileName: "petstore.json", content: '{"info":{"name":"Petstore"}}' },
    ]);
    off();
  });

  it("forwards collectionAuth/collectionHeaders in sendHttpRequest and routes fetchOAuth2Token", async () => {
    const host = createHost();
    installWindow({ __APIFORGE_OHOS__: host.proxy });

    const req = createEmptyRequest("Inherited Call");
    req.url = "https://api.example.com/items";
    req.auth = { type: "inherit" };
    const colAuth: AuthConfig = { type: "bearer", token: "col-tok" };
    const colHeaders: KeyValueItem[] = [{ key: "X-Tenant", value: "acme", enabled: true }];

    const sendP = api.sendHttpRequest(req, [], colAuth, colHeaders);
    const sendCmd = host.started[0]!;
    expect(sendCmd.cmd).toBe("send_http_request");
    expect(sendCmd.args.collectionAuth).toEqual(colAuth);
    expect(sendCmd.args.collectionHeaders).toEqual(colHeaders);
    host.resolveCmd(sendCmd.reqId, {
      status: 200,
      statusText: "OK",
      durationMs: 12,
      sizeBytes: 2,
      headers: [],
      body: "{}",
      contentType: "application/json",
      finalUrl: req.url,
      assertions: [],
    });
    await vi.advanceTimersByTimeAsync(16);
    await expect(sendP).resolves.toMatchObject({ status: 200 });

    const oauthReq: OAuth2TokenRequest = {
      tokenUrl: "https://auth.example.com/oauth/token",
      grantType: "client_credentials",
      clientId: "cid",
      clientSecret: "csec",
      scope: "read",
      username: "",
      password: "",
      envVariables: [],
      verifyTls: true,
    };
    const tokenP = api.fetchOAuth2Token(oauthReq);
    const tokenCmd = host.started[1]!;
    expect(tokenCmd.cmd).toBe("fetch_oauth2_token");
    expect(tokenCmd.args.request).toEqual(oauthReq);
    host.resolveCmd(tokenCmd.reqId, {
      accessToken: "eyJ_real_token",
      tokenType: "Bearer",
      expiresIn: 3600,
      scope: "read",
    });
    await vi.advanceTimersByTimeAsync(16);
    await expect(tokenP).resolves.toMatchObject({ accessToken: "eyJ_real_token" });
  });

  it("handles auth.type === inherit cleanly across interpolation, cURL, and codegen", () => {
    installWindow();
    const req = createEmptyRequest("Inherit Test");
    req.url = "https://api.example.com/v1/orders";
    req.auth = { type: "inherit" };

    const interpolated = interpolateRequestSpec(req, []);
    expect(interpolated.auth).toEqual({ type: "inherit" });

    const curlNoCol = buildCurlClient(req, [], true);
    expect(curlNoCol).toContain("https://api.example.com/v1/orders");
    expect(curlNoCol).not.toContain("Authorization:");

    const curlWithCol = buildCurlClient(req, [], false, { type: "bearer", token: "abc123" });
    expect(curlWithCol).toContain("Authorization: Bearer abc123");

    const jsCode = generateCodeSnippet(req, [], "javascript-fetch", {
      maskSecrets: false,
      collectionAuth: { type: "bearer", token: "col-token-1" },
      collectionHeaders: [{ key: "X-Org", value: "fwpt", enabled: true }],
    });
    expect(jsCode).toContain('"Authorization": "Bearer col-token-1"');
    expect(jsCode).toContain('"X-Org": "fwpt"');
  });

  it("returns mock OAuth2 token in browser preview mode", async () => {
    installWindow();
    const res = await api.fetchOAuth2Token({
      tokenUrl: "https://auth.example.com/oauth/token",
      grantType: "client_credentials",
      clientId: "cid",
      clientSecret: "csec",
      scope: "openid",
      username: "",
      password: "",
      envVariables: [],
      verifyTls: true,
    });
    expect(res.accessToken).toMatch(/^preview_oauth2_/);
    expect(res.tokenType).toBe("Bearer");
    expect(res.scope).toBe("openid");
  });
});
