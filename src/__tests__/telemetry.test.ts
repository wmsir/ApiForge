import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveOnlineLicenseKey } from "../services/onlineLicense";
import {
  buildDevicePingPayload,
  FWPT_DEVICE_PING_URL,
  pingPlatformDevice,
  startPlatformTelemetry,
  TELEMETRY_HEARTBEAT_MS,
  TELEMETRY_INITIAL_DELAY_MS,
} from "../services/telemetry";

describe("FWPT unified device-ping telemetry & online license payload", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("builds apiforge device-ping payload with locale and version", () => {
    const payload = buildDevicePingPayload(
      {
        os: "windows",
        arch: "x86_64",
        version: "0.2.1",
        channel: "direct",
        telemetryOptOut: false,
      },
      "ja"
    );
    expect(payload.appKey).toBe("apiforge");
    expect(payload.appVersion).toBe("0.2.1");
    expect(payload.os).toBe("windows");
    expect(payload.arch).toBe("x86_64");
    expect(payload.locale).toBe("ja");
    expect(payload.deviceId.length).toBeGreaterThanOrEqual(16);
  });

  it("respects opt-out flags and never sends network requests when disabled", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchSpy);

    const ok1 = await pingPlatformDevice({
      getInfo: () => null,
      getLocale: () => "en",
      isEnabled: () => false,
    });
    expect(ok1).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    const ok2 = await pingPlatformDevice({
      getInfo: () => ({
        os: "windows",
        arch: "x86_64",
        version: "0.2.1",
        channel: "direct",
        telemetryOptOut: true,
      }),
      getLocale: () => "en",
      isEnabled: () => true,
    });
    expect(ok2).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("schedules 5s startup ping and 30m periodic heartbeat", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchSpy);

    const stop = startPlatformTelemetry({
      getInfo: () => ({
        os: "linux",
        arch: "x86_64",
        version: "0.2.1",
        channel: "direct",
        telemetryOptOut: false,
      }),
      getLocale: () => "de",
      isEnabled: () => true,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TELEMETRY_INITIAL_DELAY_MS);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(FWPT_DEVICE_PING_URL);

    await vi.advanceTimersByTimeAsync(TELEMETRY_HEARTBEAT_MS);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    stop();
  });

  it("includes appVersion in online license activation request body", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        code: "00000",
        data: { signedToken: "AF1-SIGNED-TOKEN", licenseCode: "FWP-TEST12345678" },
      }),
    });
    vi.stubGlobal("fetch", fetchSpy);

    const token = await resolveOnlineLicenseKey("FWP-TEST12345678", "0.2.1");
    expect(token).toBe("AF1-SIGNED-TOKEN");
    const init = fetchSpy.mock.calls[0]?.[1] as { body?: string } | undefined;
    const sent = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
    expect(sent.appKey).toBe("apiforge");
    expect(sent.appVersion).toBe("0.2.1");
    expect(sent.licenseCode).toBe("FWP-TEST12345678");
  });
});
