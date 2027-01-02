import { describe, expect, it } from "vitest";
import type { EnvironmentsFile, ProxyTrafficEntry } from "../types/api";
import type { CollectionRunReport } from "../types/runner";
import type { CodeEditorLanguage, DnsHostRule, SyntaxToken } from "../types/v090";
import {
  applyTunRoutes, decodeCapturedGrpcBody, getTunRouteStatus, listDnsHostRules,
  resolveDnsHostPreview, rollbackTunRoutes, saveDnsHostRules, syncCookiesFromProxyTraffic,
} from "../services/v090Bridge";
import {
  ENV_MATRIX_GLOBALS_ID, applyEnvMatrixToEnvs, buildEnvMatrix, createEmptyEnvMatrixRow,
} from "../utils/envMatrixModel";
import { generateHtmlTestReport } from "../utils/htmlReportExport";
import { findMatchingBracket, tokenizeCodeLine, validateJsonSyntax } from "../utils/syntaxHighlight";

const joinTokens = (tokens: SyntaxToken[]): string => tokens.map((t) => t.text).join("");

function makeSampleReport(): CollectionRunReport {
  return {
    runId: "run-090-1", collectionId: "col-orders", collectionName: "Orders API <Smoke>",
    cancelled: false, totalSteps: 2, executedSteps: 2, passedSteps: 1, failedSteps: 1,
    totalAssertions: 3, passedAssertions: 2, totalDurationMs: 1450,
    steps: [
      {
        stepIndex: 0, requestId: "req-1", requestName: "List Orders", method: "GET",
        resolvedUrl: "https://api.example.com/v1/orders?limit=10", status: 200, statusText: "OK",
        durationMs: 250, sizeBytes: 512, passed: true, error: null, extractedVars: [],
        assertions: [{ ruleId: "a1", kind: "status_equals", target: "status", expected: "200", actual: "200", passed: true }],
        responsePreview: '{"items":[{"id":1}]}',
      },
      {
        stepIndex: 1, requestId: "req-2", requestName: 'Create <script>alert("x")</script>', method: "POST",
        resolvedUrl: "https://api.example.com/v1/orders?q=<img src=x>", status: 500, statusText: "Internal Server Error",
        durationMs: 1200, sizeBytes: 128, passed: false, error: 'Upstream <b>failed</b> "timeout"', extractedVars: [],
        assertions: [
          { ruleId: "a2", kind: "status_equals", target: "status", expected: "201", actual: "500", passed: false },
          { ruleId: "a3", kind: "duration_lt", target: "duration", expected: "5000", actual: "1200", passed: true },
        ],
        responsePreview: "<script>evil()</script>",
      },
    ],
    finalVars: [], markdownReport: "", junitXml: "",
  };
}

describe("v0.9.0 syntaxHighlight", () => {
  it("tokenizes all 7 languages losslessly with expected token kinds and template vars", () => {
    const samples: Array<{ lang: CodeEditorLanguage; line: string; expectedKinds: SyntaxToken["kind"][] }> = [
      {
        lang: "json",
        line: '{"token": "Bearer {{jwt}}", "count": -42.5, "ok": true, "meta": null}',
        expectedKinds: ["key", "string", "templateVar", "number", "boolean", "null", "punctuation"],
      },
      {
        lang: "javascript",
        line: "const ok = resp.status === 200 && val !== undefined; // {{note}}",
        expectedKinds: ["keyword", "operator", "number", "null", "comment"],
      },
      {
        lang: "sql",
        line: "SELECT id, name FROM users WHERE active = TRUE AND env = '{{env}}' -- check",
        expectedKinds: ["keyword", "boolean", "string", "templateVar", "comment"],
      },
      {
        lang: "graphql",
        line: "query GetUser($id: ID!) @live { user(id: $id) { name } } # gql",
        expectedKinds: ["keyword", "key", "attr", "punctuation", "comment"],
      },
      {
        lang: "xml",
        line: '<order id="{{oid}}" active="true">Hello {{user}}</order><!-- done -->',
        expectedKinds: ["tag", "attr", "operator", "string", "templateVar", "comment"],
      },
      {
        lang: "yaml",
        line: '  api_url: "https://{{host}}/v1" # primary',
        expectedKinds: ["key", "punctuation", "string", "templateVar", "comment"],
      },
      {
        lang: "plain",
        line: "Hello <script> {{world}}",
        expectedKinds: ["plain", "templateVar"],
      },
    ];

    for (const sample of samples) {
      const tokens = tokenizeCodeLine(sample.line, sample.lang);
      expect(joinTokens(tokens)).toBe(sample.line);
      const kinds = new Set(tokens.map((t) => t.kind));
      for (const expected of sample.expectedKinds) expect(kinds.has(expected)).toBe(true);
    }
    expect(tokenizeCodeLine("", "json")).toEqual([]);
    expect(tokenizeCodeLine("retries: 3", "yaml").some((t) => t.kind === "number")).toBe(true);
    expect(tokenizeCodeLine("enabled: true", "yaml").some((t) => t.kind === "boolean")).toBe(true);
    expect(tokenizeCodeLine("empty: null", "yaml").some((t) => t.kind === "null")).toBe(true);
  });

  it("finds matching brackets while skipping quoted strings and escaped quotes", () => {
    const src = '{"a": "ignored } \\"}", "arr": [1, (2 + 3)]}';
    expect(findMatchingBracket(src, 0)).toEqual({ open: 0, close: src.length - 1 });
    expect(findMatchingBracket(src, src.length)).toEqual({ open: 0, close: src.length - 1 });
    const openArr = src.indexOf("[");
    const closeArr = src.indexOf("]");
    expect(findMatchingBracket(src, openArr)).toEqual({ open: openArr, close: closeArr });
    expect(findMatchingBracket(src, openArr + 1)).toEqual({ open: openArr, close: closeArr });
    expect(findMatchingBracket(src, closeArr)).toEqual({ open: openArr, close: closeArr });
    expect(findMatchingBracket(src, closeArr + 1)).toEqual({ open: 0, close: src.length - 1 });
    expect(findMatchingBracket(src, src.indexOf("ignored"))).toBeNull();
    expect(findMatchingBracket("{ unmatched", 0)).toBeNull();
  });

  it("validates JSON syntax and reports 1-based line numbers for errors", () => {
    expect(validateJsonSyntax("")).toEqual({ valid: true });
    expect(validateJsonSyntax('{"ok": true, "n": [1, 2]}')).toEqual({ valid: true });
    const res = validateJsonSyntax('{\n  "a": 1,\n  "b": [1, 2,]\n}');
    expect(res.valid).toBe(false);
    expect(res.error).toBeTruthy();
    expect(res.line).toBeGreaterThanOrEqual(1);
    expect(res.line).toBeLessThanOrEqual(4);
  });
});

describe("v0.9.0 htmlReportExport", () => {
  const forbiddenRe = /\b(?:Rust|Tauri|React|CodeMirror|Monaco|WebView2|GitHub\s+Actions|Flutter|Electron|ArkTS)\b/i;

  it("renders KPIs, inline SVG charts, assertions, escapes XSS, and uses zero CDNs or tech copy", () => {
    const html = generateHtmlTestReport(makeSampleReport(), {
      theme: "light", environmentName: "Staging <EU>", generatedAtIso: "2027-01-02T05:00:00.000Z",
    });

    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain('data-theme="light"');
    expect(html).toContain("50.0%");
    expect(html).toContain("1.45 s");
    expect(html).toContain("2/3 (67%)");
    expect(html).toContain("<svg");
    expect(html).toContain("Orders API &lt;Smoke&gt;");
    expect(html).toContain("Staging &lt;EU&gt;");
    expect(html).not.toContain('<script>alert("x")</script>');
    expect(html).not.toContain("<script>evil()</script>");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("Upstream &lt;b&gt;failed&lt;/b&gt; &quot;timeout&quot;");
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);
    expect(forbiddenRe.test(html)).toBe(false);
  });

  it("handles empty 0-step reports cleanly without NaN", () => {
    const empty: CollectionRunReport = {
      ...makeSampleReport(),
      totalSteps: 0, executedSteps: 0, passedSteps: 0, failedSteps: 0,
      totalAssertions: 0, passedAssertions: 0, totalDurationMs: 0, steps: [],
    };
    const html = generateHtmlTestReport(empty);
    expect(html).toContain("0.0%");
    expect(html).not.toContain("NaN");
    expect(html).toContain("No steps were recorded");
  });
});

describe("v0.9.0 envMatrixModel", () => {
  const baseEnvs: EnvironmentsFile = {
    activeId: "dev",
    globals: [
      { key: "APP_NAME", value: "ApiForge", secret: false, enabled: true },
      { key: "SHARED_KEY", value: "global-k", secret: true, enabled: true },
    ],
    profiles: [
      {
        id: "dev", name: "Dev",
        variables: [
          { key: "BASE_URL", value: "https://dev.api", secret: false, enabled: true },
          { key: "DEV_ONLY", value: "local-1", secret: false, enabled: true },
          { key: "SAME_VAL", value: "v1", secret: false, enabled: true },
        ],
      },
      {
        id: "prod", name: "Prod",
        variables: [
          { key: "BASE_URL", value: "https://prod.api", secret: false, enabled: true },
          { key: "SAME_VAL", value: "v1", secret: false, enabled: true },
          { key: "SHARED_KEY", value: "prod-k", secret: false, enabled: true },
        ],
      },
    ],
  };

  it("unifies globals and profiles and computes hasMissing, hasDiff, and secret union", () => {
    const byKey = new Map(buildEnvMatrix(baseEnvs).map((r) => [r.key, r]));
    expect(byKey.get("APP_NAME")).toMatchObject({
      secret: false, hasMissing: false, hasDiff: false,
      globalCell: { envId: ENV_MATRIX_GLOBALS_ID, value: "ApiForge", present: true },
    });
    expect(byKey.get("SHARED_KEY")).toMatchObject({ secret: true, hasMissing: false, hasDiff: true });
    expect(byKey.get("BASE_URL")).toMatchObject({ hasMissing: false, hasDiff: true });
    expect(byKey.get("DEV_ONLY")).toMatchObject({ hasMissing: true, hasDiff: false });
    expect(byKey.get("SAME_VAL")).toMatchObject({ hasMissing: false, hasDiff: false });
  });

  it("applies matrix edits immutably back into EnvironmentsFile", () => {
    const snapshot = structuredClone(baseEnvs);
    const rows = buildEnvMatrix(baseEnvs);
    const devOnly = rows.find((r) => r.key === "DEV_ONLY")!;
    devOnly.cells.prod = { envId: "prod", value: "prod-1", enabled: true, present: true };
    const added = createEmptyEnvMatrixRow("NEW_TOKEN", baseEnvs, true);
    added.cells.dev = { envId: "dev", value: "tok-dev", enabled: true, present: true };

    const next = applyEnvMatrixToEnvs(baseEnvs, [...rows.filter((r) => r.key !== "SAME_VAL"), added]);
    expect(baseEnvs).toEqual(snapshot);
    expect(next.activeId).toBe("dev");
    expect(next.globals?.map((v) => v.key)).toEqual(["APP_NAME", "SHARED_KEY"]);
    const prodVars = next.profiles.find((p) => p.id === "prod")!.variables;
    expect(prodVars.find((v) => v.key === "DEV_ONLY")?.value).toBe("prod-1");
    expect(prodVars.find((v) => v.key === "SAME_VAL")).toBeUndefined();
    expect(prodVars.find((v) => v.key === "SHARED_KEY")?.secret).toBe(true);
    const devVars = next.profiles.find((p) => p.id === "dev")!.variables;
    expect(devVars.find((v) => v.key === "NEW_TOKEN")).toEqual({
      key: "NEW_TOKEN", value: "tok-dev", secret: true, enabled: true,
    });
  });
});

describe("v0.9.0 v090Bridge preview fallbacks", () => {
  it("manages DNS host rules and resolves wildcard and port overrides", async () => {
    const rules: DnsHostRule[] = [
      { id: "r1", pattern: "*.api.prod.com", targetIp: "127.0.0.1", portOverride: 8443, enabled: true, comment: "local" },
      { id: "r2", pattern: "disabled.example.com", targetIp: "10.0.0.9", portOverride: null, enabled: false, comment: "" },
    ];
    expect(await saveDnsHostRules(rules)).toHaveLength(2);
    expect((await listDnsHostRules())[0]?.pattern).toBe("*.api.prod.com");
    expect(await resolveDnsHostPreview("orders.api.prod.com", 443)).toMatchObject({
      matched: true, resolvedIp: "127.0.0.1", resolvedPort: 8443, matchedRuleId: "r1",
    });
    expect(await resolveDnsHostPreview("disabled.example.com", 443)).toMatchObject({
      matched: false, resolvedIp: null, resolvedPort: 443,
    });
  });

  it("decodes captured gRPC LPM frames and remaps .proto field names", async () => {
    const raw = new Uint8Array([0, 0, 0, 0, 6, 0x0a, 0x02, 0x68, 0x69, 0x10, 0x2a]);
    const decoded = await decodeCapturedGrpcBody({
      bodyBase64: btoa(String.fromCharCode(...raw)),
      protoSource: "message HelloReply { string greeting = 1; int32 code = 2; }",
      messageType: "HelloReply",
    });
    expect(decoded.ok).toBe(true);
    expect(decoded.compressed).toBe(false);
    expect(decoded.frameCount).toBe(1);
    expect(decoded.decodedMessages).toEqual([{ greeting: "hi", code: 42 }]);
    expect(decoded.prettyJson).toContain('"greeting": "hi"');
    expect((await decodeCapturedGrpcBody({ bodyBase64: "!!!not-base64!!!" })).ok).toBe(false);
  });

  it("syncs deduplicated cookies from proxy Set-Cookie and Cookie headers", async () => {
    const entries: ProxyTrafficEntry[] = [{
      id: "t1", timestampMs: 1000, method: "POST", url: "https://api.example.com/login",
      status: 200, durationMs: 20, sizeBytes: 10, host: "api.example.com",
      requestHeaders: [{ key: "Cookie", value: "theme=dark; sid=old", enabled: true }],
      responseHeaders: [{ key: "Set-Cookie", value: "sid=fresh123; Path=/; HttpOnly; Secure; SameSite=Strict", enabled: true }],
      requestBodyPreview: "", responseBodyPreview: "",
    }];
    const res = await syncCookiesFromProxyTraffic(entries);
    expect(res).toMatchObject({ ok: true, scannedEntries: 1, extractedCount: 2 });
    expect(res.cookies.find((c) => c.name === "sid")).toMatchObject({
      value: "fresh123", httpOnly: true, secure: true, sameSite: "Strict",
    });
  });

  it("applies, inspects, and rolls back TUN route guard state", async () => {
    const dry = await applyTunRoutes({ listenPort: 9099, includeProcesses: ["curl"], dryRun: true });
    expect(dry.active).toBe(false);
    expect(dry.dryRun).toBe(true);
    expect(dry.appliedCommands.length).toBeGreaterThan(0);

    expect((await applyTunRoutes({ listenPort: 9099, includeProcesses: [], dryRun: false })).active).toBe(true);
    expect((await getTunRouteStatus()).active).toBe(true);
    expect((await rollbackTunRoutes()).active).toBe(false);
  });
});
