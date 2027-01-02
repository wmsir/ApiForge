import { describe, expect, it } from "vitest";
import type { CollectionFile, HttpRequestSpec, HttpResponseData, ProxyTrafficEntry } from "../types/api";
import type { ProxyHighlightRule, ProxyMapBundle } from "../types/v100";
import {
  inspectTlsCertificate, proxyGetMapRules, proxySaveMapRules, proxyTestMapRule,
} from "../services/v100Bridge";
import {
  exportCollectionToBrunoBundle, exportRequestToBruno, isBrunoText,
  parseBrunoToCollection, parseBrunoToRequest,
} from "../utils/brunoFormat";
import { applyGlobalReplacements, searchAcrossCollections } from "../utils/globalFindReplace";
import {
  DEFAULT_PROXY_PRESETS, computeResponseSizeBreakdown, deleteFilterPreset,
  loadFilterPresets, loadHighlightRules, loadProxyNotes, matchProxyHighlight,
  renderVisualizerHtml, saveFilterPreset, saveHighlightRules, saveProxyNote,
} from "../utils/proxyHighlightPresets";

function makeReq(overrides: Partial<HttpRequestSpec> = {}): HttpRequestSpec {
  return {
    id: "req-1", name: "Users / Get Profile", method: "POST",
    url: "https://staging.example.com/v1/users/:id",
    pathParams: [{ key: "id", value: "42", enabled: true }],
    params: [{ key: "env", value: "staging", enabled: true }],
    headers: [
      { key: "X-Host", value: "staging.example.com", enabled: true },
      { key: "Authorization", value: "Bearer real-secret-token", enabled: true },
    ],
    auth: { type: "bearer", token: "live-bearer-secret" },
    body: { mode: "json", content: '{"host":"staging.example.com","nested":{"ok":true}}' },
    assertions: [
      { id: "a1", kind: "status_equals", target: "status", expected: "200", enabled: true },
      { id: "a2", kind: "json_field_equals", target: "$.env", expected: "staging", enabled: true },
    ],
    timeoutMs: 15000, followRedirects: true,
    preRequestScript: 'console.log("staging pre");',
    postResponseScript: 'pm.expect("staging").to.include("staging");',
    ...overrides,
  };
}

function makeCollections(): CollectionFile[] {
  return [
    { id: "col-1", name: "Core API", fileName: "core.json", description: "", requests: [makeReq()] },
    {
      id: "col-2", name: "GraphQL & Forms", fileName: "gql.json", description: "",
      requests: [
        makeReq({
          id: "req-2", name: "Query Viewer", url: "https://api.prod.local/graphql", params: [], headers: [],
          auth: { type: "none" },
          body: { mode: "graphql", query: "query stagingCheck { viewer { id } }", variables: '{"env":"staging"}' },
          assertions: [], preRequestScript: "", postResponseScript: "",
        }),
        makeReq({
          id: "req-3", name: "Login Form", url: "https://auth.example.com/token", params: [], headers: [],
          auth: { type: "none" },
          body: { mode: "form", fields: [{ key: "scope_staging", value: "staging-read", enabled: true }] },
          assertions: [], preRequestScript: "", postResponseScript: "",
        }),
      ],
    },
  ];
}

describe("v1.0.0 v100Bridge preview fallbacks", () => {
  it("saves, loads, and tests Map Local and Map Remote rules with wildcard & query handling", async () => {
    const bundle: ProxyMapBundle = {
      mapLocal: [
        { id: "ml-off", name: "Off", enabled: false, urlPattern: "*api.example.com/*", method: "GET", localPath: "/off.json", statusCode: 500, contentType: null, headers: [] },
        { id: "ml-1", name: "Mock Users", enabled: true, urlPattern: "*api.example.com/v1/users*", method: "GET", localPath: "/mock/users.json", statusCode: 201, contentType: null, headers: [] },
      ],
      mapRemote: [
        { id: "mr-1", name: "Dev Proxy", enabled: true, sourcePattern: "https://prod.example.com/*", method: "ALL", targetScheme: "http", targetHost: "127.0.0.1", targetPort: 8080, targetPathPrefix: "/dev", preserveQuery: true },
        { id: "mr-2", name: "Strip Query", enabled: true, sourcePattern: "https://strip.example.com/*", method: "POST", targetScheme: "https", targetHost: "sandbox.internal", targetPort: null, targetPathPrefix: "", preserveQuery: false },
      ],
    };
    expect((await proxySaveMapRules(bundle)).mapLocal).toHaveLength(2);
    expect((await proxyGetMapRules()).mapRemote).toHaveLength(2);

    expect(await proxyTestMapRule("https://api.example.com/v1/users?page=2", "get")).toMatchObject({
      matched: true, kind: "map_local", ruleId: "ml-1", statusCode: 201,
      target: "/mock/users.json", contentType: "application/json; charset=utf-8",
    });
    expect((await proxyTestMapRule("https://api.example.com/v1/users", "POST")).matched).toBe(false);
    expect(await proxyTestMapRule("https://prod.example.com/orders/9?expand=1", "GET")).toMatchObject({
      matched: true, kind: "map_remote", ruleId: "mr-1", target: "http://127.0.0.1:8080/dev/orders/9?expand=1",
    });
    expect(await proxyTestMapRule("https://strip.example.com/submit?debug=1", "POST")).toMatchObject({
      matched: true, kind: "map_remote", ruleId: "mr-2", target: "https://sandbox.internal/submit",
    });
  });

  it("inspects TLS certificates in preview mode and validates missing host", async () => {
    const ok = await inspectTlsCertificate({ host: "https://api.fwpt.cn/v1", port: 443, sni: "edge.fwpt.cn" });
    expect(ok).toMatchObject({ ok: true, host: "api.fwpt.cn", port: 443, tlsVersion: "TLSv1.3", alpn: "h2", error: null });
    expect(ok.chain).toHaveLength(2);
    expect(ok.chain[0]?.sans).toContain("edge.fwpt.cn");
    expect(ok.chain[0]?.isCa).toBe(false);
    expect(ok.chain[1]?.isCa).toBe(true);

    const bad = await inspectTlsCertificate({ host: "   " });
    expect(bad.ok).toBe(false);
    expect(bad.error).toBeTruthy();
  });
});

describe("v1.0.0 brunoFormat", () => {
  const sampleBru = [
    "meta {", "  name: Create Order", "  type: http", "  seq: 2", "}", "",
    "post {", "  url: https://api.example.com/v1/orders/:org?region=eu", "  body: json", "  auth: bearer", "}", "",
    "params:query {", "  region: eu", "  ~dryRun: true", "}", "",
    "headers {", "  Accept: application/json", "  ~X-Debug: 1", "}", "",
    "auth:bearer {", "  token: {{apiToken}}", "}", "",
    "body:json {", "  {", '    "item": "pro",', '    "meta": { "seats": 5 }', "  }", "}", "",
    "script:pre-request {", '  if (Date.now() > 0) { console.log("pre"); }', "}", "",
    "script:post-response {", '  console.log("post");', "}", "",
    "tests {", '  test("ok", function() { expect(res.status).to.equal(201); });', "}", "",
    "assert {", "  res.status: eq 201", "  res.responseTime: lt 800", "  res.body.meta.seats: eq 5", "  ~res.headers.x-trace: isDefined", "}",
  ].join("\n");

  it("detects Bruno DSL cleanly and rejects JSON or cURL", () => {
    expect(isBrunoText(sampleBru)).toBe(true);
    expect(isBrunoText("=== FILE: a/b.bru ===\nget {\n  url: https://x.dev\n}")).toBe(true);
    expect(isBrunoText('{"meta": {"name": "not bruno"}}')).toBe(false);
    expect(isBrunoText("curl -X GET https://api.example.com")).toBe(false);
  });

  it("parses all Bruno blocks accurately and round-trips through exportRequestToBruno", () => {
    const req = parseBrunoToRequest(sampleBru);
    expect(req.name).toBe("Create Order");
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://api.example.com/v1/orders/:org");
    expect(req.pathParams).toEqual([{ key: "org", value: "", enabled: true }]);
    expect(req.params).toEqual([{ key: "region", value: "eu", enabled: true }, { key: "dryRun", value: "true", enabled: false }]);
    expect(req.headers).toEqual([{ key: "Accept", value: "application/json", enabled: true }, { key: "X-Debug", value: "1", enabled: false }]);
    expect(req.auth).toEqual({ type: "bearer", token: "{{apiToken}}" });
    expect(req.body).toEqual({ mode: "json", content: '{\n  "item": "pro",\n  "meta": { "seats": 5 }\n}' });
    expect(req.preRequestScript).toContain('console.log("pre")');
    expect(req.postResponseScript).toContain("expect(res.status)");
    expect(req.assertions).toHaveLength(4);
    expect(req.assertions[0]).toMatchObject({ kind: "status_equals", target: "status", expected: "201", enabled: true });
    expect(req.assertions[2]).toMatchObject({ kind: "json_field_equals", target: "$.meta.seats", expected: "5" });
    expect(req.assertions[3]).toMatchObject({ kind: "header_exists", target: "x-trace", enabled: false });

    const exported = exportRequestToBruno(req, 3);
    expect(exported).toContain("seq: 3");
    const reparsed = parseBrunoToRequest(exported);
    expect(reparsed.url).toBe(req.url);
    expect(reparsed.body).toEqual(req.body);
    expect(reparsed.auth).toEqual(req.auth);
    expect(reparsed.assertions.map((a) => [a.kind, a.target, a.expected, a.enabled]))
      .toEqual(req.assertions.map((a) => [a.kind, a.target, a.expected, a.enabled]));
  });

  it("parses text/xml/form/basic auth and multi-file bundles with secret masking", () => {
    const basicForm = parseBrunoToRequest("post {\n  url: https://x.dev/auth\n  body: formUrlEncoded\n  auth: basic\n}\nauth:basic {\n  username: admin\n  password: pw\n}\nbody:form-urlencoded {\n  grant: password\n}");
    expect(basicForm.auth).toEqual({ type: "basic", username: "admin", password: "pw" });
    expect(basicForm.body).toEqual({ mode: "form", fields: [{ key: "grant", value: "password", enabled: true }] });
    expect(parseBrunoToRequest("put {\n  url: https://x.dev/xml\n  body: xml\n}\nbody:xml {\n  <ping>ok</ping>\n}").body)
      .toEqual({ mode: "raw", content: "<ping>ok</ping>", content_type: "application/xml" });
    expect(parseBrunoToRequest("post {\n  url: https://x.dev/txt\n  body: text\n}\nbody:text {\n  hello\n}").body)
      .toEqual({ mode: "raw", content: "hello", content_type: "text/plain" });

    const col: CollectionFile = { id: "c1", name: "Demo", fileName: "demo.json", description: "", requests: [makeReq()] };
    const masked = exportCollectionToBrunoBundle(col, true);
    expect(masked).toContain("=== FILE: Users/Get Profile.bru ===");
    expect(masked).toContain("token: [REDACTED]");
    expect(masked).toContain("Authorization: [REDACTED]");
    expect(masked).not.toContain("live-bearer-secret");
    expect(exportCollectionToBrunoBundle(col, false)).toContain("live-bearer-secret");

    const imported = parseBrunoToCollection(
      `=== FILE: bruno.json ===\n{"name":"Payments"}\n=== FILE: Orders/Create.bru ===\n${sampleBru}\n=== FILE: Health.bru ===\nmeta {\n  name: Ping\n  seq: 1\n}\nget {\n  url: https://api.example.com/health\n}`
    );
    expect(imported.name).toBe("Payments");
    expect(imported.requests.map((r) => r.name)).toEqual(["Ping", "Orders / Create Order"]);
  });
});

describe("v1.0.0 globalFindReplace", () => {
  it("searches all 6 scopes, honors case/regex flags, and applies selective immutable replacements", () => {
    const cols = makeCollections();
    const snapshot = structuredClone(cols);
    const allMatches = searchAcrossCollections(cols, { query: "staging" });
    expect(new Set(allMatches.map((m) => m.scope))).toEqual(new Set(["url", "headers", "params", "body", "scripts", "assertions"]));
    expect(searchAcrossCollections(cols, { query: "STAGING", caseSensitive: true })).toHaveLength(0);
    expect(searchAcrossCollections(cols, { query: "[invalid-regex", useRegex: true })).toEqual([]);

    const selected = new Set(allMatches.filter((m) => m.collectionId === "col-1" && m.scope !== "scripts").map((m) => m.id));
    const res = applyGlobalReplacements(cols, allMatches, selected, "prod$1", { query: "staging" });
    expect(cols).toEqual(snapshot);
    expect(res.changedCollectionIds).toEqual(["col-1"]);
    expect(res.replacedOccurrences).toBeGreaterThanOrEqual(5);
    const u = res.updatedCollections[0]!.requests[0]!;
    expect(u.url).toBe("https://prod$1.example.com/v1/users/:id");
    expect(u.headers[0]?.value).toBe("prod$1.example.com");
    expect(u.params[0]?.value).toBe("prod$1");
    expect(u.body.mode === "json" ? u.body.content : "").toContain("prod$1.example.com");
    expect(u.assertions[1]?.expected).toBe("prod$1");
    expect(u.preRequestScript).toBe('console.log("staging pre");');

    const rMatches = searchAcrossCollections(cols, { query: "(staging)", useRegex: true, scopes: ["url"] });
    const rRes = applyGlobalReplacements(cols, rMatches, new Set(rMatches.map((m) => m.id)), "$1-v2", {
      query: "(staging)", useRegex: true, scopes: ["url"],
    });
    expect(rRes.updatedCollections[0]!.requests[0]!.url).toBe("https://staging-v2.example.com/v1/users/:id");
  });
});

describe("v1.0.0 proxyHighlightPresets, visualizer & response size breakdown", () => {
  const sampleEntry: ProxyTrafficEntry = {
    id: "px-1", timestampMs: 1000, method: "POST", url: "https://api.example.com/v1/checkout",
    status: 503, durationMs: 720, sizeBytes: 2048,
    requestHeaders: [], responseHeaders: [], requestBodyPreview: "", responseBodyPreview: "",
  };

  it("persists highlight rules, matches traffic entries, manages notes and presets", () => {
    expect(DEFAULT_PROXY_PRESETS.map((p) => p.name)).toEqual(["Errors 4xx/5xx", "Slow >500ms", "JSON APIs", "Large >100KB"]);
    const rules: ProxyHighlightRule[] = [
      { id: "h0", name: "Blank", enabled: true, color: "sky" },
      { id: "h1", name: "Disabled", enabled: false, color: "emerald", urlContains: "checkout" },
      { id: "h2", name: "Slow 5xx", enabled: true, color: "rose", urlContains: "checkout", method: "POST", statusMin: 500, statusMax: 599, minDurationMs: 500 },
    ];
    saveHighlightRules(rules);
    expect(loadHighlightRules()).toHaveLength(3);
    expect(matchProxyHighlight(sampleEntry, loadHighlightRules())?.id).toBe("h2");
    expect(matchProxyHighlight({ ...sampleEntry, durationMs: 120 }, rules)).toBeNull();

    expect(saveProxyNote("px-1", "Investigate upstream retry")).toEqual({ "px-1": "Investigate upstream retry" });
    expect(loadProxyNotes()["px-1"]).toBe("Investigate upstream retry");
    expect(saveProxyNote("px-1", "   ")["px-1"]).toBeUndefined();

    const afterAdd = saveFilterPreset({ id: "custom-pay", name: "Checkout POST", methodFilter: "POST", statusFilter: "ALL", typeFilter: "json" });
    expect(afterAdd.some((p) => p.id === "custom-pay" && p.builtIn === false)).toBe(true);
    expect(loadFilterPresets().length).toBe(DEFAULT_PROXY_PRESETS.length + 1);
    expect(deleteFilterPreset("preset-errors").some((p) => p.id === "preset-errors")).toBe(true);
    expect(deleteFilterPreset("custom-pay").some((p) => p.id === "custom-pay")).toBe(false);
  });

  it("renders XSS-safe dark visualizer HTML with nested each blocks and computes response size breakdown", () => {
    const html = renderVisualizerHtml(
      `<h1>{{title}}</h1><script>alert(1)</script><ul>{{#each items}}<li>{{@index}}: {{name}} ({{#each tags}}[{{this}}]{{/each}})</li>{{/each}}</ul><p>{{__proto__}}</p>`,
      {
        title: '<img src=x onerror="evil()">',
        items: [{ name: "Alpha & Beta", tags: ["<b>hot</b>", "v1"] }, { name: "Gamma", tags: ["ok"] }],
      }
    );
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;img src=x onerror=&quot;evil()&quot;&gt;");
    expect(html).toContain("<li>0: Alpha &amp; Beta ([&lt;b&gt;hot&lt;/b&gt;][v1])</li>");
    expect(html).toContain("<li>1: Gamma ([ok])</li>");
    expect(html).not.toMatch(/\b(?:Rust|Tauri|React|Electron|WebView2|GitHub\s+Actions)\b/i);

    const plainResp: HttpResponseData = {
      status: 200, statusText: "OK", durationMs: 40, sizeBytes: 1000,
      headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
      body: "x".repeat(1000), contentType: "application/json", finalUrl: "https://a.dev", assertions: [],
    };
    const plain = computeResponseSizeBreakdown(plainResp);
    expect(plain).toMatchObject({ contentEncoding: "identity", bodyBytes: 1000, savedPercent: 0 });
    expect(plain.estimatedWireBytes).toBe(plain.totalBytes);

    const gzipped = computeResponseSizeBreakdown({
      ...plainResp,
      headers: [...plainResp.headers, { key: "Content-Encoding", value: "gzip", enabled: true }, { key: "Content-Length", value: "300", enabled: true }],
    });
    expect(gzipped.contentEncoding).toBe("gzip");
    expect(gzipped.estimatedWireBytes).toBe(gzipped.headersBytes + 300);
    expect(gzipped.savedPercent).toBeGreaterThan(60);

    const brEst = computeResponseSizeBreakdown({ ...plainResp, headers: [{ key: "Content-Encoding", value: "br", enabled: true }] });
    expect(brEst.contentEncoding).toBe("br");
    expect(brEst.estimatedWireBytes).toBeLessThan(brEst.totalBytes);
    expect(brEst.savedPercent).toBeGreaterThan(60);
  });
});
