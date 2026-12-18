import { describe, expect, it } from "vitest";
import { computeLineDiff } from "../utils/textDiff";

describe("Line-level LCS text diff", () => {
  it("reports identical texts with zero added and zero removed", () => {
    const res = computeLineDiff('{\n  "ok": true\n}', '{\n  "ok": true\n}');
    expect(res.identical).toBe(true);
    expect(res.added).toBe(0);
    expect(res.removed).toBe(0);
    expect(res.unchanged).toBe(3);
  });

  it("detects added, removed, and unchanged lines with accurate line numbers", () => {
    const base = '{\n  "env": "dev",\n  "version": "0.1.1",\n  "debug": true\n}';
    const next = '{\n  "env": "prod",\n  "version": "0.2.0",\n  "region": "cn"\n}';
    const res = computeLineDiff(base, next);

    expect(res.identical).toBe(false);
    expect(res.unchanged).toBe(2); // '{' and '}'
    expect(res.removed).toBe(3);
    expect(res.added).toBe(3);

    const first = res.lines[0];
    expect(first).toEqual({ type: "unchanged", text: "{", oldLineNum: 1, newLineNum: 1 });
    expect(res.lines.some((l) => l.type === "removed" && l.text.includes('"dev"'))).toBe(true);
    expect(res.lines.some((l) => l.type === "added" && l.text.includes('"prod"'))).toBe(true);
  });

  it("normalizes CRLF line endings cleanly", () => {
    const res = computeLineDiff("a\r\nb\r\nc", "a\nb\nd");
    expect(res.unchanged).toBe(2);
    expect(res.removed).toBe(1);
    expect(res.added).toBe(1);
  });
});
