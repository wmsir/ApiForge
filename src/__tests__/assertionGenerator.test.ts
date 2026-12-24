import { describe, expect, it } from "vitest";
import type { HttpResponseData } from "../types/api";
import { generateAssertionsFromResponse } from "../utils/assertionGenerator";

function sampleResponse(body: string, status = 200): HttpResponseData {
  return {
    status,
    statusText: "OK",
    durationMs: 42,
    sizeBytes: body.length,
    headers: [{ key: "content-type", value: "application/json", enabled: true }],
    body,
    contentType: "application/json",
    finalUrl: "https://api.test/users",
    assertions: [],
  };
}

describe("assertionGenerator", () => {
  it("infers status and top-level JSON field assertions without duplicating existing rules", () => {
    const resp = sampleResponse(
      JSON.stringify({ status: "ok", count: 3, active: true, meta: { page: 1 } }),
      201
    );
    const first = generateAssertionsFromResponse(resp, []);
    expect(first.some((r) => r.kind === "status_equals" && r.expected === "201")).toBe(true);
    expect(first.some((r) => r.kind === "json_field_equals" && r.target === "status" && r.expected === "ok")).toBe(true);
    expect(first.some((r) => r.kind === "json_field_equals" && r.target === "count" && r.expected === "3")).toBe(true);
    expect(first.some((r) => r.kind === "json_field_exists" && r.target === "meta")).toBe(true);

    // Re-running with existing rules produces zero duplicates.
    const second = generateAssertionsFromResponse(resp, first);
    expect(second).toHaveLength(0);
  });

  it("handles JSON arrays with json_array_length", () => {
    const rules = generateAssertionsFromResponse(sampleResponse("[1,2,3]"), []);
    expect(rules.some((r) => r.kind === "json_array_length" && r.expected === "3")).toBe(true);
  });
});
