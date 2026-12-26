import type { SchemaFieldDef, SchemaModelDef } from "../types/v050";

export type ServerScaffoldTarget = "ts-express" | "go-gin" | "python-fastapi" | "java-jaxrs";

function pascalCase(raw: string): string {
  const parts = raw.replace(/[^a-zA-Z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  return parts.map((p) => p[0]!.toUpperCase() + p.slice(1)).join("") || "Resource";
}

function tsType(f: SchemaFieldDef): string {
  if (f.type === "integer" || f.type === "number") return "number";
  if (f.type === "boolean") return "boolean";
  if (f.type === "array") return `${f.children?.[0] ? tsType(f.children[0]) : "unknown"}[]`;
  if (f.type === "object") return "Record<string, unknown>";
  return "string";
}

function goType(f: SchemaFieldDef): string {
  if (f.type === "integer") return "int64";
  if (f.type === "number") return "float64";
  if (f.type === "boolean") return "bool";
  if (f.type === "array") return `[]${f.children?.[0] ? goType(f.children[0]) : "interface{}"}`;
  if (f.type === "object") return "map[string]interface{}";
  return "string";
}

function pyType(f: SchemaFieldDef): string {
  if (f.type === "integer") return "int";
  if (f.type === "number") return "float";
  if (f.type === "boolean") return "bool";
  if (f.type === "array") return `list[${f.children?.[0] ? pyType(f.children[0]) : "object"}]`;
  if (f.type === "object") return "dict[str, object]";
  return "str";
}

function javaType(f: SchemaFieldDef): string {
  if (f.type === "integer") return "Long";
  if (f.type === "number") return "Double";
  if (f.type === "boolean") return "Boolean";
  if (f.type === "array") return `java.util.List<${f.children?.[0] ? javaType(f.children[0]) : "Object"}>`;
  if (f.type === "object") return "java.util.Map<String, Object>";
  return "String";
}

export function buildServerScaffoldFromResolved(
  resolved: SchemaModelDef,
  target: ServerScaffoldTarget,
  endpointPath = "/api/v1/resource",
  method = "POST"
): string {
  const typeName = pascalCase(resolved.name);
  const path = endpointPath.trim() || "/api/v1/resource";
  const httpMethod = method.trim().toUpperCase() || "POST";
  const mLower = httpMethod.toLowerCase();

  if (target === "ts-express") {
    const props = resolved.fields.map((f) => `  ${f.name}${f.required ? "" : "?"}: ${tsType(f)};`).join("\n");
    return [
      `import { Router, type Request, type Response } from "express";`,
      ``,
      `export interface ${typeName} {`,
      props || "  id: string;",
      `}`,
      ``,
      `export const router = Router();`,
      `router.${mLower}("${path}", (req: Request, res: Response) => {`,
      `  const payload = req.body as ${typeName};`,
      `  res.status(200).json({ ok: true, data: payload });`,
      `});`,
    ].join("\n");
  }

  if (target === "go-gin") {
    const props = resolved.fields
      .map((f) => `\t${pascalCase(f.name)} ${goType(f)} \`json:"${f.name}"\``)
      .join("\n");
    return [
      `package api`,
      ``,
      `import ("net/http"; "github.com/gin-gonic/gin")`,
      ``,
      `type ${typeName} struct {`,
      props || `\tID string \`json:"id"\``,
      `}`,
      ``,
      `func Register${typeName}Routes(r *gin.Engine) {`,
      `\tr.${httpMethod}("${path}", func(c *gin.Context) {`,
      `\t\tvar payload ${typeName}`,
      `\t\tif err := c.ShouldBindJSON(&payload); err != nil { c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()}); return }`,
      `\t\tc.JSON(http.StatusOK, gin.H{"ok": true, "data": payload})`,
      `\t})`,
      `}`,
    ].join("\n");
  }

  if (target === "python-fastapi") {
    const props = resolved.fields
      .map((f) => `    ${f.name}: ${f.required ? pyType(f) : `${pyType(f)} | None = None`}`)
      .join("\n");
    return [
      `from fastapi import APIRouter`,
      `from pydantic import BaseModel`,
      ``,
      `class ${typeName}(BaseModel):`,
      props || `    id: str`,
      ``,
      `router = APIRouter()`,
      ``,
      `@router.${mLower}("${path}")`,
      `async def handle_${resolved.name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}(payload: ${typeName}):`,
      `    return {"ok": True, "data": payload.model_dump()}`,
    ].join("\n");
  }

  const props = resolved.fields.map((f) => `    public ${javaType(f)} ${f.name};`).join("\n");
  return [
    `import jakarta.ws.rs.*;`,
    `import jakarta.ws.rs.core.MediaType;`,
    `import jakarta.ws.rs.core.Response;`,
    ``,
    `@Path("${path}")`,
    `@Produces(MediaType.APPLICATION_JSON)`,
    `@Consumes(MediaType.APPLICATION_JSON)`,
    `public class ${typeName}Resource {`,
    `  public static class ${typeName}Dto {`,
    props || `    public String id;`,
    `  }`,
    ``,
    `  @${httpMethod}`,
    `  public Response handle(${typeName}Dto payload) {`,
    `    return Response.ok(payload).build();`,
    `  }`,
    `}`,
  ].join("\n");
}
