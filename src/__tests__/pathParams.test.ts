import { describe, expect, it } from "vitest";
import type { EnvVariable, HttpRequestSpec } from "../types/api";
import { generateCodeSnippet } from "../utils/codeGenerator";
import { buildCurlClient, parseCurlClient } from "../utils/curl";
import { MAX_AUTO_FORMAT_CHARS, parseAndFormatJson } from "../utils/format";
import { interpolatePreviewUrl, redactSecrets, SECRET_MASK } from "../utils/interpolation";
import {
  applyPathParams,
  applyPathParamsPreview,
  extractPathParamNames,
  formatBulkKeyValue,
  parseBulkKeyValue,
  syncPathParams,
} from "../utils/pathParams";

describe("Path params detection, syncing, substitution, and bulk key-value editing", () => {
  const vars: EnvVariable[] = [
    { key: "baseUrl", value: "https://api.example.com:8443", secret: false, enabled: true },
    { key: "secretTenant", value: "tenant-xyz-99", secret: true, enabled: true },
  ];

  it("extracts :param and {param} from URL path while ignoring {{envVar}} and port numbers", () => {
    expect(
      extractPathParamNames("http://127.0.0.1:8080/api/v1/users/:userId/orders/{order_id}?q=:skip#h")
    ).toEqual(["userId", "order_id"]);

    expect(extractPathParamNames("{{baseUrl}}/v1/{{version}}/items/:id/{slug}")).toEqual([
      "id",
      "slug",
    ]);

    expect(extractPathParamNames("http://localhost:3000")).toEqual([]);
    expect(extractPathParamNames("https://api.example.com:443/health")).toEqual([]);
    expect(extractPathParamNames("/orgs/:org/repos/:org/{repo}")).toEqual(["org", "repo"]);
  });

  it("syncs path params preserving existing values, adding new keys, and dropping stale keys", () => {
    const synced = syncPathParams("/users/:id/posts/{postId}", [
      { key: "id", value: "42", enabled: true },
      { key: "stale", value: "old", enabled: true },
    ]);
    expect(synced).toEqual([
      { key: "id", value: "42", enabled: true },
      { key: "postId", value: "", enabled: true },
    ]);
  });

  it("substitutes path params in preview, curl, and code generator without touching ports or env placeholders", () => {
    const preview = applyPathParamsPreview(
      "{{baseUrl}}/tenants/:tenant/items/{id}",
      [
        { key: "tenant", value: "{{secretTenant}}", enabled: true },
        { key: "id", value: "a/b", enabled: true },
      ],
      vars
    );
    expect(preview).toBe(`https://api.example.com:8443/tenants/${SECRET_MASK}/items/a%2Fb`);
    expect(preview).not.toContain("tenant-xyz-99");

    const fullPreview = interpolatePreviewUrl(
      "{{baseUrl}}/users/:id",
      [{ key: "verbose", value: "1", enabled: true }],
      vars,
      [{ key: "id", value: "99", enabled: true }]
    );
    expect(fullPreview).toBe("https://api.example.com:8443/users/99?verbose=1");

    expect(
      applyPathParams("http://127.0.0.1:9099/v1/{{envVar}}/:id", [
        { key: "id", value: "7", enabled: true },
      ])
    ).toBe("http://127.0.0.1:9099/v1/{{envVar}}/7");
  });

  it("parses and formats Postman/Apifox style bulk key-value text", () => {
    const parsed = parseBulkKeyValue(
      [
        "Accept: application/json",
        "# X-Disabled: off",
        "callback=https://example.com/cb?a=1",
        "  ",
        "#inactive=foo",
      ].join("\n")
    );
    expect(parsed).toEqual([
      { key: "Accept", value: "application/json", enabled: true },
      { key: "X-Disabled", value: "off", enabled: false },
      { key: "callback", value: "https://example.com/cb?a=1", enabled: true },
      { key: "inactive", value: "foo", enabled: false },
    ]);

    expect(formatBulkKeyValue(parsed)).toBe(
      [
        "Accept: application/json",
        "# X-Disabled: off",
        "callback: https://example.com/cb?a=1",
        "# inactive: foo",
      ].join("\n")
    );
  });

  it("handles multipart form-data and pathParams in cURL and code generator", () => {
    const parsedCurl = parseCurlClient(
      `curl -k -X POST 'https://api.example.com/upload/:bucket' -F 'title=hello' -F 'file=@/tmp/a.png;type=image/png'`
    );
    expect(parsedCurl.verifyTls).toBe(false);
    expect(parsedCurl.pathParams).toEqual([{ key: "bucket", value: "", enabled: true }]);
    expect(parsedCurl.body).toEqual({
      mode: "multipart",
      fields: [
        { key: "title", value: "hello", fieldType: "text", contentType: "", enabled: true },
        { key: "file", value: "/tmp/a.png", fieldType: "file", contentType: "image/png", enabled: true },
      ],
    });

    const req: HttpRequestSpec = {
      ...parsedCurl,
      pathParams: [{ key: "bucket", value: "avatars", enabled: true }],
    };
    const curlOut = buildCurlClient(req, [], true);
    expect(curlOut).toContain("-k");
    expect(curlOut).toContain("https://api.example.com/upload/avatars");
    expect(curlOut).toContain("-F 'title=hello'");
    expect(curlOut).toContain("-F 'file=@/tmp/a.png;type=image/png'");

    expect(generateCodeSnippet(req, [], "javascript-fetch")).toContain("new FormData()");
    expect(generateCodeSnippet(req, [], "python-requests")).toContain("files = {");
    expect(generateCodeSnippet(req, [], "go-http")).toContain("multipart.NewWriter");
    expect(generateCodeSnippet(req, [], "rust-reqwest")).toContain("reqwest::multipart::Form::new()");
  });

  it("preserves {param} on concrete URLs, encodes query + apiKey in cURL, masks hardcoded auth, escapes PowerShell '@, sorts secrets longest-first, and guards large JSON", () => {
    const braceCurl = parseCurlClient("curl 'https://api.example.com/v1/users/{userId}?q=a%20b'");
    expect(braceCurl.url).toBe("https://api.example.com/v1/users/{userId}");
    expect(braceCurl.pathParams).toEqual([{ key: "userId", value: "", enabled: true }]);

    const queryKeyReq: HttpRequestSpec = {
      ...braceCurl,
      pathParams: [{ key: "userId", value: "42", enabled: true }],
      params: [{ key: "q", value: "hello world", enabled: true }],
      auth: { type: "api_key", key: "api_key", value: "hardcoded-key-999", in_location: "query" },
    };
    const curlWithKey = buildCurlClient(queryKeyReq, [], false);
    expect(curlWithKey).toContain("https://api.example.com/v1/users/42?q=hello%20world&api_key=hardcoded-key-999");

    // Mask hardcoded auth across Bearer, Basic, and ApiKey (header & query)
    const maskedApiKey = generateCodeSnippet(queryKeyReq, [], "curl", { maskSecrets: true });
    expect(maskedApiKey).toContain("api_key=<REDACTED>");
    expect(maskedApiKey).not.toContain("hardcoded-key-999");

    const hardcodedBearer: HttpRequestSpec = {
      ...braceCurl,
      auth: { type: "bearer", token: "raw-jwt-not-in-env" },
    };
    const bearerOut = generateCodeSnippet(hardcodedBearer, [], "javascript-fetch", { maskSecrets: true });
    expect(bearerOut).toContain("Bearer <REDACTED>");
    expect(bearerOut).not.toContain("raw-jwt-not-in-env");

    const hardcodedBasic: HttpRequestSpec = {
      ...braceCurl,
      auth: { type: "basic", username: "alice", password: "raw-password-123" },
    };
    const basicCurl = generateCodeSnippet(hardcodedBasic, [], "curl", { maskSecrets: true });
    expect(basicCurl).toContain("-u 'alice:<REDACTED>'");
    expect(basicCurl).not.toContain("raw-password-123");

    // PowerShell body containing `'@` must not break here-string
    const psBodyReq: HttpRequestSpec = {
      ...braceCurl,
      method: "POST",
      auth: { type: "none" },
      body: { mode: "raw", content: "line1\n'@\nWrite-Host pwned", content_type: "text/plain" },
    };
    const psOut = generateCodeSnippet(psBodyReq, [], "powershell", { maskSecrets: true });
    expect(psOut).not.toContain("@'\n");
    expect(psOut).toContain("''@");

    // Longest-first secret redaction
    const redacted = redactSecrets("token=abc123456", [
      { key: "short", value: "abc", secret: true, enabled: true },
      { key: "long", value: "abc123456", secret: true, enabled: true },
    ]);
    expect(redacted).toBe(`token=${SECRET_MASK}`);

    // Large JSON guard
    const bigJson = `{"a":"${"x".repeat(64)}"}`;
    const skipped = parseAndFormatJson(bigJson, 10);
    expect(skipped.isJson).toBe(false);
    expect(skipped.formatted).toBe(bigJson);
    expect(MAX_AUTO_FORMAT_CHARS).toBe(2 * 1024 * 1024);
  });
});
