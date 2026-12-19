import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mcpClientCallTool, mcpServerStatus, subscribeMcpAudit,
  subscribeMcpClientLog, subscribeMcpWorkspaceChanged,
} from "../services/mcpBridge";
import {
  type ApiForgeOhosProxy, copyTextToClipboard, getOhosPlatformInfo,
  isDesktopOrHarmonyRuntime, isOhosRuntime, isTauriRuntime,
  OHOS_BENCHMARK_PROGRESS_EVENT, OHOS_STREAM_FRAME_EVENT,
  ohosInvoke, ohosListen, ohosOpenExternalUrl, ohosPickFiles,
  ohosRegisterBackHandler, ohosSaveText, ohosSetCanConsumeBack,
  ohosSetWindowTheme, resetOhosBridgeForTests,
} from "../services/ohosBridge";
import * as api from "../services/tauriBridge";
import { buildDevicePingPayload } from "../services/telemetry";
import type { BenchmarkReport, StreamFrame } from "../types/api";
import { updaterSupported } from "../utils/updater";

interface MockEvent {
  type: string;
  payload: unknown;
}

function createMockHost() {
  const queue: MockEvent[] = [];
  const started: Array<{ reqId: string; cmd: string; args: Record<string, unknown> }> = [];
  const themes: string[] = [];
  const backFlags: boolean[] = [];
  const copied: string[] = [];
  const openedUrls: string[] = [];
  const proxy: ApiForgeOhosProxy = {
    startCommand: vi.fn((reqId: string, cmd: string, payloadJson: string) => {
      started.push({ reqId, cmd, args: JSON.parse(payloadJson) as Record<string, unknown> });
      return JSON.stringify({ ok: true });
    }),
    invokeCommand: vi.fn(() => JSON.stringify({ ok: true, data: null })),
    pollEvents: vi.fn(() => (queue.length === 0 ? "[]" : JSON.stringify(queue.splice(0, queue.length)))),
    getPlatformInfo: vi.fn(() =>
      JSON.stringify({
        platform: "harmonyos", deviceType: "tablet", configDir: "/data/config",
        dataDir: "/data/app", workspaceDir: "/data/workspace", cacheDir: "/data/cache", locale: "zh-CN",
      })
    ),
    setWindowTheme: vi.fn((theme: string) => { themes.push(theme); }),
    copyText: vi.fn((text: string) => { copied.push(text); return true; }),
    openUrl: vi.fn((url: string) => { openedUrls.push(url); return true; }),
    setCanConsumeBack: vi.fn((can: boolean) => { backFlags.push(can); }),
    startPickFiles: vi.fn(() => JSON.stringify({ ok: true })),
    startPickSaveText: vi.fn(() => JSON.stringify({ ok: true })),
  };
  const pushEvent = (type: string, payload: unknown) => queue.push({ type, payload });
  const resolveCmd = (reqId: string, data: unknown) => pushEvent("cmd-result", { id: reqId, ok: true, data });
  const rejectCmd = (reqId: string, error: string) => pushEvent("cmd-result", { id: reqId, ok: false, error });
  return { proxy, started, themes, backFlags, copied, openedUrls, pushEvent, resolveCmd, rejectCmd };
}

function installFakeWindow(init: Partial<Window> = {}): Window {
  const win = { ...init } as unknown as Window;
  vi.stubGlobal("window", win);
  return win;
}

describe("HarmonyOS NEXT dual-host bridge & routing", () => {
  beforeEach(() => { vi.useFakeTimers(); resetOhosBridgeForTests(); });
  afterEach(() => { resetOhosBridgeForTests(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

  it("detects runtime modes cleanly and keeps updater desktop-only", () => {
    installFakeWindow();
    expect(isTauriRuntime()).toBe(false);
    expect(isOhosRuntime()).toBe(false);
    expect(api.isNativeRuntime()).toBe(false);
    expect(updaterSupported()).toBe(false);

    const host = createMockHost();
    installFakeWindow({ __APIFORGE_OHOS__: host.proxy });
    expect(isOhosRuntime()).toBe(true);
    expect(isTauriRuntime()).toBe(false);
    expect(isDesktopOrHarmonyRuntime()).toBe(true);
    expect(api.isNativeRuntime()).toBe(true);
    expect(updaterSupported()).toBe(false);
    expect(getOhosPlatformInfo()?.deviceType).toBe("tablet");
    expect(getOhosPlatformInfo()?.locale).toBe("zh-CN");

    installFakeWindow({ __TAURI_INTERNALS__: {} });
    expect(isTauriRuntime()).toBe(true);
    expect(isOhosRuntime()).toBe(false);
    expect(api.isNativeRuntime()).toBe(true);
    expect(updaterSupported()).toBe(true);
  });

  it("resolves async ohosInvoke via pollEvents, propagates errors, and auto-stops idle pump", async () => {
    const host = createMockHost();
    installFakeWindow({ __APIFORGE_OHOS__: host.proxy });

    const p1 = ohosInvoke<{ value: number }>("get_settings", { key: "timeout" });
    expect(host.started).toHaveLength(1);
    const req1 = host.started[0]!;
    expect(req1.cmd).toBe("get_settings");
    expect(req1.args).toEqual({ key: "timeout" });

    host.resolveCmd(req1.reqId, { value: 42 });
    await vi.advanceTimersByTimeAsync(16);
    await expect(p1).resolves.toEqual({ value: 42 });

    const pollsAfterResolve = (host.proxy.pollEvents as ReturnType<typeof vi.fn>).mock.calls.length;
    await vi.advanceTimersByTimeAsync(200);
    expect(host.proxy.pollEvents).toHaveBeenCalledTimes(pollsAfterResolve);

    const p2 = ohosInvoke<string>("bad_cmd");
    const req2 = host.started[1]!;
    host.rejectCmd(req2.reqId, "boom");
    const p2Assert = expect(p2).rejects.toThrow("boom");
    await vi.advanceTimersByTimeAsync(16);
    await p2Assert;

    (host.proxy.startCommand as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      JSON.stringify({ ok: false, error: "rejected immediately" })
    );
    await expect(ohosInvoke("denied")).rejects.toThrow("rejected immediately");
    const pollsAfterReject = (host.proxy.pollEvents as ReturnType<typeof vi.fn>).mock.calls.length;
    await vi.advanceTimersByTimeAsync(200);
    expect(host.proxy.pollEvents).toHaveBeenCalledTimes(pollsAfterReject);
  });

  it("delivers ohosListen events and stops poll pump after unsubscribe", async () => {
    const host = createMockHost();
    installFakeWindow({ __APIFORGE_OHOS__: host.proxy });

    const received: number[] = [];
    const unsub1 = ohosListen<{ n: number }>("custom://tick", (p) => received.push(p.n));
    const unsub2 = ohosListen<{ n: number }>("custom://tick", () => { throw new Error("isolated"); });

    host.pushEvent("custom://tick", { n: 1 });
    host.pushEvent("custom://tick", { n: 2 });
    await vi.advanceTimersByTimeAsync(16);
    expect(received).toEqual([1, 2]);

    unsub1();
    unsub2();
    unsub2();
    const pollsAfterUnsub = (host.proxy.pollEvents as ReturnType<typeof vi.fn>).mock.calls.length;
    await vi.advanceTimersByTimeAsync(200);
    expect(host.proxy.pollEvents).toHaveBeenCalledTimes(pollsAfterUnsub);
  });

  it("routes wsConnect/wsDisconnect and runBenchmark stream channels with automatic cleanup", async () => {
    const host = createMockHost();
    installFakeWindow({ __APIFORGE_OHOS__: host.proxy });

    const frames: StreamFrame[] = [];
    const connectPromise = api.wsConnect("wss://echo.test", [], (f) => frames.push(f));
    const wsReq = host.started[0]!;
    expect(wsReq.cmd).toBe("ws_connect");
    const wsChannelId = wsReq.args.channelId as string;
    expect(wsChannelId).toMatch(/^ch-/);

    host.pushEvent(OHOS_STREAM_FRAME_EVENT, {
      channelId: "other-channel",
      frame: { id: "f0", sessionId: "other", direction: "in", eventType: "text", payload: "ignore", timestampMs: 1 },
    });
    host.pushEvent(OHOS_STREAM_FRAME_EVENT, {
      channelId: wsChannelId,
      frame: { id: "f1", sessionId: "ws-1", direction: "in", eventType: "text", payload: "hello", timestampMs: 2 },
    });
    host.resolveCmd(wsReq.reqId, "ws-1");
    await vi.advanceTimersByTimeAsync(16);
    await expect(connectPromise).resolves.toBe("ws-1");
    expect(frames.map((f) => f.payload)).toEqual(["hello"]);

    const discPromise = api.wsDisconnect("ws-1");
    const discReq = host.started[1]!;
    expect(discReq.cmd).toBe("ws_disconnect");
    host.resolveCmd(discReq.reqId, null);
    await vi.advanceTimersByTimeAsync(16);
    await discPromise;

    const pollsAfterDisc = (host.proxy.pollEvents as ReturnType<typeof vi.fn>).mock.calls.length;
    await vi.advanceTimersByTimeAsync(160);
    expect(host.proxy.pollEvents).toHaveBeenCalledTimes(pollsAfterDisc);

    const progressHits: number[] = [];
    const benchPromise = api.runBenchmark(
      { request: {} as never, concurrency: 2, totalRequests: 10, envVariables: [] },
      (p) => progressHits.push(p.completed)
    );
    const benchReq = host.started[2]!;
    expect(benchReq.cmd).toBe("run_benchmark");
    const benchChannel = benchReq.args.channelId as string;

    host.pushEvent(OHOS_BENCHMARK_PROGRESS_EVENT, {
      channelId: benchChannel,
      progress: {
        runId: "b1", completed: 5, total: 10, succeeded: 5, failed: 0, elapsedMs: 50, currentQps: 100,
      },
    });
    const fakeReport: BenchmarkReport = {
      runId: "b1", cancelled: false, totalRequests: 10, completed: 10, succeeded: 10, failed: 0,
      elapsedMs: 100, qps: 100, minMs: 5, avgMs: 10, p50Ms: 9, p95Ms: 15, p99Ms: 18, maxMs: 20,
      statusHistogram: { "200": 10 },
    };
    host.resolveCmd(benchReq.reqId, fakeReport);
    await vi.advanceTimersByTimeAsync(16);
    await expect(benchPromise).resolves.toEqual(fakeReport);
    expect(progressHits).toEqual([5]);

    const pollsAfterBench = (host.proxy.pollEvents as ReturnType<typeof vi.fn>).mock.calls.length;
    await vi.advanceTimersByTimeAsync(160);
    expect(host.proxy.pollEvents).toHaveBeenCalledTimes(pollsAfterBench);

    const sseFrames: StreamFrame[] = [];
    const ssePromise = api.sseConnect("https://api.test/sse", "GET", [], null, (f) => sseFrames.push(f));
    const sseReq = host.started[3]!;
    expect(sseReq.cmd).toBe("sse_connect");
    const sseChannel = sseReq.args.channelId as string;
    host.resolveCmd(sseReq.reqId, "sse-1");
    await vi.advanceTimersByTimeAsync(16);
    await expect(ssePromise).resolves.toBe("sse-1");
    host.pushEvent(OHOS_STREAM_FRAME_EVENT, {
      channelId: sseChannel,
      frame: { id: "s1", sessionId: "sse-1", direction: "sys", eventType: "disconnected", payload: "eof", timestampMs: 3 },
    });
    await vi.advanceTimersByTimeAsync(16);
    expect(sseFrames.map((f) => f.eventType)).toEqual(["disconnected"]);
    const pollsAfterSseEnd = (host.proxy.pollEvents as ReturnType<typeof vi.fn>).mock.calls.length;
    await vi.advanceTimersByTimeAsync(160);
    expect(host.proxy.pollEvents).toHaveBeenCalledTimes(pollsAfterSseEnd);
  });

  it("handles ohosPickFiles, ohosSaveText, and routed dialog helpers", async () => {
    const host = createMockHost();
    let lastDlgId = "";
    const captureId = (id: string) => { lastDlgId = id; return JSON.stringify({ ok: true }); };
    (host.proxy.startPickFiles as ReturnType<typeof vi.fn>).mockImplementation(captureId);
    (host.proxy.startPickSaveText as ReturnType<typeof vi.fn>).mockImplementation(captureId);
    installFakeWindow({ __APIFORGE_OHOS__: host.proxy });

    const pickPromise = ohosPickFiles({ multiple: true, extensions: ["yaml", "json"] });
    host.pushEvent("ohos-dialog-result", { id: lastDlgId, ok: true, paths: ["/cache/a.yaml"] });
    await vi.advanceTimersByTimeAsync(16);
    await expect(pickPromise).resolves.toEqual(["/cache/a.yaml"]);

    const folderPromise = api.pickWorkspaceFolder();
    host.pushEvent("ohos-dialog-result", { id: lastDlgId, ok: true, paths: ["/docs/ws"] });
    await vi.advanceTimersByTimeAsync(16);
    await expect(folderPromise).resolves.toBe("/docs/ws");

    const localFilePromise = api.pickLocalFile();
    host.pushEvent("ohos-dialog-result", { id: lastDlgId, ok: true, paths: ["/cache/body.bin"] });
    await vi.advanceTimersByTimeAsync(16);
    await expect(localFilePromise).resolves.toBe("/cache/body.bin");

    const savePromise = ohosSaveText("spec.yaml", "openapi: 3.0.3");
    host.pushEvent("ohos-dialog-result", { id: lastDlgId, ok: true, path: "file://docs/spec.yaml" });
    await vi.advanceTimersByTimeAsync(16);
    await expect(savePromise).resolves.toBe("file://docs/spec.yaml");

    const cancelPromise = api.saveTextWithDialog("cancel.md", "# hi");
    host.pushEvent("ohos-dialog-result", { id: lastDlgId, ok: true, path: null });
    await vi.advanceTimersByTimeAsync(16);
    await expect(cancelPromise).resolves.toBeNull();
  });

  it("wires back gesture handler, window theme, clipboard, and external URL safety", async () => {
    const host = createMockHost();
    const win = installFakeWindow({ __APIFORGE_OHOS__: host.proxy });

    ohosSetWindowTheme("eyecare");
    ohosSetCanConsumeBack(true);
    expect(host.themes).toEqual(["eyecare"]);
    expect(host.backFlags).toEqual([true]);

    const first = vi.fn(() => true);
    const second = vi.fn(() => false);
    const offFirst = ohosRegisterBackHandler(first);
    expect(win.__APIFORGE_HANDLE_BACK__?.()).toBe(true);
    expect(first).toHaveBeenCalledTimes(1);

    const offSecond = ohosRegisterBackHandler(second);
    offFirst();
    expect(win.__APIFORGE_HANDLE_BACK__).toBe(second);
    offSecond();
    expect(win.__APIFORGE_HANDLE_BACK__).toBeUndefined();

    expect(ohosOpenExternalUrl("javascript:alert(1)")).toBe(false);
    await api.openExternalUrl("https://fwpt.cn/apiforge");
    expect(host.openedUrls).toEqual(["https://fwpt.cn/apiforge"]);

    await expect(copyTextToClipboard("curl https://fwpt.cn")).resolves.toBe(true);
    expect(host.copied).toEqual(["curl https://fwpt.cn"]);
  });

  it("routes tauriBridge, v2Bridge, mcpBridge, and telemetry through HarmonyOS host", async () => {
    const host = createMockHost();
    installFakeWindow({ __APIFORGE_OHOS__: host.proxy });

    await expect(api.getInitialLocale()).resolves.toBe("zh-CN");

    const cookiesP = api.listCookies();
    const mcpStatusP = mcpServerStatus();
    const mcpCallP = mcpClientCallTool("s1", "list_collections", { limit: 5 });

    host.resolveCmd(host.started[0]!.reqId, []);
    host.resolveCmd(host.started[1]!.reqId, { running: false, port: 9199 });
    host.resolveCmd(host.started[2]!.reqId, { ok: true, content: {} });
    await vi.advanceTimersByTimeAsync(16);

    await expect(cookiesP).resolves.toEqual([]);
    await expect(mcpStatusP).resolves.toEqual({ running: false, port: 9199 });
    await expect(mcpCallP).resolves.toEqual({ ok: true, content: {} });
    expect(host.started.map((s) => s.cmd)).toEqual(["list_cookies", "mcp_server_status", "mcp_client_call_tool"]);

    const events: string[] = [];
    const offs = await Promise.all([
      api.subscribeProxyEntries(() => events.push("proxy")),
      api.subscribeMockHits(() => events.push("mock")),
      api.subscribeRunnerProgress(() => events.push("runner")),
      subscribeMcpAudit(() => events.push("audit")),
      subscribeMcpWorkspaceChanged(() => events.push("ws")),
      subscribeMcpClientLog(() => events.push("log")),
    ]);
    host.pushEvent("apiforge://proxy-entry", { id: "p1" });
    host.pushEvent("apiforge://mock-hit", { ruleId: "r1", hitCount: 1 });
    host.pushEvent("apiforge://runner-progress", { runId: "run1" });
    host.pushEvent("apiforge://mcp-audit", { id: "a1" });
    host.pushEvent("apiforge://mcp-workspace-changed", {});
    host.pushEvent("apiforge://mcp-client-log", { id: "l1" });
    await vi.advanceTimersByTimeAsync(16);
    expect(events).toEqual(["proxy", "mock", "runner", "audit", "ws", "log"]);
    offs.forEach((off) => off());

    const ping = buildDevicePingPayload(
      { os: "harmonyos", arch: "aarch64", version: "0.2.1", channel: "direct", telemetryOptOut: false },
      "zh-CN"
    );
    expect(ping.os).toBe("harmonyos");
    expect(ping.channel).toBe("harmonyos");
  });
});
