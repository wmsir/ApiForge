import { describe, expect, it, vi } from "vitest";
import {
  computeLatencySummary,
  computePercentile,
  filterLines,
  formatBytes,
  formatJsonSafe,
  formatMs,
  MAX_DISPLAY_CHARS,
  parseAndFormatJson,
  truncateForDisplay,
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

  it("parses and formats JSON in a single JSON.parse pass", () => {
    const spy = vi.spyOn(JSON, "parse");
    const res = parseAndFormatJson('{"user":{"id":42,"roles":["admin"]}}');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(res.isJson).toBe(true);
    expect(res.formatted).toContain('\n  "user": {');
    expect(res.parsed).toEqual({ user: { id: 42, roles: ["admin"] } });
    spy.mockRestore();

    const invalid = parseAndFormatJson("<html>plain</html>");
    expect(invalid.isJson).toBe(false);
    expect(invalid.parsed).toBeNull();
    expect(invalid.formatted).toBe("<html>plain</html>");
  });

  it("truncates large bodies cleanly at MAX_DISPLAY_CHARS threshold", () => {
    const small = truncateForDisplay("hello", 10);
    expect(small.truncated).toBe(false);
    expect(small.text).toBe("hello");
    expect(small.totalChars).toBe(5);

    const largeInput = "x".repeat(MAX_DISPLAY_CHARS + 500);
    const large = truncateForDisplay(largeInput);
    expect(large.truncated).toBe(true);
    expect(large.text.length).toBe(MAX_DISPLAY_CHARS);
    expect(large.totalChars).toBe(MAX_DISPLAY_CHARS + 500);
  });
});
