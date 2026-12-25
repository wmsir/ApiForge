import type { AuthConfig, EnvVariable, HttpRequestSpec, KeyValueItem, MultipartField } from "../types/api";
import {
  genCurlSnippet, genGoHttp, genJavaHttpClient, genPowerShell, genPythonRequests, genRustReqwest,
  type PreparedRequest,
} from "./codeGeneratorTargets";
import {
  genCSharpHttpClient, genDartHttp, genHttpie, genPhpCurl, genSwiftUrlSession,
} from "./codeGeneratorTargetsExtra";
import { interpolateRequestSpec, redactSecrets } from "./interpolation";
import { applyPathParams } from "./pathParams";

export type CodeTarget =
  | "curl" | "httpie" | "powershell" | "javascript-fetch" | "typescript-axios"
  | "python-requests" | "go-http" | "rust-reqwest" | "java-httpclient"
  | "php-curl" | "csharp-httpclient" | "dart-http" | "swift-urlsession";

export interface CodeTargetMeta {
  id: CodeTarget;
  label: string;
  extension: string;
}

export const CODE_TARGETS: CodeTargetMeta[] = [
  { id: "curl", label: "cURL (Bash)", extension: "sh" },
  { id: "httpie", label: "HTTPie", extension: "sh" },
  { id: "powershell", label: "PowerShell", extension: "ps1" },
  { id: "javascript-fetch", label: "JavaScript (fetch)", extension: "js" },
  { id: "typescript-axios", label: "TypeScript (axios)", extension: "ts" },
  { id: "python-requests", label: "Python (requests)", extension: "py" },
  { id: "go-http", label: "Go (net/http)", extension: "go" },
  { id: "rust-reqwest", label: "Rust (reqwest)", extension: "rs" },
  { id: "java-httpclient", label: "Java (HttpClient)", extension: "java" },
  { id: "php-curl", label: "PHP (cURL)", extension: "php" },
  { id: "csharp-httpclient", label: "C# (HttpClient)", extension: "cs" },
  { id: "dart-http", label: "Dart (http)", extension: "dart" },
  { id: "swift-urlsession", label: "Swift (URLSession)", extension: "swift" },
];

export interface CodeGenOptions {
  maskSecrets?: boolean;
  collectionAuth?: AuthConfig | null;
  collectionHeaders?: KeyValueItem[] | null;
}

function encodeBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary);
}

function hasHeader(headers: KeyValueItem[], name: string): boolean {
  const lower = name.toLowerCase();
  return headers.some((h) => h.key.toLowerCase() === lower);
}

function maskAuthValue(val: string, maskSecrets: boolean): string {
  if (!maskSecrets || !val.trim()) return val;
  return /\{\{[^}]+\}\}/.test(val) ? val : "<REDACTED>";
}

function prepareRequest(req: HttpRequestSpec, vars: EnvVariable[], maskSecrets: boolean, opts: CodeGenOptions): PreparedRequest {
  const inherited = opts.collectionAuth && opts.collectionAuth.type !== "inherit" ? opts.collectionAuth : { type: "none" as const };
  const reqKeys = new Set(req.headers.filter((h) => h.enabled && h.key.trim()).map((h) => h.key.trim().toLowerCase()));
  const mergedHeaders = opts.collectionHeaders?.length
    ? [...opts.collectionHeaders.filter((h) => h.enabled && h.key.trim() && !reqKeys.has(h.key.trim().toLowerCase())), ...req.headers]
    : req.headers;
  const effectiveReq: HttpRequestSpec = {
    ...req,
    auth: req.auth.type === "inherit" ? inherited : req.auth,
    headers: mergedHeaders,
  };
  const resolved = interpolateRequestSpec(effectiveReq, vars, {
    preserveSecretPlaceholders: maskSecrets,
    resolveDynamic: true,
  });

  const method = resolved.method.trim().toUpperCase() || "GET";
  const queryPairs: { key: string; value: string }[] = resolved.params
    .filter((p) => p.enabled && p.key.trim().length > 0)
    .map((p) => ({ key: p.key.trim(), value: p.value }));

  if (resolved.auth.type === "api_key" && resolved.auth.in_location === "query" && resolved.auth.key.trim().length > 0) {
    queryPairs.push({ key: resolved.auth.key.trim(), value: maskAuthValue(resolved.auth.value, maskSecrets) });
  } else if (resolved.auth.type === "jwt_bearer" && resolved.auth.in_location === "query") {
    queryPairs.push({ key: resolved.auth.query_param.trim() || "token", value: "<JWT_SIGNED_AT_RUNTIME>" });
  }

  let finalUrl = applyPathParams(resolved.url.trim(), resolved.pathParams, maskSecrets);
  if (queryPairs.length > 0) {
    const sep = finalUrl.includes("?") ? "&" : "?";
    const qs = queryPairs
      .map((p) => {
        const trimmedVal = p.value.trim();
        const val =
          maskSecrets && (trimmedVal === "<REDACTED>" || /^\{\{[^}]+\}\}$/.test(trimmedVal))
            ? trimmedVal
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
  let awsSigV4Curl: PreparedRequest["awsSigV4Curl"] = null;
  if (resolved.auth.type === "bearer" && resolved.auth.token.trim().length > 0) {
    headers.push({
      key: "Authorization",
      value: `Bearer ${maskAuthValue(resolved.auth.token.trim(), maskSecrets)}`,
      enabled: true,
    });
  } else if (resolved.auth.type === "basic") {
    const { username, password } = resolved.auth;
    const maskedPass = maskAuthValue(password, maskSecrets);
    const shouldRedactBasic = maskSecrets && (password.length > 0 || /\{\{[^}]+\}\}/.test(username));
    basicCurlUser = `${username}:${maskedPass}`;
    headers.push({
      key: "Authorization",
      value: shouldRedactBasic
        ? "Basic <REDACTED>"
        : `Basic ${encodeBase64Utf8(`${username}:${password}`)}`,
      enabled: true,
    });
  } else if (
    resolved.auth.type === "api_key" &&
    resolved.auth.in_location === "header" &&
    resolved.auth.key.trim().length > 0
  ) {
    headers.push({
      key: resolved.auth.key.trim(),
      value: maskAuthValue(resolved.auth.value, maskSecrets),
      enabled: true,
    });
  } else if (resolved.auth.type === "aws_sigv4") {
    awsSigV4Curl = {
      region: resolved.auth.region.trim() || "us-east-1",
      service: resolved.auth.service.trim() || "execute-api",
      accessKey: resolved.auth.access_key,
      secretKey: maskAuthValue(resolved.auth.secret_key, maskSecrets),
    };
    if (resolved.auth.session_token.trim()) {
      headers.push({
        key: "x-amz-security-token",
        value: maskAuthValue(resolved.auth.session_token, maskSecrets),
        enabled: true,
      });
    }
  } else if (resolved.auth.type === "jwt_bearer" && resolved.auth.in_location !== "query") {
    const pfx = resolved.auth.header_prefix.trim() || "Bearer";
    headers.push({ key: "Authorization", value: `${pfx} <JWT_SIGNED_AT_RUNTIME>`, enabled: true });
  } else if (resolved.auth.type === "digest") {
    headers.push({ key: "Authorization", value: `Digest username="${resolved.auth.username}", response="<DIGEST_CHALLENGE>"`, enabled: true });
  } else if (resolved.auth.type === "hawk") {
    headers.push({ key: "Authorization", value: `Hawk id="${resolved.auth.id}", mac="<HAWK_SIGNED_AT_RUNTIME>"`, enabled: true });
  } else if (resolved.auth.type === "ntlm") {
    headers.push({ key: "Authorization", value: `NTLM <NEGOTIATE_FOR_${resolved.auth.username || "USER"}>`, enabled: true });
  } else if (resolved.auth.type === "oauth1") {
    headers.push({ key: "Authorization", value: `OAuth oauth_consumer_key="${resolved.auth.consumerKey}", oauth_signature_method="${resolved.auth.signatureMethod}", oauth_signature="<SIGNED_AT_RUNTIME>"`, enabled: true });
  } else if (resolved.auth.type === "akamai_edgegrid") {
    headers.push({ key: "Authorization", value: `EG1-HMAC-SHA256 client_token=${resolved.auth.clientToken};access_token=${resolved.auth.accessToken};signature=<SIGNED_AT_RUNTIME>`, enabled: true });
  }

  let bodyText = "";
  let formFields: KeyValueItem[] = [];
  let multipartFields: MultipartField[] = [];
  const bodyMode = resolved.body.mode;
  const verifyTls = resolved.verifyTls ?? true;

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
  } else if (resolved.body.mode === "multipart") {
    multipartFields = resolved.body.fields.filter((f) => f.enabled && f.key.trim().length > 0);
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

  return {
    method,
    url: finalUrl,
    headers,
    basicCurlUser,
    awsSigV4Curl,
    bodyMode,
    bodyText,
    formFields,
    multipartFields,
    verifyTls,
  };
}

function genJsFetch(p: PreparedRequest): string {
  const lines: string[] = [];
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    lines.push("const body = new FormData();");
    for (const f of p.multipartFields) {
      const valExpr =
        f.fieldType === "file"
          ? `new Blob([""]), ${JSON.stringify(f.value)}`
          : JSON.stringify(f.value);
      lines.push(`body.append(${JSON.stringify(f.key)}, ${valExpr});`);
    }
    lines.push("");
  } else if (p.bodyMode === "form" && p.formFields.length > 0) {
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
    for (const h of p.headers) lines.push(`    ${JSON.stringify(h.key)}: ${JSON.stringify(h.value)},`);
    lines.push("  },");
  }
  if (
    (p.bodyMode === "multipart" && p.multipartFields.length > 0) ||
    (p.bodyMode === "form" && p.formFields.length > 0)
  ) {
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
  if (p.bodyMode === "multipart" && p.multipartFields.length > 0) {
    lines.push("const formData = new FormData();");
    for (const f of p.multipartFields) {
      const valExpr =
        f.fieldType === "file"
          ? `new Blob([""]), ${JSON.stringify(f.value)}`
          : JSON.stringify(f.value);
      lines.push(`formData.append(${JSON.stringify(f.key)}, ${valExpr});`);
    }
    lines.push("");
  } else if (p.bodyMode === "form" && p.formFields.length > 0) {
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
    for (const h of p.headers) lines.push(`    ${JSON.stringify(h.key)}: ${JSON.stringify(h.value)},`);
    lines.push("  },");
  }
  if (
    (p.bodyMode === "multipart" && p.multipartFields.length > 0) ||
    (p.bodyMode === "form" && p.formFields.length > 0)
  ) {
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
  const prepared = prepareRequest(request, envVariables, maskSecrets, options);
  let snippet: string;
  switch (target) {
    case "curl": snippet = genCurlSnippet(prepared); break;
    case "httpie": snippet = genHttpie(prepared); break;
    case "powershell": snippet = genPowerShell(prepared); break;
    case "javascript-fetch": snippet = genJsFetch(prepared); break;
    case "typescript-axios": snippet = genTsAxios(prepared); break;
    case "python-requests": snippet = genPythonRequests(prepared); break;
    case "go-http": snippet = genGoHttp(prepared); break;
    case "rust-reqwest": snippet = genRustReqwest(prepared); break;
    case "java-httpclient": snippet = genJavaHttpClient(prepared); break;
    case "php-curl": snippet = genPhpCurl(prepared); break;
    case "csharp-httpclient": snippet = genCSharpHttpClient(prepared); break;
    case "dart-http": snippet = genDartHttp(prepared); break;
    case "swift-urlsession": snippet = genSwiftUrlSession(prepared); break;
  }
  return maskSecrets ? redactSecrets(snippet, envVariables, "<REDACTED>") : snippet;
}
