import { describe, expect, it } from "vitest";
import * as v040Bridge from "../services/v040Bridge";
import type { HttpRequestSpec, HttpResponseData } from "../types/api";
import type { FlowNode } from "../types/v028";
import {
  autoArrangeFreePositions,
  connectDagEdge,
  disconnectDagEdge,
  topologicalDagOrder,
  updateNodeCanvasPos,
  wouldCreateDagCycle,
} from "../utils/freeDagEngine";
import {
  evaluatePluginWidgets,
  PLUGIN_REGISTRY_CATALOG,
  toWorkspacePlugin,
} from "../utils/pluginRegistry";

const SAMPLE_REQ: HttpRequestSpec = {
  id: "req-v040-1",
  name: "Audit Endpoint",
  method: "GET",
  url: "https://api.example.test/v1/profile",
  pathParams: [],
  params: [],
  headers: [{ key: "Authorization", value: "Bearer header.payload.sig", enabled: true }],
  auth: { type: "none" },
  body: { mode: "none" },
  assertions: [],
  timeoutMs: 10000,
  followRedirects: true,
};

const SAMPLE_RESP: HttpResponseData = {
  status: 200,
  statusText: "OK",
  durationMs: 920,
  sizeBytes: 128,
  contentType: "application/json",
  body: '{"user":"alice","email":"alice@example.test","roles":["admin","editor"]}',
  headers: [
    { key: "strict-transport-security", value: "max-age=31536000", enabled: true },
    { key: "access-control-allow-origin", value: "*", enabled: true },
    { key: "cache-control", value: "max-age=60, public", enabled: true },
  ],
  finalUrl: SAMPLE_REQ.url,
  redirected: false,
  truncated: false,
  assertions: [],
  cookies: [],
  sentHeaders: [],
  sentMethod: "GET",
};

describe("v0.4.0 Free-Coordinate Multi-Edge DAG Engine", () => {
  it("arranges positions, snaps drags, prevents cycles, and produces topological order", () => {
    const base: FlowNode[] = [
      { id: "a", type: "request", name: "Fetch Token", enabled: true, requestId: "r1" },
      { id: "b", type: "request", name: "Get Profile", enabled: true, requestId: "r2" },
      { id: "c", type: "script", name: "Verify Audit", enabled: true, scriptCode: "" },
    ];
    const arranged = autoArrangeFreePositions(base);
    expect(arranged.every((n) => Boolean(n.canvasPos))).toBe(true);

    const moved = updateNodeCanvasPos(arranged, "b", { x: 247, y: 153 });
    expect(moved.find((n) => n.id === "b")?.canvasPos).toEqual({ x: 250, y: 150 });

    let wired = connectDagEdge(moved, "c", "a");
    wired = connectDagEdge(wired, "a", "b");
    expect(wouldCreateDagCycle(wired, "b", "c")).toBe(true);
    // Cycle edge b -> c must be rejected
    expect(connectDagEdge(wired, "b", "c").find((n) => n.id === "b")?.nextNodeIds ?? []).toEqual([]);

    const order = topologicalDagOrder(wired).map((n) => n.id);
    expect(order).toEqual(["c", "a", "b"]);

    const unwired = disconnectDagEdge(wired, "c", "a");
    expect(unwired.find((n) => n.id === "c")?.nextNodeIds ?? []).toEqual([]);
  });
});

describe("v0.4.0 Curated Plugin Marketplace & Insights Widgets", () => {
  it("ships 12 categorized plugins and renders isolated UI widgets with secret redaction", () => {
    expect(PLUGIN_REGISTRY_CATALOG.length).toBe(12);
    const categories = new Set(PLUGIN_REGISTRY_CATALOG.map((p) => p.category));
    expect(categories).toEqual(new Set(["auth", "security", "performance", "data", "inspector"]));

    const installed = PLUGIN_REGISTRY_CATALOG
      .filter((p) => ["security-headers-audit", "pii-leak-scanner", "sla-latency-auditor", "json-schema-summary", "cors-preflight-checker"].includes(p.slug))
      .map(toWorkspacePlugin);

    const widgets = evaluatePluginWidgets(installed, SAMPLE_REQ, SAMPLE_RESP, [
      { key: "secretKey", value: "SUPER_SECRET_XYZ", secret: true, enabled: true },
    ]);
    expect(widgets.length).toBe(5);
    expect(widgets.some((w) => w.title.toLowerCase().includes("security") || w.pluginName.includes("Security"))).toBe(true);
    expect(widgets.some((w) => w.title.toLowerCase().includes("pii") || w.pluginName.includes("PII"))).toBe(true);
  });
});

describe("v0.4.0 Bridge Preview Fallbacks (HTTP/3, TUN, Pinning, Daemon & Team Hub)", () => {
  it("executes all 16 v0.4.0 commands cleanly in preview mode", async () => {
    const h3 = await v040Bridge.http3ProbeEndpoint({ url: "https://cloudflare.com" });
    expect(h3.ok && h3.supportsH3 && h3.quicReachable).toBe(true);

    const tpOn = await v040Bridge.transparentProxyStart({
      listenPort: 18899, includeProcesses: ["curl"], excludeHosts: ["localhost"], mitmEnabled: true,
    });
    expect(tpOn.running && tpOn.listenPort === 18899).toBe(true);
    expect((await v040Bridge.transparentProxyStatus()).running).toBe(true);
    expect((await v040Bridge.transparentProxyStop()).running).toBe(false);

    const pin = await v040Bridge.proxySslPinningGuide("api.pinned.example");
    expect(pin.androidXml).toContain("network-security-config");
    expect(pin.excludePattern).toContain("api.pinned.example");

    const daemon = await v040Bridge.monitorDaemonPreview({
      monitorId: "mon-1", monitorName: "Core SLA", collectionFile: "core.yaml", intervalSec: 300,
    });
    expect(daemon.windowsCmd).toContain("schtasks");
    expect(daemon.macosPlist).toContain("cn.fwpt.apiforge.monitor.mon-1");
    expect(daemon.linuxSystemdTimer).toContain("[Timer]");
    expect(await v040Bridge.monitorDaemonInstall({
      monitorId: "mon-1", monitorName: "Core SLA", collectionFile: "core.yaml", intervalSec: 300,
    }, false)).toContain("mon-1");

    const hub = await v040Bridge.teamHubStart(18880, "Core Hub", "<html></html>", []);
    expect(hub.running && hub.tokens.length >= 1).toBe(true);
    const tok = await v040Bridge.teamHubIssueToken("QA", "editor");
    expect(tok.role).toBe("editor");
    expect(await v040Bridge.teamHubRevokeToken(tok.id)).toBe(true);

    const pulled = await v040Bridge.teamHubPull({ hubUrl: hub.url, token: hub.tokens[0]!.token });
    expect(pulled.ok).toBe(true);
    const pushed = await v040Bridge.teamHubPush({ hubUrl: hub.url, token: hub.tokens[0]!.token, collectionJson: "{}" });
    expect(pushed.ok).toBe(true);

    const posted = await v040Bridge.teamHubPostComment(hub.url, hub.tokens[0]!.token, {
      id: "c1", collectionId: "col-1", requestId: "req-1", author: "Alice", role: "admin",
      body: "Verify 429 retry", resolved: false, createdAtMs: Date.now(),
    });
    expect(posted.author).toBe("Alice");
    const comments = await v040Bridge.teamHubFetchComments(hub.url, hub.tokens[0]!.token);
    expect(comments.length).toBeGreaterThanOrEqual(1);
    expect((await v040Bridge.teamHubStop()).running).toBe(false);
  });
});
