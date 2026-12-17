import { describe, expect, it } from "vitest";
import {
  computeLatencySummary,
  computePercentile,
  filterLines,
  formatBytes,
  formatJsonSafe,
  formatMs,
} from "../utils/format";

describe("JSON formatting, line filtering, and percentile math", () => {
  it("formats valid JSON and preserves plain text", () => {
    const ok = formatJsonSafe('{"a":1,"b":[2,3]}');
    expect(ok.isJson).toBe(true);
    expect(ok.formatted).toContain('\n  "a": 1');

    const plain = formatJsonSafe("plain text body");
    expect(plain.isJson).toBe(false);
    expect(plain.formatted).toBe("plain text body");
  });

  it("filters multiline body case-insensitively", () => {
    const filtered = filterLines("alpha\nBeta\ngamma", "bet");
    expect(filtered).toBe("Beta");
  });

  it("computes accurate P50/P95/P99 latency metrics", () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(computePercentile(samples, 50)).toBe(51);
    expect(computePercentile(samples, 95)).toBe(95);
    expect(computePercentile(samples, 99)).toBe(99);

    const summary = computeLatencySummary(samples);
    expect(summary.min).toBe(1);
    expect(summary.max).toBe(100);
    expect(summary.avg).toBe(50.5);
    expect(summary.p50).toBe(51);
    expect(summary.p95).toBe(95);
    expect(summary.p99).toBe(99);
    expect(computeLatencySummary([]).avg).toBe(0);
  });

  it("formats bytes and milliseconds cleanly", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatMs(42.126)).toBe("42.13 ms");
    expect(formatMs(1250)).toBe("1.25 s");
  });
});
