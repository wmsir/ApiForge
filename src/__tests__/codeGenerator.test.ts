import { describe, expect, it } from "vitest";
import type { EnvVariable, HttpRequestSpec } from "../types/api";
import { CODE_TARGETS, generateCodeSnippet, type CodeTarget } from "../utils/codeGenerator";
import { mergeGlobalsWithProfileVars } from "../utils/interpolation";

const ENV_VARS: EnvVariable[] = [
  { key: "baseUrl", value: "https://api.example.com", secret: false, enabled: true },
  { key: "apiToken", value: "sk-live-super-secret-999", secret: true, enabled: true },
  { key: "dbPass", value: "p@ssword-secret-42", secret: true, enabled: true },
  { key: "apiKeyVal", value: "ak-secret-777", secret: true, enabled: true },
];

const POST_JSON_REQ: HttpRequestSpec = {
  id: "r-post",
  name: "Create Order",
  method: "POST",
  url: "{{baseUrl}}/v1/orders",
  params: [{ key: "dryRun", value: "false", enabled: true }],
  headers: [{ key: "X-Trace", value: "trace-1", enabled: true }],
  auth: { type: "bearer", token: "{{apiToken}}" },
  body: { mode: "json", content: '{"sku":"PRO-1","qty":2}' },
  assertions: [],
  extractors: [],
  timeoutMs: 15000,
  followRedirects: true,
};

describe("Multi-language code snippet generator", () => {
  it("exposes all 13 target languages", () => {
    const ids: CodeTarget[] = CODE_TARGETS.map((t) => t.id);
    expect(ids).toEqual([
      "curl",
      "httpie",
      "powershell",
      "javascript-fetch",
      "typescript-axios",
      "python-requests",
      "go-http",
      "rust-reqwest",
      "java-httpclient",
      "php-curl",
      "csharp-httpclient",
      "dart-http",
      "swift-urlsession",
    ]);
  });

  it("generates idiomatic snippets for all 13 targets and masks secret vars by default", () => {
    const expectedMarkers: Record<CodeTarget, string> = {
      curl: "curl -X POST",
      httpie: "http \\\n  POST",
      powershell: "Invoke-RestMethod",
      "javascript-fetch": "await fetch(",
      "typescript-axios": "axios.request(",
      "python-requests": "requests.request(",
      "go-http": "http.NewRequest(",
      "rust-reqwest": "reqwest::Client::new()",
      "java-httpclient": "HttpClient.newHttpClient()",
      "php-curl": "curl_setopt_array($ch",
      "csharp-httpclient": "new HttpClient()",
      "dart-http": "import 'package:http/http.dart'",
      "swift-urlsession": "URLSession.shared.data(for: request)",
    };

    for (const [target, marker] of Object.entries(expectedMarkers) as [CodeTarget, string][]) {
      const masked = generateCodeSnippet(POST_JSON_REQ, ENV_VARS, target, { maskSecrets: true });
      expect(masked, `${target} marker`).toContain(marker);
      expect(masked, `${target} url`).toContain("https://api.example.com/v1/orders?dryRun=false");
      expect(masked, `${target} preserves placeholder`).toContain("{{apiToken}}");
      expect(masked, `${target} hides raw secret`).not.toContain("sk-live-super-secret-999");

      const unmasked = generateCodeSnippet(POST_JSON_REQ, ENV_VARS, target, { maskSecrets: false });
      expect(unmasked, `${target} unmasked`).toContain("sk-live-super-secret-999");
    }
  });

  it("handles Basic Auth, ApiKey query/header, FormUrlEncoded, Raw, and GraphQL bodies", () => {
    const basicReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      method: "GET",
      auth: { type: "basic", username: "admin", password: "{{dbPass}}" },
      body: { mode: "none" },
    };
    const jsMasked = generateCodeSnippet(basicReq, ENV_VARS, "javascript-fetch", {
      maskSecrets: true,
    });
    expect(jsMasked).toContain("Basic <REDACTED>");
    expect(jsMasked).not.toContain("p@ssword-secret-42");

    const curlMasked = generateCodeSnippet(basicReq, ENV_VARS, "curl", { maskSecrets: true });
    expect(curlMasked).toContain("-u 'admin:{{dbPass}}'");

    const apiKeyQueryReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      method: "GET",
      params: [],
      auth: { type: "api_key", key: "key", value: "{{apiKeyVal}}", in_location: "query" },
      body: { mode: "none" },
    };
    const pyMasked = generateCodeSnippet(apiKeyQueryReq, ENV_VARS, "python-requests", {
      maskSecrets: true,
    });
    expect(pyMasked).toContain("?key={{apiKeyVal}}");
    expect(pyMasked).not.toContain("ak-secret-777");

    const formReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      auth: { type: "none" },
      body: {
        mode: "form",
        fields: [
          { key: "grant_type", value: "client_credentials", enabled: true },
          { key: "scope", value: "read write", enabled: true },
        ],
      },
    };
    expect(generateCodeSnippet(formReq, ENV_VARS, "javascript-fetch")).toContain("URLSearchParams");
    expect(generateCodeSnippet(formReq, ENV_VARS, "rust-reqwest")).toContain(".form(&[");

    const gqlReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      auth: { type: "none" },
      body: {
        mode: "graphql",
        query: "query { viewer { id } }",
        variables: '{"limit":5}',
      },
    };
    const axiosGql = generateCodeSnippet(gqlReq, ENV_VARS, "typescript-axios");
    expect(axiosGql).toContain("query { viewer { id } }");
    expect(axiosGql).toContain('"limit": 5');

    const rawReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      auth: { type: "none" },
      body: { mode: "raw", content: "<ping/>", content_type: "application/xml" },
    };
    const javaRaw = generateCodeSnippet(rawReq, ENV_VARS, "java-httpclient");
    expect(javaRaw).toContain("application/xml");
    expect(javaRaw).toContain("<ping/>");
  });

  it("scrubs raw secret values even if pasted literally instead of using {{var}}", () => {
    const literalReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      auth: { type: "bearer", token: "sk-live-super-secret-999" },
    };
    const out = generateCodeSnippet(literalReq, ENV_VARS, "go-http", { maskSecrets: true });
    expect(out).not.toContain("sk-live-super-secret-999");
    expect(out).toContain("<REDACTED>");
  });

  it("substitutes pathParams across targets while preserving ports, encoding, and secret masks", () => {
    const pathReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      method: "GET",
      url: "https://api.example.com:8443/v1/orgs/:orgId/orders/{orderId}",
      pathParams: [
        { key: "orgId", value: "{{apiToken}}", enabled: true },
        { key: "orderId", value: "ord/42", enabled: true },
        { key: "unused", value: "ignored", enabled: false },
      ],
      params: [{ key: "expand", value: "items", enabled: true }],
      auth: { type: "none" },
      body: { mode: "none" },
    };

    const maskedCurl = generateCodeSnippet(pathReq, ENV_VARS, "curl", { maskSecrets: true });
    expect(maskedCurl).toContain(
      "https://api.example.com:8443/v1/orgs/{{apiToken}}/orders/ord%2F42?expand=items"
    );
    expect(maskedCurl).not.toContain("sk-live-super-secret-999");

    const unmaskedJs = generateCodeSnippet(pathReq, ENV_VARS, "javascript-fetch", {
      maskSecrets: false,
    });
    expect(unmaskedJs).toContain(
      "https://api.example.com:8443/v1/orgs/sk-live-super-secret-999/orders/ord%2F42?expand=items"
    );
  });

  it("generates multipart FormData / -F snippets across all 8 targets and respects verifyTls=false", () => {
    const mpReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      url: "{{baseUrl}}/v1/buckets/:bucket/upload",
      pathParams: [{ key: "bucket", value: "docs", enabled: true }],
      params: [],
      auth: { type: "none" },
      verifyTls: false,
      body: {
        mode: "multipart",
        fields: [
          { key: "title", value: "release-notes", fieldType: "text", contentType: "", enabled: true },
          { key: "token", value: "{{apiToken}}", fieldType: "text", contentType: "", enabled: true },
          { key: "skipMe", value: "off", fieldType: "text", contentType: "", enabled: false },
          {
            key: "attachment",
            value: "/tmp/logo.png",
            fieldType: "file",
            contentType: "image/png",
            enabled: true,
          },
        ],
      },
    };

    const curlOut = generateCodeSnippet(mpReq, ENV_VARS, "curl", { maskSecrets: true });
    expect(curlOut).toContain("curl -k -X POST 'https://api.example.com/v1/buckets/docs/upload'");
    expect(curlOut).toContain("-F 'title=release-notes'");
    expect(curlOut).toContain("-F 'token={{apiToken}}'");
    expect(curlOut).toContain("-F 'attachment=@/tmp/logo.png;type=image/png'");
    expect(curlOut).not.toContain("skipMe");
    expect(curlOut).not.toContain("sk-live-super-secret-999");

    const psOut = generateCodeSnippet(mpReq, ENV_VARS, "powershell", { maskSecrets: true });
    expect(psOut).toContain("$form = @{");
    expect(psOut).toContain("Get-Item -Path '/tmp/logo.png'");
    expect(psOut).toContain("-Form $form");

    const jsOut = generateCodeSnippet(mpReq, ENV_VARS, "javascript-fetch", { maskSecrets: true });
    expect(jsOut).toContain("const body = new FormData();");
    expect(jsOut).toContain('body.append("title", "release-notes");');
    expect(jsOut).toContain('body.append("attachment", new Blob([""]), "/tmp/logo.png");');
    expect(jsOut).not.toContain("sk-live-super-secret-999");

    const tsOut = generateCodeSnippet(mpReq, ENV_VARS, "typescript-axios", { maskSecrets: true });
    expect(tsOut).toContain("const formData = new FormData();");
    expect(tsOut).toContain('formData.append("attachment", new Blob([""]), "/tmp/logo.png");');
    expect(tsOut).toContain("data: formData,");

    const pyOut = generateCodeSnippet(mpReq, ENV_VARS, "python-requests", { maskSecrets: true });
    expect(pyOut).toContain('files = {');
    expect(pyOut).toContain('open("/tmp/logo.png", "rb")');
    expect(pyOut).toContain("data=payload, files=files");

    const goOut = generateCodeSnippet(mpReq, ENV_VARS, "go-http", { maskSecrets: true });
    expect(goOut).toContain("multipart.NewWriter(&body)");
    expect(goOut).toContain('w.CreateFormFile("attachment", "/tmp/logo.png")');
    expect(goOut).toContain("w.FormDataContentType()");

    const rustOut = generateCodeSnippet(mpReq, ENV_VARS, "rust-reqwest", { maskSecrets: true });
    expect(rustOut).toContain("reqwest::multipart::Form::new()");
    expect(rustOut).toContain('.file("attachment", "/tmp/logo.png").await?');

    const javaOut = generateCodeSnippet(mpReq, ENV_VARS, "java-httpclient", { maskSecrets: true });
    expect(javaOut).toContain("multipart/form-data; boundary=");
    expect(javaOut).toContain("<file:/tmp/logo.png>");

    const inheritedOut = generateCodeSnippet(
      { ...POST_JSON_REQ, auth: { type: "inherit" }, headers: [{ key: "x-trace", value: "override", enabled: true }] },
      ENV_VARS,
      "curl",
      {
        maskSecrets: true,
        collectionAuth: { type: "bearer", token: "{{apiToken}}" },
        collectionHeaders: [
          { key: "X-Trace", value: "base", enabled: true },
          { key: "X-Org", value: "fwpt", enabled: true },
        ],
      }
    );
    expect(inheritedOut).toContain("X-Org: fwpt");
    expect(inheritedOut).toContain("x-trace: override");
    expect(inheritedOut).not.toContain("X-Trace: base");
    expect(inheritedOut).toContain("Authorization: Bearer {{apiToken}}");

    const sigV4Req: HttpRequestSpec = {
      ...POST_JSON_REQ,
      auth: {
        type: "aws_sigv4",
        access_key: "AKIA_DEMO",
        secret_key: "{{apiToken}}",
        region: "ap-east-1",
        service: "s3",
        session_token: "sess-raw-secret",
      },
    };
    const sigV4Curl = generateCodeSnippet(sigV4Req, ENV_VARS, "curl", { maskSecrets: true });
    expect(sigV4Curl).toContain("--aws-sigv4 'aws:amz:ap-east-1:s3'");
    expect(sigV4Curl).toContain("--user 'AKIA_DEMO:{{apiToken}}'");
    expect(sigV4Curl).toContain("x-amz-security-token: <REDACTED>");
    expect(sigV4Curl).not.toContain("sess-raw-secret");
  });

  it("supports JWT Bearer auth codegen with secret masking and merges global vars beneath active env", () => {
    const jwtAuth = {
      type: "jwt_bearer" as const,
      secret: "{{apiToken}}",
      algorithm: "HS256" as const,
      payload: '{"sub":"user-1"}',
      header_prefix: "Bearer",
      in_location: "header" as const,
      query_param: "token",
    };
    const jwtHeaderReq: HttpRequestSpec = {
      ...POST_JSON_REQ,
      method: "GET",
      params: [],
      body: { mode: "none" },
      auth: jwtAuth,
    };
    const curlJwt = generateCodeSnippet(jwtHeaderReq, ENV_VARS, "curl", { maskSecrets: true });
    expect(curlJwt).toContain("Authorization: Bearer <JWT_SIGNED_AT_RUNTIME>");
    expect(curlJwt).not.toContain("sk-live-super-secret-999");

    const jwtQueryReq: HttpRequestSpec = {
      ...jwtHeaderReq,
      auth: { ...jwtAuth, in_location: "query", query_param: "jwt" },
    };
    const jsJwt = generateCodeSnippet(jwtQueryReq, ENV_VARS, "javascript-fetch", { maskSecrets: true });
    expect(jsJwt).toContain("jwt=%3CJWT_SIGNED_AT_RUNTIME%3E");

    const merged = mergeGlobalsWithProfileVars(
      [
        { key: "orgId", value: "global-org", secret: false, enabled: true },
        { key: "baseUrl", value: "https://global.invalid", secret: false, enabled: true },
      ],
      ENV_VARS
    );
    expect(merged.find((v) => v.key === "orgId")?.value).toBe("global-org");
    expect(merged.find((v) => v.key === "baseUrl")?.value).toBe("https://api.example.com");
  });
});
