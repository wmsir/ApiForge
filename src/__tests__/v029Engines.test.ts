import { describe, expect, it } from "vitest";
import {
  gitWorkspaceCommit,
  gitWorkspaceDiff,
  gitWorkspaceStatus,
  gitWorkspaceSync,
  grpcStreamClose,
  grpcStreamHalfClose,
  grpcStreamOpen,
  grpcStreamSend,
  mqttExecuteAction,
  refreshOAuth2Token,
} from "../services/v029Bridge";
import type { CollectionFile, EnvVariable, HttpRequestSpec } from "../types/api";
import type { GrpcStreamFrame } from "../types/v028";
import { generateCodeSnippet } from "../utils/codeGenerator";
import { buildCurlClient } from "../utils/curl";
import { generateInteractiveHtmlDoc } from "../utils/htmlDocExport";
import { buildWebhookAlertPayload } from "../utils/monitorAlerts";
import { generateCollectionSdk } from "../utils/sdkGenerator";

const SAMPLE_ENV: EnvVariable[] = [
  { key: "baseUrl", value: "https://api.example.test", secret: false, enabled: true },
  { key: "apiSecret", value: "super-secret-xyz", secret: true, enabled: true },
];

const SAMPLE_REQ: HttpRequestSpec = {
  id: "req-1",
  name: "Get Order Detail",
  method: "POST",
  url: "{{baseUrl}}/v1/orders/:orderId",
  pathParams: [{ key: "orderId", value: "ord-42", enabled: true }],
  params: [{ key: "expand", value: "items", enabled: true }],
  headers: [{ key: "X-Trace", value: "{{apiSecret}}", enabled: true }],
  auth: {
    type: "oauth1",
    consumerKey: "ck-demo",
    consumerSecret: "cs-secret",
    token: "tk-demo",
    tokenSecret: "ts-secret",
    signatureMethod: "HMAC-SHA256",
    realm: "orders",
  },
  body: { mode: "json", content: '{"note":"ok"}' },
  assertions: [],
  timeoutMs: 10000,
  followRedirects: true,
};

const SAMPLE_COL: CollectionFile = {
  id: "col-1",
  name: "Orders API",
  fileName: "orders.yaml",
  description: "Sample order collection",
  requests: [SAMPLE_REQ],
};

describe("v0.2.9 SDK Generator", () => {
  it("generates TypeScript, Python, and Go client SDKs with secret masking", () => {
    const ts = generateCollectionSdk(SAMPLE_COL, "typescript", SAMPLE_ENV, true);
    expect(ts.filename).toBe("orders-api-client.ts");
    expect(ts.content).toContain("class ApiClient");
    expect(ts.content).toContain("getOrderDetail");
    expect(ts.content).not.toContain("super-secret-xyz");

    const py = generateCollectionSdk(SAMPLE_COL, "python", SAMPLE_ENV, true);
    expect(py.filename).toBe("orders_api_client.py");
    expect(py.content).toContain("requests.Session()");
    expect(py.content).toContain("def get_order_detail");

    const go = generateCollectionSdk(SAMPLE_COL, "go", SAMPLE_ENV, true);
    expect(go.filename).toBe("orders_api_client.go");
    expect(go.content).toContain("package apiclient");
    expect(go.content).toContain("func (c *Client) GetOrderDetail");
  });
});

describe("v0.2.9 Monitor Webhook Alerts", () => {
  it("detects Feishu, DingTalk, WeCom, Slack, and generic webhook formats", () => {
    const parseBody = (url: string, failed = 1, total = 5, err = "500") =>
      JSON.parse(buildWebhookAlertPayload(url, "Health", "Core", failed, total, err).body) as Record<string, unknown>;

    expect(parseBody("https://open.feishu.cn/open-apis/bot/v2/hook/abc").msg_type).toBe("text");
    expect(parseBody("https://oapi.dingtalk.com/robot/send?access_token=1").msgtype).toBe("markdown");
    expect(parseBody("https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1").msgtype).toBe("markdown");
    expect(typeof parseBody("https://hooks.slack.com/services/T/B/X").text).toBe("string");

    const generic = parseBody("https://alerts.example.test/hook", 2, 5, "timeout");
    expect(generic.source).toBe("ApiForge");
    expect(generic.failedCount).toBe(2);
  });
});

describe("v0.2.9 OAuth 1.0a CodeGen, cURL & HTML Doc", () => {
  it("formats OAuth 1.0a cleanly across cURL, CodeGen, and HTML Doc without leaking secrets", () => {
    const curl = buildCurlClient(SAMPLE_REQ, SAMPLE_ENV, true);
    expect(curl).toContain("OAuth oauth_consumer_key=");
    expect(curl).toContain("HMAC-SHA256");
    expect(curl).not.toContain("cs-secret");

    const snippet = generateCodeSnippet(SAMPLE_REQ, SAMPLE_ENV, "javascript-fetch", { maskSecrets: true });
    expect(snippet).toContain("OAuth oauth_consumer_key=");
    expect(snippet).not.toContain("super-secret-xyz");

    const html = generateInteractiveHtmlDoc(SAMPLE_COL, SAMPLE_ENV, true);
    expect(html).toContain("OAuth 1.0a");
    expect(html).not.toContain("cs-secret");
  });
});

describe("v0.2.9 Bridge Preview Fallbacks", () => {
  it("supports gRPC bidi lifecycle, MQTT publish/subscribe, OAuth2 refresh, and Git sync in preview mode", async () => {
    const frames: GrpcStreamFrame[] = [];
    const sid = await grpcStreamOpen(
      { endpoint: "http://127.0.0.1:50051", serviceName: "Chat", methodName: "Talk" },
      (f) => frames.push(f)
    );
    await grpcStreamSend({ sessionId: sid, messageJson: '{"hello":"world"}' });
    expect(frames.length).toBe(1);
    await grpcStreamHalfClose(sid);
    await expect(grpcStreamSend({ sessionId: sid, messageJson: "{}" })).rejects.toThrow();
    await grpcStreamClose(sid);

    const pub = await mqttExecuteAction({ host: "127.0.0.1", action: "publish", topic: "iot/temp", payload: "24.5" });
    expect(pub.ok).toBe(true);
    const sub = await mqttExecuteAction({ host: "127.0.0.1", action: "subscribe", topic: "iot/+" });
    expect(sub.ok && sub.messages.length >= 1).toBe(true);

    const refreshed = await refreshOAuth2Token({
      tokenUrl: "https://idp.example.test/token",
      clientId: "cli",
      refreshToken: "rt-123",
    });
    expect(refreshed.accessToken).toContain("preview_refreshed_");

    const st = await gitWorkspaceStatus();
    expect(st.isRepo).toBe(true);
    const diff = await gitWorkspaceDiff();
    expect(diff).toContain("diff --git");
    const committed = await gitWorkspaceCommit("chore: sync collection");
    expect(committed).toContain("chore: sync collection");
    const synced = await gitWorkspaceSync("push");
    expect(synced).toContain("Pushed");
  });
});
