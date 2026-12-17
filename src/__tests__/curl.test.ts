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
});
