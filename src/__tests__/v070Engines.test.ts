import { describe, expect, it } from "vitest";
import {
  decodeProtobufSchemaless,
  detectAndDecodeJwts,
  filterJsonByPath,
  formatHexDump,
} from "../utils/responseInspector";
import {
  fieldTreeToAssertions,
  fieldTreeToJsonSchema,
  fieldTreeToSampleJson,
  schemaToFieldTree,
} from "../utils/schemaSyncEngine";
import {
  getEditorSuggestions,
  resolveHoverVarPreview,
} from "../utils/editorIntelliSense";
import {
  detectTunCapabilities,
  executeKafkaTail,
  executeMongoAggregate,
  executeProxyCompose,
  executeProxyRepeatAdvanced,
  executeSqliteMutation,
  exportDbResult,
  exportGitTextWorkspace,
  generateMocksFromSchema,
  getInteractiveDocsStatus,
  importGitTextWorkspace,
  listLocalLanIps,
  probeQuicHandshake,
  provisionSimulatorCert,
  runAiContextAction,
  startInteractiveDocs,
  stopInteractiveDocs,
  syncRemoteSpec,
} from "../services/v070Bridge";

function toBase64Url(obj: Record<string, unknown>): string {
  const json = JSON.stringify(obj);
  const b64 = Buffer.from(json, "utf-8").toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("v0.7.0 responseInspector", () => {
  const sample = {
    meta: { version: 2 },
    items: [
      { id: 101, name: "alpha", price: 9.5, status: "draft", nested: { id: 901 } },
      { id: 102, name: "beta", price: 25, status: "active", nested: { id: 902 } },
      { id: 103, name: "gamma", price: 40, status: "active" },
    ],
  };

  it("filters JSON by dot/index, wildcard, recursive descent, and filter expressions", () => {
    expect(filterJsonByPath(sample, "$.items[0].name")).toEqual({ matched: "alpha", count: 1 });
    expect(filterJsonByPath(sample, "$.items[*].name")).toEqual({
      matched: ["alpha", "beta", "gamma"],
      count: 3,
    });
    const ids = filterJsonByPath(sample, "$..id");
    expect(ids.count).toBe(5);
    expect(ids.matched).toEqual([101, 901, 102, 902, 103]);

    const expensive = filterJsonByPath(sample, "$.items[?(@.price > 10)].name");
    expect(expensive).toEqual({ matched: ["beta", "gamma"], count: 2 });

    const active = filterJsonByPath(sample, '$.items[?(@.status == "active")].id');
    expect(active).toEqual({ matched: [102, 103], count: 2 });

    const bad = filterJsonByPath(sample, "$.items[");
    expect(bad.error).toBeTruthy();
    expect(bad.count).toBe(0);
  });

  it("formats canonical 16-byte hex dump with ASCII column and truncation", () => {
    const dump = formatHexDump("Hello, ApiForge!0123", 16);
    expect(dump).toContain("00000000  48 65 6c 6c 6f 2c 20 41  70 69 46 6f 72 67 65 21  |Hello, ApiForge!|");
    expect(dump).toContain("truncated 4 bytes");
    expect(formatHexDump(new Uint8Array())).toBe("");
  });

  it("detects and decodes active and expired JWT tokens", () => {
    const now = Math.floor(Date.now() / 1000);
    const activeJwt = `${toBase64Url({ alg: "HS256", typ: "JWT" })}.${toBase64Url({
      sub: "usr-1",
      iss: "fwpt",
      exp: now + 3600,
    })}.sig_active`;
    const expiredJwt = `${toBase64Url({ alg: "RS256", typ: "JWT" })}.${toBase64Url({
      sub: "usr-2",
      exp: now - 120,
    })}.sig_expired`;

    const text = `Authorization: Bearer ${activeJwt}\n{"refreshToken":"${expiredJwt}"}`;
    const tokens = detectAndDecodeJwts(text);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]?.algorithm).toBe("HS256");
    expect(tokens[0]?.source).toBe("header");
    expect(tokens[0]?.expired).toBe(false);
    expect((tokens[0]?.expiresInSec ?? 0) > 3000).toBe(true);
    expect(tokens[1]?.algorithm).toBe("RS256");
    expect(tokens[1]?.expired).toBe(true);
    expect(tokens[1]?.subject).toBe("usr-2");
  });

  it("decodes protobuf wire types 0, 1, 2 (utf8 + nested), and 5 without schema", () => {
    // field 1 varint = 150 (0x08 0x96 0x01)
    // field 2 utf8 = "hi" (0x12 0x02 0x68 0x69)
    // field 3 fixed32 = 42 (0x1d 0x2a 0x00 0x00 0x00)
    // field 4 fixed64 = 7 (0x21 0x07 0x00 ... 0x00)
    // field 5 nested = { field 1 varint = 9 } (0x2a 0x02 0x08 0x09)
    const wire = new Uint8Array([
      0x08, 0x96, 0x01,
      0x12, 0x02, 0x68, 0x69,
      0x1d, 0x2a, 0x00, 0x00, 0x00,
      0x21, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x2a, 0x02, 0x08, 0x09,
    ]);
    const fields = decodeProtobufSchemaless(wire);
    expect(fields).toHaveLength(5);
    expect(fields[0]).toMatchObject({ fieldNumber: 1, wireType: 0, value: 150 });
    expect(fields[1]).toMatchObject({ fieldNumber: 2, wireType: 2, value: "hi", utf8Text: "hi" });
    expect(fields[2]).toMatchObject({ fieldNumber: 3, wireType: 5, value: 42 });
    expect(fields[3]).toMatchObject({ fieldNumber: 4, wireType: 1, value: 7 });
    expect(fields[4]?.nested?.[0]).toMatchObject({ fieldNumber: 1, wireType: 0, value: 9 });
  });
});

describe("v0.7.0 schemaSyncEngine", () => {
  const schema: Record<string, unknown> = {
    type: "object",
    required: ["id", "email", "role"],
    properties: {
      id: { type: "string", format: "uuid" },
      email: { type: "string", format: "email", description: "User email" },
      role: { type: "string", enum: ["admin", "member"] },
      profile: { $ref: "#/$defs/Profile" },
      tags: { type: "array", items: { type: "string", example: "vip" } },
    },
    $defs: {
      Profile: {
        type: "object",
        required: ["age"],
        properties: {
          age: { type: "integer", example: 28 },
          active: { type: "boolean", default: true },
        },
      },
    },
  };

  it("converts JSON Schema with $ref to field tree, round-trips schema, generates sample and assertions", () => {
    const tree = schemaToFieldTree(schema);
    expect(tree.map((n) => n.name)).toEqual(["id", "email", "role", "profile", "tags"]);
    const profile = tree.find((n) => n.name === "profile");
    expect(profile?.children?.map((c) => c.name)).toEqual(["age", "active"]);

    const back = fieldTreeToJsonSchema(tree);
    expect(back.type).toBe("object");
    expect(back.required).toEqual(["id", "email", "role"]);

    const sample = fieldTreeToSampleJson(tree) as Record<string, unknown>;
    expect(sample.email).toBe("user@example.com");
    expect(sample.role).toBe("admin");
    expect(sample.tags).toEqual(["vip"]);
    expect((sample.profile as Record<string, unknown>).age).toBe(28);

    const assertions = fieldTreeToAssertions(tree);
    expect(assertions.some((a) => a.target === "status" && a.expected === "200")).toBe(true);
    expect(assertions.some((a) => a.path === "$.email" && a.operator === "exists")).toBe(true);
    expect(assertions.some((a) => a.path === "$.role" && a.operator === "in" && a.expected === "admin,member")).toBe(true);
    expect(assertions.some((a) => a.path === "$.profile.age" && a.operator === "type" && a.expected === "integer")).toBe(true);
  });
});

describe("v0.7.0 editorIntelliSense", () => {
  const envVars = { baseUrl: "https://api.example.com", apiToken: "tok_secret_123" };

  it("suggests env vars, dynamic vars, script APIs, SQL table columns, and GraphQL fields", () => {
    const varSug = getEditorSuggestions("https://{{base", 14, { envVars, mode: "url" });
    expect(varSug.some((s) => s.label === "{{baseUrl}}")).toBe(true);

    const dynSug = getEditorSuggestions("{{$uu", 5, { envVars, mode: "json" });
    expect(dynSug.some((s) => s.label === "{{$uuid}}")).toBe(true);

    const scriptSug = getEditorSuggestions("pm.env", 6, { envVars, mode: "script" });
    expect(scriptSug.some((s) => s.label === "pm.environment.get")).toBe(true);

    const sqlDot = getEditorSuggestions("SELECT users.em", 15, {
      envVars,
      mode: "sql",
      dbTables: { users: ["id", "email", "created_at"] },
    });
    expect(sqlDot.map((s) => s.label)).toEqual(["email"]);

    const gqlSug = getEditorSuggestions("query { us", 10, {
      envVars,
      mode: "graphql",
      graphqlFields: ["users", "userById", "orders"],
    });
    expect(gqlSug.some((s) => s.label === "users")).toBe(true);
  });

  it("resolves hover variable previews inside {{var}} tokens", () => {
    const url = "{{baseUrl}}/v1/users?k={{$uuid}}&x={{missingVar}}";
    expect(resolveHoverVarPreview(url, 4, envVars)).toEqual({
      name: "baseUrl",
      value: "https://api.example.com",
      found: true,
    });
    const dynHover = resolveHoverVarPreview(url, 26, envVars);
    expect(dynHover?.found).toBe(true);
    expect(dynHover?.name).toBe("$uuid");

    const missing = resolveHoverVarPreview(url, 40, envVars);
    expect(missing).toEqual({ name: "missingVar", value: "", found: false });
    expect(resolveHoverVarPreview(url, 15, envVars)).toBeNull();
  });
});

describe("v0.7.0 v070Bridge preview fallbacks", () => {
  it("executes all 18 v0.7.0 bridge commands cleanly in preview runtime", async () => {
    const quic = await probeQuicHandshake("example.com", 443);
    expect(quic.quicReachable).toBe(true);

    const tun = await detectTunCapabilities();
    expect(tun.supported).toBe(true);

    const ips = await listLocalLanIps();
    expect(ips.length).toBeGreaterThan(0);

    const cert = await provisionSimulatorCert({ target: "ios_simulator", caCertPath: "/tmp/ca.pem", dryRun: true });
    expect(cert.ok).toBe(true);

    const compose = await executeProxyCompose({ method: "GET", url: "https://example.com", headers: [] });
    expect(compose.status).toBe(200);
    expect(compose.waterfall?.totalMs).toBeGreaterThan(0);

    const repeat = await executeProxyRepeatAdvanced({
      request: { method: "GET", url: "https://example.com", headers: [] },
      count: 5,
      concurrency: 2,
    });
    expect(repeat.total).toBe(5);
    expect(repeat.p95Ms).toBeGreaterThan(0);

    const synced = await syncRemoteSpec({ url: "https://example.com/openapi.json", strategy: "keep_custom" });
    expect(synced.ok).toBe(true);

    const mut = await executeSqliteMutation({ dbPath: "/tmp/app.db", sql: "UPDATE users SET active = 1" });
    expect(mut.ok).toBe(true);

    const csv = await exportDbResult({
      format: "csv",
      tableName: "users",
      columns: ["id", "name"],
      rows: [{ id: 1, name: 'Alice, "Pro"' }],
    });
    expect(csv.content).toContain('"Alice, ""Pro"""');

    const sqlIns = await exportDbResult({
      format: "sql_insert",
      tableName: "users",
      columns: ["id", "name"],
      rows: [{ id: 1, name: "O'Neil" }],
    });
    expect(sqlIns.content).toContain("INSERT INTO \"users\"");
    expect(sqlIns.content).toContain("'O''Neil'");

    const kafka = await executeKafkaTail({ host: "127.0.0.1", topic: "orders", filterRegex: "order" });
    expect(kafka.ok).toBe(true);
    expect(kafka.records.length).toBe(1);

    const mongo = await executeMongoAggregate({
      host: "127.0.0.1",
      database: "shop",
      collection: "orders",
      pipelineJson: '[{"$match":{"ok":true}}]',
    });
    expect(mongo.ok).toBe(true);

    const started = await startInteractiveDocs({
      port: 4781,
      title: "Demo Docs",
      collectionJson: '{"requests":[{}]}',
      allowTryIt: true,
      bindLan: true,
    });
    expect(started.running).toBe(true);
    expect((await getInteractiveDocsStatus()).port).toBe(4781);
    expect((await stopInteractiveDocs()).running).toBe(false);

    const expGit = await exportGitTextWorkspace("/tmp/ws", "{}", "[]");
    expect(expGit.ok).toBe(true);
    const impGit = await importGitTextWorkspace("/tmp/ws");
    expect(impGit.ok).toBe(true);

    const ai = await runAiContextAction({ action: "diagnose_error", responseJson: '{"status":401}' });
    expect(ai.ok).toBe(true);

    const mocks = await generateMocksFromSchema({
      schemaJson: '{"type":"object"}',
      basePath: "/api/users",
      faultProfile: { latencyMinMs: 10, latencyMaxMs: 50, errorRatePct: 0, errorStatus: 500, dropConnection: false },
    });
    expect(mocks.ok).toBe(true);
    expect(mocks.ruleCount).toBeGreaterThan(0);
  });
});
