import { describe, expect, it } from "vitest";
import { generateTypesFromJson } from "../utils/typeGenerator";

const SAMPLE_JSON = JSON.stringify({
  id: 42,
  name: "ApiForge",
  active: true,
  score: 99.5,
  type: "workbench",
  tags: ["http", "mcp"],
  meta: {
    version: "0.2.8",
    optionalNote: null,
  },
});

describe("typeGenerator", () => {
  it("generates TypeScript interfaces with nested types", () => {
    const res = generateTypesFromJson(SAMPLE_JSON, "typescript", "ProjectInfo");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.code).toContain("export interface ProjectInfo");
    expect(res.code).toContain("export interface Meta");
    expect(res.code).toContain("tags: string[];");
  });

  it("generates Go structs with json tags", () => {
    const res = generateTypesFromJson(SAMPLE_JSON, "go", "ProjectInfo");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.code).toContain("type ProjectInfo struct");
    expect(res.code).toContain('Id int64 `json:"id"`');
    expect(res.code).toContain('Score float64 `json:"score"`');
  });

  it("generates Rust structs escaping reserved keywords", () => {
    const res = generateTypesFromJson(SAMPLE_JSON, "rust", "ProjectInfo");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.code).toContain("pub struct ProjectInfo");
    expect(res.code).toContain("pub r#type: String,");
    expect(res.code).toContain('#[serde(rename = "optionalNote")]');
  });

  it("generates Draft 2020-12 JSON Schema and rejects invalid JSON", () => {
    const res = generateTypesFromJson(SAMPLE_JSON, "json-schema", "ProjectInfo");
    expect(res.ok).toBe(true);
    if (res.ok) {
      const schema = JSON.parse(res.code) as Record<string, unknown>;
      expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
      expect(schema.title).toBe("ProjectInfo");
      expect(schema.type).toBe("object");
    }
    const bad = generateTypesFromJson("{bad json", "typescript");
    expect(bad.ok).toBe(false);
  });
});
