import { describe, expect, it } from "vitest";
import type { CollectionRunReport, EnvVariable } from "../types/api";
import {
  aggregateIterationReports,
  mergeRowIntoEnvVars,
  parseRunnerDataset,
} from "../utils/runnerDataset";

describe("runnerDataset", () => {
  it("parses RFC 4180 CSV with quoted commas and escaped quotes", () => {
    const csv = 'userId,name,note\n101,"Alice, Dev","Uses ""ApiForge"""\n102,Bob,Plain\n';
    const ds = parseRunnerDataset(csv, "users.csv");
    expect(ds.format).toBe("csv");
    expect(ds.columns).toEqual(["userId", "name", "note"]);
    expect(ds.rows).toEqual([
      { userId: "101", name: "Alice, Dev", note: 'Uses "ApiForge"' },
      { userId: "102", name: "Bob", note: "Plain" },
    ]);
  });

  it("parses JSON array datasets and stringifies non-string values", () => {
    const raw = JSON.stringify([
      { id: 1, active: true, tag: "alpha" },
      { id: 2, active: false, tag: null },
    ]);
    const ds = parseRunnerDataset(raw, "cases.json");
    expect(ds.format).toBe("json");
    expect(ds.columns).toEqual(["id", "active", "tag"]);
    expect(ds.rows[0]).toEqual({ id: "1", active: "true", tag: "alpha" });
    expect(ds.rows[1]).toEqual({ id: "2", active: "false", tag: "" });
  });

  it("merges dataset rows into env vars while preserving secret flags and adding __iteration", () => {
    const base: EnvVariable[] = [
      { key: "baseUrl", value: "https://api.test", secret: false, enabled: true },
      { key: "apiToken", value: "old-secret", secret: true, enabled: true },
    ];
    const merged = mergeRowIntoEnvVars(base, { apiToken: "row-secret", userId: "42" }, 2);
    const byKey = new Map(merged.map((v) => [v.key, v]));
    expect(byKey.get("baseUrl")?.value).toBe("https://api.test");
    expect(byKey.get("apiToken")?.value).toBe("row-secret");
    expect(byKey.get("apiToken")?.secret).toBe(true);
    expect(byKey.get("userId")?.value).toBe("42");
    expect(byKey.get("__iteration")?.value).toBe("3");
  });

  it("aggregates multiple iteration reports with combined markdown and junit xml", () => {
    const makeReport = (passed: boolean): CollectionRunReport => ({
      runId: "r",
      collectionId: "c1",
      collectionName: "Orders",
      cancelled: false,
      totalSteps: 1,
      executedSteps: 1,
      passedSteps: passed ? 1 : 0,
      failedSteps: passed ? 0 : 1,
      totalAssertions: 1,
      passedAssertions: passed ? 1 : 0,
      totalDurationMs: 50,
      steps: [
        {
          stepIndex: 0,
          requestId: "req1",
          requestName: "Create Order",
          method: "POST",
          resolvedUrl: "https://api.test/orders",
          status: passed ? 201 : 500,
          statusText: passed ? "Created" : "Error",
          durationMs: 50,
          sizeBytes: 32,
          passed,
          error: passed ? null : "HTTP 500",
          assertions: [],
          extractedVars: [],
          responsePreview: "{}",
        },
      ],
      finalVars: [],
      markdownReport: "",
      junitXml: "",
    });
    const combined = aggregateIterationReports([makeReport(true), makeReport(false)]);
    expect(combined.totalSteps).toBe(2);
    expect(combined.passedSteps).toBe(1);
    expect(combined.failedSteps).toBe(1);
    expect(combined.steps[0]?.requestName).toBe("[#1] Create Order");
    expect(combined.steps[1]?.requestName).toBe("[#2] Create Order");
    expect(combined.markdownReport).toContain("**Iterations**: 2");
    expect(combined.junitXml).toContain('failures="1"');
  });
});
