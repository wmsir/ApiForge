import { describe, expect, it } from "vitest";
import { evaluateJsonPath, suggestVarNameFromPath } from "../utils/jsonPath";

const SAMPLE = {
  status: "ok",
  "meta.version": "2.0",
  data: {
    token: "jwt-123",
    items: [
      { id: 101, name: "alpha", tags: ["core", "v2"] },
      { id: 202, name: "beta", tags: ["edge"] },
    ],
    nested: {
      deep: {
        token: "jwt-deep",
      },
    },
  },
};

describe("JSONPath evaluator", () => {
  it("supports root $, dot keys, bracket quoted keys, indices, wildcards, and recursive descent", () => {
    expect(evaluateJsonPath(SAMPLE, "$").matches).toEqual([SAMPLE]);
    expect(evaluateJsonPath(SAMPLE, "$.data.token").matches).toEqual(["jwt-123"]);
    expect(evaluateJsonPath(SAMPLE, "$['meta.version']").matches).toEqual(["2.0"]);
    expect(evaluateJsonPath(SAMPLE, '$["meta.version"]').matches).toEqual(["2.0"]);
    expect(evaluateJsonPath(SAMPLE, "$.data.items[0].name").matches).toEqual(["alpha"]);
    expect(evaluateJsonPath(SAMPLE, "$.data.items[-1].id").matches).toEqual([202]);
    expect(evaluateJsonPath(SAMPLE, "$.data.items[*].id").matches).toEqual([101, 202]);
    expect(evaluateJsonPath(SAMPLE, "$.data.items[*].tags[*]").matches).toEqual([
      "core",
      "v2",
      "edge",
    ]);
    expect(evaluateJsonPath(SAMPLE, "$..token").matches).toEqual(["jwt-123", "jwt-deep"]);
  });

  it("handles missing paths and syntax errors cleanly", () => {
    const miss = evaluateJsonPath(SAMPLE, "$.data.missing.field");
    expect(miss.ok).toBe(true);
    expect(miss.matches).toEqual([]);

    const bad = evaluateJsonPath(SAMPLE, "$.data.items[abc]");
    expect(bad.ok).toBe(false);
    expect(bad.error).toBeDefined();

    const unclosed = evaluateJsonPath(SAMPLE, "$['unclosed");
    expect(unclosed.ok).toBe(false);
  });

  it("suggests clean variable names from JSONPath expressions", () => {
    expect(suggestVarNameFromPath("$.data.items[*].id")).toBe("id");
    expect(suggestVarNameFromPath("$.data['access_token']")).toBe("access_token");
    expect(suggestVarNameFromPath("$[0]")).toBe("extracted_val");
  });

  it("enforces visit and match caps against adversarial chained recursive descent", () => {
    let tree: Record<string, unknown> = { a: 1 };
    for (let i = 0; i < 14; i++) {
      tree = { a: [tree, { a: tree }] };
    }
    const res = evaluateJsonPath(tree, "$..a..a..a..a");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("limit exceeded");
    expect(res.matches.length).toBeLessThanOrEqual(10_000);
  });
});
