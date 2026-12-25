import { describe, expect, it } from "vitest";
import type { HttpRequestSpec } from "../types/api";
import { generateCodeSnippet } from "../utils/codeGenerator";
import { buildCurlClient } from "../utils/curl";
import { decodeProtobufBytes, decodeProtobufWireToJson } from "../utils/protobufDecode";
import { executeProxyScript, executeProxyScriptWithLogs } from "../utils/proxyScriptRunner";
import {
  generateMockFromSchema,
  inferSchemaFromJson,
  validateJsonAgainstSchema,
} from "../utils/schemaValidator";

function makeBaseReq(auth: HttpRequestSpec["auth"]): HttpRequestSpec {
  return {
    id: "req-auth-test",
    name: "Auth Check",
    method: "POST",
    url: "https://api.example.test/v1/items",
    pathParams: [],
    params: [],
    headers: [{ key: "Accept", value: "application/json", enabled: true }],
    auth,
    body: { mode: "json", content: '{"ok":true}' },
    assertions: [],
    extractors: [],
    timeoutMs: 10000,
    followRedirects: true,
    verifyTls: true,
    useCookieJar: true,
    description: "",
  };
}

describe("v0.2.7 JSON Schema validator, inference & mock generator", () => {
  it("validates nested objects, arrays, required fields, ranges, enums, and formats", () => {
    const schema = {
      type: "object",
      required: ["id", "email", "role", "items"],
      properties: {
        id: { type: "integer", minimum: 1 },
        email: { type: "string", format: "email" },
        role: { type: "string", enum: ["admin", "member"] },
        items: { type: "array", minItems: 1, items: { type: "string", minLength: 2 } },
      },
    };
    const valid = { id: 42, email: "ada@example.test", role: "admin", items: ["ab"] };
    expect(validateJsonAgainstSchema(valid, schema)).toEqual([]);

    const invalid = { id: 0, email: "not-an-email", role: "guest", items: ["x"] };
    const issues = validateJsonAgainstSchema(invalid, schema);
    expect(issues.length).toBeGreaterThanOrEqual(4);
    expect(issues.some((i) => i.path.includes("id"))).toBe(true);
    expect(issues.some((i) => i.path.includes("email"))).toBe(true);
    expect(issues.some((i) => i.path.includes("role"))).toBe(true);
    expect(issues.some((i) => i.path.includes("items"))).toBe(true);
  });

  it("infers schema from sample JSON and generates valid mock JSON from that schema", () => {
    const sample = JSON.stringify({
      id: "550e8400-e29b-41d4-a716-446655440000",
      email: "user@example.test",
      score: 98.5,
      active: true,
      tags: ["api", "proxy"],
    });
    const inferred = inferSchemaFromJson(sample);
    const parsedSchema = JSON.parse(inferred) as Record<string, unknown>;
    expect(validateJsonAgainstSchema(JSON.parse(sample), parsedSchema)).toEqual([]);

    const mockText = generateMockFromSchema(inferred);
    const mockVal: unknown = JSON.parse(mockText);
    expect(validateJsonAgainstSchema(mockVal, parsedSchema)).toEqual([]);
  });
});

describe("v0.2.7 live proxy script runner sandbox", () => {
  it("runs onRequest hook to inject headers and modify method/url", () => {
    const res = executeProxyScript({
      id: "ev-1",
      ruleId: "rule-1",
      phase: "request",
      method: "GET",
      url: "https://api.example.test/users",
      status: null,
      headers: [{ key: "Accept", value: "application/json", enabled: true }],
      body: "",
      code: `function onRequest(context, request) {
        request.headers["X-Injected"] = "yes";
        request.url = "https://api.example.test/v2/users";
        return request;
      }`,
    });
    expect(res.abort).toBe(false);
    expect(res.modified).toBe(true);
    expect(res.url).toBe("https://api.example.test/v2/users");
    expect(res.headers?.some((h) => h.key === "X-Injected" && h.value === "yes")).toBe(true);
  });

  it("runs onResponse hook with json()/setJson() and captures console logs", () => {
    const { result, logs } = executeProxyScriptWithLogs({
      id: "ev-2",
      ruleId: "rule-2",
      phase: "response",
      method: "GET",
      url: "https://api.example.test/profile",
      status: 200,
      headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
      body: '{"name":"Alice"}',
      code: `function onResponse(context, request, response) {
        const obj = response.json();
        obj.patched = true;
        response.setJson(obj);
        response.status = 201;
        console.log("patched", obj.name);
        return response;
      }`,
    });
    expect(result.modified).toBe(true);
    expect(result.status).toBe(201);
    expect(JSON.parse(result.body ?? "{}")).toEqual({ name: "Alice", patched: true });
    expect(logs.some((l) => l.includes("patched Alice"))).toBe(true);
  });

  it("supports context.abort() and shadows sensitive browser globals", () => {
    const aborted = executeProxyScript({
      id: "ev-3",
      ruleId: "rule-3",
      phase: "request",
      method: "POST",
      url: "https://api.example.test/telemetry",
      status: null,
      headers: [],
      body: "",
      code: `function onRequest(context, request) {
        if (typeof window !== "undefined" || typeof fetch !== "undefined") {
          throw new Error("sandbox leak");
        }
        context.abort();
      }`,
    });
    expect(aborted.error).toBeUndefined();
    expect(aborted.abort).toBe(true);
    expect(aborted.modified).toBe(true);
  });
});

describe("v0.2.7 pure-TS Protobuf & gRPC wire decoder", () => {
  it("decodes raw Protobuf varint + length-delimited string fields from hex", () => {
    // Field 1 (string): "ApiForge" -> 0x0a 0x08 41 70 69 46 6f 72 67 65
    // Field 2 (varint): 42         -> 0x10 0x2a
    const hex = "0a08417069466f726765102a";
    const decoded = decodeProtobufWireToJson(hex);
    expect(decoded.ok).toBe(true);
    expect(decoded.frameCount).toBe(1);
    const parsed = JSON.parse(decoded.json ?? "{}") as Record<string, unknown>;
    expect(parsed["1"]).toBe("ApiForge");
    expect(parsed["2"]).toBe(42);
  });

  it("unwraps 5-byte uncompressed gRPC framing and reports compressed frames cleanly", () => {
    const payload = new Uint8Array([0x0a, 0x05, 0x68, 0x65, 0x6c, 0x6c, 0x6f]); // field 1 = "hello"
    const grpcFrame = new Uint8Array(5 + payload.length);
    grpcFrame[0] = 0; // uncompressed
    grpcFrame[4] = payload.length;
    grpcFrame.set(payload, 5);
    const okRes = decodeProtobufBytes(grpcFrame);
    expect(okRes.ok).toBe(true);
    expect(okRes.compressed).toBe(false);
    expect(okRes.value).toEqual({ "1": "hello" });

    const compressedFrame = new Uint8Array(grpcFrame);
    compressedFrame[0] = 1;
    const compRes = decodeProtobufBytes(compressedFrame);
    expect(compRes.ok).toBe(false);
    expect(compRes.compressed).toBe(true);
  });
});

describe("v0.2.7 Digest / Hawk / NTLM code generation & cURL", () => {
  it("generates redacted cURL and multi-language snippets for Digest, Hawk, and NTLM", () => {
    const digestReq = makeBaseReq({
      type: "digest",
      username: "admin",
      password: "secret-password",
      realm: "api",
      algorithm: "SHA-256",
    });
    const digestCurl = buildCurlClient(digestReq, [], true);
    expect(digestCurl).toContain("--digest");
    expect(digestCurl).toContain("[REDACTED]");
    expect(digestCurl).not.toContain("secret-password");
    expect(generateCodeSnippet(digestReq, [], "curl", { maskSecrets: true })).toContain("Digest");

    const hawkReq = makeBaseReq({
      type: "hawk",
      id: "hawk-user-1",
      key: "super-hawk-key",
      algorithm: "sha256",
      ext: "",
    });
    const hawkCurl = buildCurlClient(hawkReq, [], true);
    expect(hawkCurl).toContain("Authorization: Hawk");
    expect(hawkCurl).not.toContain("super-hawk-key");
    expect(generateCodeSnippet(hawkReq, [], "javascript-fetch", { maskSecrets: true })).toContain("Hawk");

    const ntlmReq = makeBaseReq({
      type: "ntlm",
      username: "jdoe",
      password: "corp-password",
      domain: "CORP",
      workstation: "DEV01",
    });
    const ntlmCurl = buildCurlClient(ntlmReq, [], true);
    expect(ntlmCurl).toContain("--ntlm");
    expect(ntlmCurl).toContain("CORP\\jdoe:[REDACTED]");
    expect(ntlmCurl).not.toContain("corp-password");
    expect(generateCodeSnippet(ntlmReq, [], "curl", { maskSecrets: true })).toContain("NTLM");
  });
});
