import { describe, expect, it } from "vitest";
import { buildCurlClient, parseCurlClient, tokenizeShell } from "../utils/curl";
import { SECRET_MASK } from "../utils/interpolation";

describe("cURL parser and builder", () => {
  it("tokenizes quotes and line continuations cleanly", () => {
    const tokens = tokenizeShell(`curl -X POST 'https://a.test/x' \\\n -H "X-Test: hello world"`);
    expect(tokens).toEqual(["curl", "-X", "POST", "https://a.test/x", "-H", "X-Test: hello world"]);
  });

  it("parses method, query params, bearer auth, and JSON body", () => {
    const req = parseCurlClient(
      `curl -X POST 'https://api.example.com/v1/items?limit=10&sort=asc' -H 'Authorization: Bearer live-tok-88' -H 'Content-Type: application/json' --data-raw '{"name":"prism"}'`
    );
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://api.example.com/v1/items");
    expect(req.params).toEqual([
      { key: "limit", value: "10", enabled: true },
      { key: "sort", value: "asc", enabled: true },
    ]);
    expect(req.auth).toEqual({ type: "bearer", token: "live-tok-88" });
    expect(req.body).toEqual({ mode: "json", content: '{"name":"prism"}' });
  });

  it("exports cURL with env interpolation and secret redaction", () => {
    const req = parseCurlClient(`curl -X POST '{{baseUrl}}/v1/chat' -H 'Authorization: Bearer {{apiToken}}' --data-raw '{"q":"hi"}'`);
    const vars = [
      { key: "baseUrl", value: "https://api.fwpt.cn", secret: false, enabled: true },
      { key: "apiToken", value: "sk-super-secret", secret: true, enabled: true },
    ];
    const masked = buildCurlClient(req, vars, true);
    expect(masked).toContain("https://api.fwpt.cn/v1/chat");
    expect(masked).not.toContain("sk-super-secret");
    expect(masked).toContain(SECRET_MASK);

    const unmasked = buildCurlClient(req, vars, false);
    expect(unmasked).toContain("sk-super-secret");
  });

  it("throws on unclosed quotes or empty command", () => {
    expect(() => parseCurlClient("")).toThrow();
    expect(() => parseCurlClient("curl 'https://broken.test")).toThrow();
  });

  it("parses -F / --form multipart fields, -k/--insecure, and URL pathParams", () => {
    const req = parseCurlClient(
      `curl --insecure 'https://api.example.com:8443/v1/orgs/:orgId/files/:fileId?dry=1' ` +
        `-F 'caption=hello world' --form 'doc=@/var/data/spec.pdf;type=application/pdf'`
    );
    expect(req.method).toBe("POST");
    expect(req.verifyTls).toBe(false);
    expect(req.url).toBe("https://api.example.com:8443/v1/orgs/:orgId/files/:fileId");
    expect(req.pathParams).toEqual([
      { key: "orgId", value: "", enabled: true },
      { key: "fileId", value: "", enabled: true },
    ]);
    expect(req.params).toEqual([{ key: "dry", value: "1", enabled: true }]);
    expect(req.body).toEqual({
      mode: "multipart",
      fields: [
        { key: "caption", value: "hello world", fieldType: "text", contentType: "", enabled: true },
        {
          key: "doc",
          value: "/var/data/spec.pdf",
          fieldType: "file",
          contentType: "application/pdf",
          enabled: true,
        },
      ],
    });

    const templated = parseCurlClient(`curl '{{baseUrl}}/v1/orgs/:orgId/files/{fileId}'`);
    expect(templated.pathParams).toEqual([
      { key: "orgId", value: "", enabled: true },
      { key: "fileId", value: "", enabled: true },
    ]);
  });

  it("exports multipart -F, pathParams substitution, -k flag, and secret masking in buildCurlClient", () => {
    const req = parseCurlClient(
      `curl -k -X POST '{{baseUrl}}/tenants/:tenant/upload/{slot}' -F 'note=ok' -F 'secret={{apiToken}}' -F 'avatar=@/tmp/a.png;type=image/png'`
    );
    req.pathParams = [
      { key: "tenant", value: "acme/cn", enabled: true },
      { key: "slot", value: "primary", enabled: false },
    ];
    if (req.body.mode === "multipart") {
      req.body.fields.push({
        key: "ignored",
        value: "disabled",
        fieldType: "text",
        contentType: "",
        enabled: false,
      });
    }
    const vars = [
      { key: "baseUrl", value: "https://api.fwpt.cn:8443", secret: false, enabled: true },
      { key: "apiToken", value: "sk-secret-form-99", secret: true, enabled: true },
    ];

    const masked = buildCurlClient(req, vars, true);
    expect(masked).toContain(" -k ");
    expect(masked).toContain("https://api.fwpt.cn:8443/tenants/acme%2Fcn/upload/{slot}");
    expect(masked).toContain("-F 'note=ok'");
    expect(masked).toContain(`-F 'secret=${SECRET_MASK}'`);
    expect(masked).toContain("-F 'avatar=@/tmp/a.png;type=image/png'");
    expect(masked).not.toContain("sk-secret-form-99");
    expect(masked).not.toContain("ignored=disabled");

    const unmasked = buildCurlClient(req, vars, false);
    expect(unmasked).toContain("-F 'secret=sk-secret-form-99'");
  });
});
