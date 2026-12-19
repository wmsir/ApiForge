import { describe, expect, it } from "vitest";
import type { EnvVariable } from "../types/api";
import {
  exportDotEnv,
  isLikelySecretKey,
  mergeEnvVariables,
  parseEnvOrPostman,
} from "../utils/envPortability";

describe("envPortability", () => {
  it("detects secret-like environment keys accurately", () => {
    expect(isLikelySecretKey("API_TOKEN")).toBe(true);
    expect(isLikelySecretKey("client_secret")).toBe(true);
    expect(isLikelySecretKey("OPENAI_KEY")).toBe(true);
    expect(isLikelySecretKey("db_password")).toBe(true);
    expect(isLikelySecretKey("X_AUTH_HEADER")).toBe(true);
    expect(isLikelySecretKey("SESSION_COOKIE")).toBe(true);
    expect(isLikelySecretKey("RSA_PRIVATE_PEM")).toBe(true);

    expect(isLikelySecretKey("BASE_URL")).toBe(false);
    expect(isLikelySecretKey("APP_ENV")).toBe(false);
    expect(isLikelySecretKey("PORT")).toBe(false);
  });

  it("parses .env files with comments, quotes, exports, and secret auto-flagging", () => {
    const raw = [
      "\uFEFF# Service configuration",
      "BASE_URL=https://api.example.com/v1#section",
      "export PORT=8080 # server port",
      'GREETING="hello \\"world\\"\\nline2"',
      "SINGLE_LITERAL='keep\\nliteral # not a comment'",
      "API_TOKEN=tok_live_abc123",
      "DB_PASSWORD='s3cr3t#value'",
      "EMPTY_VAL=",
      "INVALID_LINE_WITHOUT_EQUALS",
    ].join("\n");

    const parsed = parseEnvOrPostman(raw);
    expect(parsed).toEqual([
      { key: "BASE_URL", value: "https://api.example.com/v1#section", secret: false, enabled: true },
      { key: "PORT", value: "8080", secret: false, enabled: true },
      { key: "GREETING", value: 'hello "world"\nline2', secret: false, enabled: true },
      { key: "SINGLE_LITERAL", value: "keep\\nliteral # not a comment", secret: false, enabled: true },
      { key: "API_TOKEN", value: "tok_live_abc123", secret: true, enabled: true },
      { key: "DB_PASSWORD", value: "s3cr3t#value", secret: true, enabled: true },
      { key: "EMPTY_VAL", value: "", secret: false, enabled: true },
    ]);
  });

  it("auto-detects and parses Postman Environment JSON", () => {
    const postmanJson = JSON.stringify({
      id: "env-123",
      name: "Production",
      values: [
        { key: "baseUrl", value: "https://prod.example.com", enabled: true, type: "default" },
        { key: "customFlag", value: "hidden-val", enabled: true, type: "secret" },
        { key: "apiKey", value: "pk_999", enabled: true, type: "default" },
        { key: "debugMode", value: "true", enabled: false, type: "default" },
        { key: "  ", value: "ignored", enabled: true, type: "default" },
      ],
    });

    const parsed = parseEnvOrPostman(postmanJson);
    expect(parsed).toEqual([
      { key: "baseUrl", value: "https://prod.example.com", secret: false, enabled: true },
      { key: "customFlag", value: "hidden-val", secret: true, enabled: true },
      { key: "apiKey", value: "pk_999", secret: true, enabled: true },
      { key: "debugMode", value: "true", secret: false, enabled: false },
    ]);
  });

  it("returns empty array for blank input", () => {
    expect(parseEnvOrPostman("   \n  ")).toEqual([]);
  });

  it("exports .env with secrets safely masked when maskSecrets is true", () => {
    const vars: EnvVariable[] = [
      { key: "BASE_URL", value: "https://api.example.com", secret: false, enabled: true },
      { key: "APP_TITLE", value: 'Api "Forge" #1', secret: false, enabled: true },
      { key: "API_TOKEN", value: "super-secret-token-xyz", secret: true, enabled: true },
      { key: "DISABLED_SECRET", value: "never-leak-this", secret: true, enabled: false },
      { key: "DISABLED_HOST", value: "localhost", secret: false, enabled: false },
    ];

    const masked = exportDotEnv(vars, true);
    expect(masked).toContain("BASE_URL=https://api.example.com");
    expect(masked).toContain('APP_TITLE="Api \\"Forge\\" #1"');
    expect(masked).toContain("# API_TOKEN=");
    expect(masked).toContain("# DISABLED_SECRET=");
    expect(masked).toContain("# DISABLED_HOST=localhost");
    expect(masked).not.toContain("super-secret-token-xyz");
    expect(masked).not.toContain("never-leak-this");

    const unmasked = exportDotEnv(vars, false);
    expect(unmasked).toContain("API_TOKEN=super-secret-token-xyz");
    expect(unmasked).toContain("# DISABLED_SECRET=never-leak-this");
  });

  it("round-trips non-secret variables through exportDotEnv and parseEnvOrPostman", () => {
    const vars: EnvVariable[] = [
      { key: "BASE_URL", value: "https://api.test/v2", secret: false, enabled: true },
      { key: "MULTI_LINE", value: "first\nsecond", secret: false, enabled: true },
      { key: "WITH_EQUALS", value: "a=b=c", secret: false, enabled: true },
    ];
    const exported = exportDotEnv(vars, true);
    expect(parseEnvOrPostman(exported)).toEqual(vars);
  });

  it("merges imported variables without dropping existing keys or downgrading secrets", () => {
    const existing: EnvVariable[] = [
      { key: "baseUrl", value: "http://localhost:3000", secret: false, enabled: true },
      { key: "myCredential", value: "old", secret: true, enabled: true },
    ];
    const imported: EnvVariable[] = [
      { key: "baseUrl", value: "https://staging.test", secret: false, enabled: true },
      { key: "myCredential", value: "new-val", secret: false, enabled: true },
      { key: "API_SECRET", value: "sec-1", secret: true, enabled: true },
    ];
    expect(mergeEnvVariables(existing, imported)).toEqual([
      { key: "baseUrl", value: "https://staging.test", secret: false, enabled: true },
      { key: "myCredential", value: "new-val", secret: true, enabled: true },
      { key: "API_SECRET", value: "sec-1", secret: true, enabled: true },
    ]);
  });
});
