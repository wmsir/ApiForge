import { describe, expect, it } from "vitest";
import type { EnvVariable, HttpRequestSpec, HttpResponseData } from "../types/api";
import { runRequestScript } from "../utils/scriptRunner";

const BASE_REQ: HttpRequestSpec = {
  id: "r1",
  name: "Get User",
  method: "GET",
  url: "{{baseUrl}}/v1/users",
  params: [],
  headers: [{ key: "Accept", value: "application/json", enabled: true }],
  auth: { type: "none" },
  body: { mode: "none" },
  assertions: [],
  extractors: [],
  timeoutMs: 15000,
  followRedirects: true,
};

const ENV_VARS: EnvVariable[] = [
  { key: "baseUrl", value: "https://api.example.com", secret: false, enabled: true },
  { key: "secretKey", value: "top-secret-token-xyz", secret: true, enabled: true },
];

const GLOBAL_VARS: EnvVariable[] = [
  { key: "orgId", value: "org-global-1", secret: false, enabled: true },
  { key: "baseUrl", value: "https://global.example.com", secret: false, enabled: true },
];

const SAMPLE_RESPONSE: HttpResponseData = {
  status: 200,
  statusText: "OK",
  durationMs: 42,
  sizeBytes: 98,
  contentType: "application/json",
  finalUrl: "https://api.example.com/v1/users",
  headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
  body: JSON.stringify({
    code: 0,
    user: { id: "u-101", role: "admin", tags: ["beta", "pro"] },
    items: [1, 2, 3],
  }),
  assertions: [],
  extractedVars: [],
};

describe("Pre-request & Post-response sandboxed script runner (pm.* / fox.*)", () => {
  it("runs pre-request script mutating headers, query params, env & globals and supports fox.* alias", () => {
    const out = runRequestScript({
      phase: "pre",
      script: `
        const trace = pm.variables.replaceIn("trace-{{$uuid}}");
        pm.request.headers.upsert("X-Trace-Id", trace);
        fox.request.query.upsert("org", fox.globals.get("orgId"));
        pm.environment.set("lastTrace", trace);
        pm.globals.set("globalFlag", "yes");
        console.log("resolved base:", pm.variables.get("baseUrl"), "secret:", pm.environment.get("secretKey"));
      `,
      request: BASE_REQ,
      envVars: ENV_VARS,
      globalVars: GLOBAL_VARS,
    });

    expect(out.error).toBeNull();
    const traceHeader = out.request.headers.find((h) => h.key === "X-Trace-Id");
    expect(traceHeader?.value).toMatch(/^trace-[0-9a-f-]{36}$/);
    expect(out.request.params.find((p) => p.key === "org")?.value).toBe("org-global-1");
    expect(out.envUpdates.find((u) => u.key === "lastTrace")?.value).toBe(traceHeader?.value);
    expect(out.globalUpdates).toEqual([{ key: "globalFlag", value: "yes" }]);
    // Active env overrides global for baseUrl, and secretKey is redacted from logs
    expect(out.logs[0]?.message).toContain("https://api.example.com");
    expect(out.logs[0]?.message).not.toContain("top-secret-token-xyz");
  });

  it("evaluates pm.test and pm.expect assertion chains including .not and pm.response helpers", () => {
    const out = runRequestScript({
      phase: "post",
      script: `
        pm.test("Status is 200 OK", () => {
          pm.response.to.have.status(200);
          pm.response.to.have.header("content-type");
          pm.response.to.have.jsonBody("user");
        });
        pm.test("User payload assertions", () => {
          const data = pm.response.json();
          pm.expect(data.code).to.equal(0);
          pm.expect(data.user.role).to.be.oneOf(["admin", "owner"]);
          pm.expect(data.user.tags).to.include("pro").and.have.lengthOf(2);
          pm.expect(data.items).to.have.lengthOf(3);
          pm.expect(pm.response.responseTime).to.be.below(500);
          pm.expect(data.user).to.have.property("id", "u-101");
          pm.expect(data.user.role).to.not.equal("guest");
          pm.environment.set("userId", data.user.id);
        });
        pm.test("Intentional failure", () => {
          pm.expect(pm.response.code).to.equal(201);
        });
      `,
      request: BASE_REQ,
      response: SAMPLE_RESPONSE,
      envVars: ENV_VARS,
      globalVars: GLOBAL_VARS,
    });

    expect(out.error).toBeNull();
    expect(out.tests).toHaveLength(3);
    expect(out.tests[0]).toEqual({ name: "Status is 200 OK", passed: true });
    expect(out.tests[1]).toEqual({ name: "User payload assertions", passed: true });
    expect(out.tests[2]?.passed).toBe(false);
    expect(out.tests[2]?.error).toContain("201");
    expect(out.envUpdates).toEqual([{ key: "userId", value: "u-101" }]);
  });

  it("isolates browser globals (window, fetch, localStorage) and redacts secrets in runtime errors", () => {
    const out = runRequestScript({
      phase: "pre",
      script: `
        pm.test("Sandbox shadows globals", () => {
          pm.expect(window).to.be.undefined;
          pm.expect(fetch).to.be.undefined;
          pm.expect(localStorage).to.be.undefined;
        });
        throw new Error("leaked " + pm.environment.get("secretKey"));
      `,
      request: BASE_REQ,
      envVars: ENV_VARS,
      globalVars: GLOBAL_VARS,
    });

    expect(out.tests[0]?.passed).toBe(true);
    expect(out.error).toBeTruthy();
    expect(out.error).not.toContain("top-secret-token-xyz");
  });
});
