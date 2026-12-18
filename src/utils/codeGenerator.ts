import type { EnvVariable, HttpRequestSpec, KeyValueItem } from "../types/api";
import {
  genGoHttp,
  genJavaHttpClient,
  genPowerShell,
  genPythonRequests,
  genRustReqwest,
  type PreparedRequest,
} from "./codeGeneratorTargets";
import { interpolateRequestSpec, redactSecrets } from "./interpolation";

export type CodeTarget =
  | "curl"
  | "powershell"
  | "javascript-fetch"
  | "typescript-axios"
  | "python-requests"
  | "go-http"
  | "rust-reqwest"
  | "java-httpclient";

export interface CodeTargetMeta {
  id: CodeTarget;
  label: string;
  extension: string;
}

export const CODE_TARGETS: CodeTargetMeta[] = [
  { id: "curl", label: "cURL (Bash)", extension: "sh" },
  { id: "powershell", label: "PowerShell", extension: "ps1" },
  { id: "javascript-fetch", label: "JavaScript (fetch)", extension: "js" },
  { id: "typescript-axios", label: "TypeScript (axios)", extension: "ts" },
  { id: "python-requests", label: "Python (requests)", extension: "py" },
  { id: "go-http", label: "Go (net/http)", extension: "go" },
  { id: "rust-reqwest", label: "Rust (reqwest)", extension: "rs" },
  { id: "java-httpclient", label: "Java (HttpClient)", extension: "java" },
];

export interface CodeGenOptions {
  maskSecrets?: boolean;
}

function encodeBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary);
}

function shellQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

function hasHeader(headers: KeyValueItem[], name: string): boolean {
  const lower = name.toLowerCase();
  return headers.some((h) => h.key.toLowerCase() === lower);
}

function prepareRequest(
  req: HttpRequestSpec,
  vars: EnvVariable[],
  maskSecrets: boolean
): PreparedRequest {
  const resolved = interpolateRequestSpec(req, vars, {
    preserveSecretPlaceholders: maskSecrets,
    resolveDynamic: true,
  });

  const method = resolved.method.trim().toUpperCase() || "GET";
  const queryPairs: { key: string; value: string }[] = resolved.params
    .filter((p) => p.enabled && p.key.trim().length > 0)
    .map((p) => ({ key: p.key.trim(), value: p.value }));

  if (
    resolved.auth.type === "api_key" &&
    resolved.auth.in_location === "query" &&
    resolved.auth.key.trim().length > 0
  ) {
    queryPairs.push({ key: resolved.auth.key.trim(), value: resolved.auth.value });
  }

  let finalUrl = resolved.url.trim();
  if (queryPairs.length > 0) {
    const sep = finalUrl.includes("?") ? "&" : "?";
    const qs = queryPairs
      .map((p) => {
        const val =
          maskSecrets && /^\{\{[^}]+\}\}$/.test(p.value.trim())
            ? p.value.trim()
            : encodeURIComponent(p.value);
        return `${encodeURIComponent(p.key)}=${val}`;
      })
      .join("&");
    finalUrl = `${finalUrl}${sep}${qs}`;
  }

  const headers: KeyValueItem[] = resolved.headers
    .filter((h) => h.enabled && h.key.trim().length > 0)
    .map((h) => ({ key: h.key.trim(), value: h.value, enabled: true }));

  let basicCurlUser: string | null = null;
  if (resolved.auth.type === "bearer" && resolved.auth.token.trim().length > 0) {
    headers.push({
      key: "Authorization",
      value: `Bearer ${resolved.auth.token.trim()}`,
      enabled: true,
    });
  } else if (resolved.auth.type === "basic") {
    const { username, password } = resolved.auth;
    const secretInBasic =
      maskSecrets &&
      (/\{\{[^}]+\}\}/.test(password) ||
        /\{\{[^}]+\}\}/.test(username) ||
        redactSecrets(password, vars, "<REDACTED>") !== password);
    basicCurlUser = `${username}:${redactSecrets(password, vars, "<REDACTED>")}`;
    headers.push({
      key: "Authorization",
      value: secretInBasic ? "Basic <REDACTED>" : `Basic ${encodeBase64Utf8(`${username}:${password}`)}`,
      enabled: true,
    });
  } else if (
    resolved.auth.type === "api_key" &&
    resolved.auth.in_location === "header" &&
    resolved.auth.key.trim().length > 0
  ) {
    headers.push({
      key: resolved.auth.key.trim(),
      value: resolved.auth.value,
      enabled: true,
    });
  }

  let bodyText = "";
  let formFields: KeyValueItem[] = [];
  const bodyMode = resolved.body.mode;

  if (resolved.body.mode === "json") {
    bodyText = resolved.body.content;
    if (!hasHeader(headers, "content-type")) {
      headers.push({ key: "Content-Type", value: "application/json", enabled: true });
    }
  } else if (resolved.body.mode === "raw") {
    bodyText = resolved.body.content;
    const ct = resolved.body.content_type.trim() || "text/plain";
    if (!hasHeader(headers, "content-type")) {
      headers.push({ key: "Content-Type", value: ct, enabled: true });
    }
  } else if (resolved.body.mode === "form") {
    formFields = resolved.body.fields.filter((f) => f.enabled && f.key.trim().length > 0);
    bodyText = formFields
      .map((f) => `${encodeURIComponent(f.key)}=${encodeURIComponent(f.value)}`)
      .join("&");
    if (!hasHeader(headers, "content-type")) {
      headers.push({
        key: "Content-Type",
        value: "application/x-www-form-urlencoded",
        enabled: true,
      });
    }
  } else if (resolved.body.mode === "graphql") {
    let varsObj: unknown = {};
    try {
      varsObj = JSON.parse(resolved.body.variables || "{}");
    } catch {
      varsObj = {};
    }
    bodyText = JSON.stringify({ query: resolved.body.query, variables: varsObj });
    if (!hasHeader(headers, "content-type")) {
      headers.push({ key: "Content-Type", value: "application/json", enabled: true });
    }
  }

  return { method, url: finalUrl, headers, basicCurlUser, bodyMode, bodyText, formFields };
}

function genCurl(p: PreparedRequest): string {
  const firstLine =
    p.method !== "GET" ? `curl -X ${p.method} ${shellQuote(p.url)}` : `curl ${shellQuote(p.url)}`;
  const lines: string[] = [firstLine];

  for (const h of p.headers) {
    if (p.basicCurlUser !== null && h.key.toLowerCase() === "authorization") continue;
    lines.push(`-H ${shellQuote(`${h.key}: ${h.value}`)}`);
  }
  if (p.basicCurlUser !== null) {
    lines.push(`-u ${shellQuote(p.basicCurlUser)}`);
  }
  if (p.bodyMode === "form" && p.formFields.length > 0) {
    for (const f of p.formFields) {
      lines.push(`--data-urlencode ${shellQuote(`${f.key}=${f.value}`)}`);
    }
  } else if (p.bodyMode !== "none" && p.bodyText.length > 0) {
    lines.push(`--data-raw ${shellQuote(p.bodyText)}`);
  }
  return lines.join(" \\\n  ");
}

function genJsFetch(p: PreparedRequest): string {
  const lines: string[] = [];
  if (p.bodyMode === "form" && p.formFields.length > 0) {
    lines.push("const body = new URLSearchParams({");
    for (const f of p.formFields) {
      lines.push(`  ${JSON.stringify(f.key)}: ${JSON.stringify(f.value)},`);
    }
    lines.push("});\n");
  }
  lines.push(`const response = await fetch(${JSON.stringify(p.url)}, {`);
  lines.push(`  method: ${JSON.stringify(p.method)},`);
  if (p.headers.length > 0) {
    lines.push("  headers: {");
    for (const h of p.headers) {
      lines.push(`    ${JSON.stringify(h.key)}: ${JSON.stringify(h.value)},`);
    }
    lines.push("  },");
  }
  if (p.bodyMode === "form" && p.formFields.length > 0) {
    lines.push("  body,");
  } else if (p.bodyMode === "json" || p.bodyMode === "graphql") {
    try {
      const parsed: unknown = JSON.parse(p.bodyText);
      lines.push(`  body: JSON.stringify(${JSON.stringify(parsed, null, 2).replace(/\n/g, "\n  ")}),`);
    } catch {
      lines.push(`  body: ${JSON.stringify(p.bodyText)},`);
    }
  } else if (p.bodyMode === "raw" && p.bodyText.length > 0) {
    lines.push(`  body: ${JSON.stringify(p.bodyText)},`);
  }
  lines.push("});");
  lines.push("const data = await response.text();");
  lines.push("console.log(response.status, data);");
  return lines.join("\n");
}

function genTsAxios(p: PreparedRequest): string {
  const lines: string[] = ['import axios from "axios";', ""];
  if (p.bodyMode === "form" && p.formFields.length > 0) {
    lines.push("const formData = new URLSearchParams({");
    for (const f of p.formFields) {
      lines.push(`  ${JSON.stringify(f.key)}: ${JSON.stringify(f.value)},`);
    }
    lines.push("});\n");
  }
  lines.push("const { status, data } = await axios.request({");
  lines.push(`  method: ${JSON.stringify(p.method)},`);
  lines.push(`  url: ${JSON.stringify(p.url)},`);
  if (p.headers.length > 0) {
    lines.push("  headers: {");
    for (const h of p.headers) {
      lines.push(`    ${JSON.stringify(h.key)}: ${JSON.stringify(h.value)},`);
    }
    lines.push("  },");
  }
  if (p.bodyMode === "form" && p.formFields.length > 0) {
    lines.push("  data: formData,");
  } else if (p.bodyMode === "json" || p.bodyMode === "graphql") {
    try {
      const parsed: unknown = JSON.parse(p.bodyText);
      lines.push(`  data: ${JSON.stringify(parsed, null, 2).replace(/\n/g, "\n  ")},`);
    } catch {
      lines.push(`  data: ${JSON.stringify(p.bodyText)},`);
    }
  } else if (p.bodyMode === "raw" && p.bodyText.length > 0) {
    lines.push(`  data: ${JSON.stringify(p.bodyText)},`);
  }
  lines.push("});");
  lines.push("console.log(status, data);");
  return lines.join("\n");
}

export function generateCodeSnippet(
  request: HttpRequestSpec,
  envVariables: EnvVariable[],
  target: CodeTarget,
  options: CodeGenOptions = {}
): string {
  const maskSecrets = options.maskSecrets ?? true;
  const prepared = prepareRequest(request, envVariables, maskSecrets);
  let snippet: string;
  switch (target) {
    case "curl":
      snippet = genCurl(prepared);
      break;
    case "powershell":
      snippet = genPowerShell(prepared);
      break;
    case "javascript-fetch":
      snippet = genJsFetch(prepared);
      break;
    case "typescript-axios":
      snippet = genTsAxios(prepared);
      break;
    case "python-requests":
      snippet = genPythonRequests(prepared);
      break;
    case "go-http":
      snippet = genGoHttp(prepared);
      break;
    case "rust-reqwest":
      snippet = genRustReqwest(prepared);
      break;
    case "java-httpclient":
      snippet = genJavaHttpClient(prepared);
      break;
  }
  return maskSecrets ? redactSecrets(snippet, envVariables, "<REDACTED>") : snippet;
}
