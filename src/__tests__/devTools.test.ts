import { describe, expect, it } from "vitest";
import { createEmptyRequest } from "../data/defaults";
import {
  decodeBase64Utf8,
  decodeJwt,
  decodeUrlSafe,
  encodeBase64Utf8,
  encodeUrlSafe,
  findTemplateVarRefs,
  parseTimestampInput,
} from "../utils/devTools";

function makeJwt(header: Record<string, unknown>, payload: Record<string, unknown>): string {
  const b64u = (obj: Record<string, unknown>) =>
    encodeBase64Utf8(JSON.stringify(obj))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  return `${b64u(header)}.${b64u(payload)}.sig_test_123`;
}

describe("devTools utilities", () => {
  it("decodes valid and expired JWTs with or without Bearer prefix", () => {
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const validJwt = makeJwt({ alg: "HS256", typ: "JWT" }, { sub: "u1", iat: futureExp - 3600, exp: futureExp });
    const parsedValid = decodeJwt(`Bearer ${validJwt}`);
    expect(parsedValid).not.toBeNull();
    expect(parsedValid?.status).toBe("valid");
    expect(parsedValid?.payload.sub).toBe("u1");
    expect(parsedValid?.header.alg).toBe("HS256");

    const expiredJwt = makeJwt({ alg: "RS256" }, { sub: "u2", exp: 1600000000 });
    const parsedExpired = decodeJwt(expiredJwt);
    expect(parsedExpired?.status).toBe("expired");
    expect(decodeJwt("not-a-jwt")).toBeNull();
  });

  it("round-trips UTF-8 Base64 and URL encoding cleanly", () => {
    const sample = "棱镜接口 ApiForge 🚀 key=a&b=1";
    const encoded = encodeBase64Utf8(sample);
    expect(decodeBase64Utf8(encoded)).toBe(sample);
    expect(decodeUrlSafe(encodeUrlSafe(sample))).toBe(sample);
  });

  it("parses unix seconds, milliseconds, and ISO-8601 timestamps", () => {
    const fromSec = parseTimestampInput("1700000000");
    expect(fromSec?.unixSec).toBe(1700000000);
    expect(fromSec?.unixMs).toBe(1700000000000);
    expect(fromSec?.isoUtc).toBe("2023-11-14T22:13:20.000Z");

    const fromIso = parseTimestampInput("2023-11-14T22:13:20.000Z");
    expect(fromIso?.unixSec).toBe(1700000000);
    expect(parseTimestampInput("invalid-date")).toBeNull();
  });

  it("finds template variable references and masks secret values", () => {
    const req = {
      ...createEmptyRequest(),
      url: "{{baseUrl}}/users/{{$uuid}}",
      auth: { type: "bearer" as const, token: "{{apiToken}}" },
      headers: [{ key: "X-Tenant", value: "{{missingVar}}", enabled: true }],
    };
    const refs = findTemplateVarRefs(req, [
      { key: "baseUrl", value: "https://api.example.com", secret: false, enabled: true },
      { key: "apiToken", value: "super-secret-xyz", secret: true, enabled: true },
    ]);
    expect(refs.map((r) => r.name)).toEqual(["baseUrl", "missingVar", "apiToken"]);
    expect(refs.find((r) => r.name === "baseUrl")).toMatchObject({ resolved: true, value: "https://api.example.com" });
    expect(refs.find((r) => r.name === "apiToken")).toMatchObject({ resolved: true, secret: true, value: "••••••••" });
    expect(refs.find((r) => r.name === "missingVar")).toMatchObject({ resolved: false });
  });
});
