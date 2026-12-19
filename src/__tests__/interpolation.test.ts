import { describe, expect, it } from "vitest";
import type { HttpRequestSpec } from "../types/api";
import {
  interpolatePreviewUrl,
  interpolateRequestSpec,
  interpolateTemplate,
  redactSecrets,
  SECRET_MASK,
} from "../utils/interpolation";

describe("Environment interpolation and secret masking", () => {
  const vars = [
    { key: "baseUrl", value: "http://127.0.0.1:9099", secret: false, enabled: true },
    { key: "apiKey", value: "key-live-777", secret: true, enabled: true },
    { key: "disabled", value: "skip-me", secret: false, enabled: false },
  ];

  it("interpolates enabled variables and preserves unknown or disabled ones", () => {
    expect(interpolateTemplate("{{ baseUrl }}/v1/{{unknown}}/{{disabled}}", vars)).toBe(
      "http://127.0.0.1:9099/v1/{{unknown}}/{{disabled}}"
    );
  });

  it("masks secret variable values in preview URLs and text", () => {
    const preview = interpolatePreviewUrl(
      "{{baseUrl}}/items",
      [{ key: "key", value: "{{apiKey}}", enabled: true }],
      vars
    );
    expect(preview).toContain("http://127.0.0.1:9099/items?key=");
    expect(preview).not.toContain("key-live-777");
    expect(preview).toContain(SECRET_MASK);

    expect(redactSecrets("Bearer key-live-777", vars)).toBe(`Bearer ${SECRET_MASK}`);
  });

  it("preserves secret placeholders when preserveSecretPlaceholders is enabled", () => {
    const out = interpolateTemplate("{{baseUrl}}?key={{apiKey}}", vars, {
      preserveSecretPlaceholders: true,
    });
    expect(out).toBe("http://127.0.0.1:9099?key={{apiKey}}");
  });

  it("evaluates all 9 dynamic built-in tokens freshly on every occurrence", () => {
    const u1 = interpolateTemplate("{{$uuid}}", []);
    const u2 = interpolateTemplate("{{$guid}}", []);
    expect(u1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(u2).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(u1).not.toBe(u2);

    const ts = Number(interpolateTemplate("{{$timestamp}}", []));
    const tsMs = Number(interpolateTemplate("{{$timestampMs}}", []));
    expect(ts).toBeGreaterThan(1_700_000_000);
    expect(tsMs).toBeGreaterThanOrEqual(ts * 1000);

    const iso = interpolateTemplate("{{$isoTimestamp}}", []);
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

    const rint = Number(interpolateTemplate("{{$randomInt}}", []));
    expect(rint).toBeGreaterThanOrEqual(1000);
    expect(rint).toBeLessThanOrEqual(999_999);

    const rstr = interpolateTemplate("{{$randomString}}", []);
    expect(rstr).toMatch(/^[a-zA-Z0-9]{12}$/);

    const rhex = interpolateTemplate("{{$randomHex}}", []);
    expect(rhex).toMatch(/^[0-9a-f]{16}$/);

    const email = interpolateTemplate("{{$randomEmail}}", []);
    expect(email).toMatch(/^user_[a-z0-9]{8}@example\.test$/);

    expect(interpolateTemplate("{{$notBuiltIn}}", [])).toBe("{{$notBuiltIn}}");
  });

  it("substitutes pathParams in interpolatePreviewUrl and redacts secret path values", () => {
    const preview = interpolatePreviewUrl(
      "{{baseUrl}}/orgs/:orgId/items/{itemId}",
      [{ key: "tag", value: "v1", enabled: true }],
      vars,
      [
        { key: "orgId", value: "{{apiKey}}", enabled: true },
        { key: "itemId", value: "a/b", enabled: true },
      ]
    );
    expect(preview).toBe(`http://127.0.0.1:9099/orgs/${SECRET_MASK}/items/a%2Fb?tag=v1`);
    expect(preview).not.toContain("key-live-777");
  });

  it("interpolates pathParams and multipart fields in interpolateRequestSpec with secret preservation and dynamic vars", () => {
    const spec: HttpRequestSpec = {
      id: "req-mp",
      name: "Upload",
      method: "POST",
      url: "{{baseUrl}}/v1/buckets/:bucket/objects/{trace}",
      pathParams: [
        { key: "bucket", value: "{{apiKey}}", enabled: true },
        { key: "trace", value: "{{$uuid}}", enabled: true },
      ],
      params: [],
      headers: [],
      auth: { type: "none" },
      body: {
        mode: "multipart",
        fields: [
          { key: "token", value: "{{apiKey}}", fieldType: "text", contentType: "", enabled: true },
          {
            key: "nonce",
            value: "{{$randomInt}}",
            fieldType: "text",
            contentType: "text/plain",
            enabled: true,
          },
          {
            key: "file",
            value: "/tmp/{{disabled}}.bin",
            fieldType: "file",
            contentType: "application/octet-stream",
            enabled: true,
          },
        ],
      },
      assertions: [],
      extractors: [],
      timeoutMs: 15000,
      followRedirects: true,
      verifyTls: true,
      useCookieJar: true,
      description: "",
    };

    const masked = interpolateRequestSpec(spec, vars, { preserveSecretPlaceholders: true });
    expect(masked.url).toBe("http://127.0.0.1:9099/v1/buckets/:bucket/objects/{trace}");
    expect(masked.pathParams?.[0]?.value).toBe("{{apiKey}}");
    expect(masked.pathParams?.[1]?.value).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(masked.body.mode).toBe("multipart");
    if (masked.body.mode === "multipart") {
      expect(masked.body.fields[0]?.value).toBe("{{apiKey}}");
      expect(Number(masked.body.fields[1]?.value)).toBeGreaterThanOrEqual(1000);
      expect(masked.body.fields[2]?.value).toBe("/tmp/{{disabled}}.bin");
    }

    const resolved = interpolateRequestSpec(spec, vars, { preserveSecretPlaceholders: false });
    expect(resolved.pathParams?.[0]?.value).toBe("key-live-777");
    if (resolved.body.mode === "multipart") {
      expect(resolved.body.fields[0]?.value).toBe("key-live-777");
    }
  });
});
