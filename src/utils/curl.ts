import type {
  AuthConfig,
  BodyConfig,
  EnvVariable,
  HttpRequestSpec,
  KeyValueItem,
  MultipartField,
} from "../types/api";
import { interpolateRequestSpec, redactSecrets } from "./interpolation";
import { applyPathParams, syncPathParams } from "./pathParams";

export function tokenizeShell(input: string): string[] {
  const normalized = input.replace(/\\\r?\n/g, " ");
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let hasToken = false;

  for (const ch of normalized) {
    if (escaped) {
      current += ch;
      escaped = false;
      hasToken = true;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else current += ch;
      hasToken = true;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      else current += ch;
      hasToken = true;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
    } else if (ch === "'") {
      inSingle = true;
      hasToken = true;
    } else if (ch === '"') {
      inDouble = true;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (inSingle || inDouble) {
    throw new Error("Unclosed quote in cURL command");
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

export function parseCurlClient(command: string): HttpRequestSpec {
  const tokens = tokenizeShell(command.trim());
  if (tokens.length === 0) {
    throw new Error("Empty cURL command");
  }
  let idx = tokens[0]?.toLowerCase() === "curl" ? 1 : 0;
  let method: string | null = null;
  let rawUrl = "";
  const headers: KeyValueItem[] = [];
  let auth: AuthConfig = { type: "none" };
  const dataParts: string[] = [];
  const multipartFields: MultipartField[] = [];
  let forceGet = false;
  let verifyTls = true;

  while (idx < tokens.length) {
    const tok = tokens[idx] ?? "";
    const next = tokens[idx + 1];
    if ((tok === "-X" || tok === "--request") && next !== undefined) {
      method = next.toUpperCase();
      idx += 2;
      continue;
    }
    if ((tok === "-H" || tok === "--header") && next !== undefined) {
      const sep = next.indexOf(":");
      if (sep > 0) {
        const key = next.slice(0, sep).trim();
        const value = next.slice(sep + 1).trim();
        if (key.toLowerCase() === "authorization" && /^bearer\s+/i.test(value)) {
          auth = { type: "bearer", token: value.replace(/^bearer\s+/i, "").trim() };
        } else {
          headers.push({ key, value, enabled: true });
        }
      }
      idx += 2;
      continue;
    }
    if (
      (tok === "-d" || tok === "--data" || tok === "--data-raw" || tok === "--data-binary") &&
      next !== undefined
    ) {
      dataParts.push(next);
      idx += 2;
      continue;
    }
    if ((tok === "-u" || tok === "--user") && next !== undefined) {
      const sep = next.indexOf(":");
      auth = {
        type: "basic",
        username: sep >= 0 ? next.slice(0, sep) : next,
        password: sep >= 0 ? next.slice(sep + 1) : "",
      };
      idx += 2;
      continue;
    }
    if ((tok === "-F" || tok === "--form") && next !== undefined) {
      const eq = next.indexOf("=");
      if (eq > 0) {
        const key = next.slice(0, eq).trim();
        let val = next.slice(eq + 1);
        let contentType = "";
        const typeIdx = val.toLowerCase().indexOf(";type=");
        if (typeIdx >= 0) {
          contentType = val.slice(typeIdx + 6).trim();
          val = val.slice(0, typeIdx);
        }
        const isFile = val.startsWith("@");
        multipartFields.push({
          key,
          value: isFile ? val.slice(1) : val,
          fieldType: isFile ? "file" : "text",
          contentType,
          enabled: true,
        });
      }
      idx += 2;
      continue;
    }
    if (tok === "-k" || tok === "--insecure") {
      verifyTls = false;
      idx += 1;
      continue;
    }
    if (tok === "-G" || tok === "--get") {
      forceGet = true;
      idx += 1;
      continue;
    }
    if (tok === "--url" && next !== undefined) {
      rawUrl = next;
      idx += 2;
      continue;
    }
    if (!tok.startsWith("-") && !rawUrl) {
      rawUrl = tok;
    }
    idx += 1;
  }

  if (!rawUrl) {
    throw new Error("No URL found in cURL command");
  }

  const params: KeyValueItem[] = [];
  let cleanUrl = rawUrl;
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.forEach((v, k) => {
      params.push({ key: k, value: v, enabled: true });
    });
    const qIdx = rawUrl.indexOf("?");
    if (qIdx >= 0) {
      const hIdx = rawUrl.indexOf("#", qIdx);
      cleanUrl = hIdx >= 0 ? `${rawUrl.slice(0, qIdx)}${rawUrl.slice(hIdx)}` : rawUrl.slice(0, qIdx);
    }
  } catch {
    // Allow templated URLs like {{baseUrl}}/path
  }

  const finalMethod = forceGet
    ? "GET"
    : method ?? (dataParts.length > 0 || multipartFields.length > 0 ? "POST" : "GET");
  let body: BodyConfig = { mode: "none" };
  if (!forceGet && multipartFields.length > 0) {
    body = { mode: "multipart", fields: multipartFields };
  } else if (!forceGet && dataParts.length > 0) {
    const joined = dataParts.join("&");
    const looksJson =
      joined.trimStart().startsWith("{") ||
      joined.trimStart().startsWith("[") ||
      headers.some(
        (h) => h.key.toLowerCase() === "content-type" && h.value.toLowerCase().includes("json")
      );
    body = looksJson
      ? { mode: "json", content: joined }
      : { mode: "raw", content: joined, content_type: "text/plain" };
  }

  return {
    id: `req-${Date.now()}`,
    name: `${finalMethod} ${cleanUrl.split("/").pop() || "Imported"}`,
    method: finalMethod,
    url: cleanUrl,
    pathParams: syncPathParams(cleanUrl, []),
    params,
    headers,
    auth,
    body,
    assertions: [],
    extractors: [],
    timeoutMs: 15000,
    followRedirects: true,
    verifyTls,
    useCookieJar: true,
    description: "",
  };
}

function shellQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

export function buildCurlClient(
  req: HttpRequestSpec,
  vars: EnvVariable[],
  maskSecrets = true,
  collectionAuth?: AuthConfig | null
): string {
  const effectiveReq: HttpRequestSpec =
    req.auth.type === "inherit"
      ? {
          ...req,
          auth:
            collectionAuth && collectionAuth.type !== "inherit"
              ? collectionAuth
              : { type: "none" },
        }
      : req;
  const resolved = interpolateRequestSpec(effectiveReq, vars);
  const parts: string[] = ["curl"];
  if (resolved.method.toUpperCase() !== "GET") {
    parts.push("-X", resolved.method.toUpperCase());
  }

  if (resolved.verifyTls === false) {
    parts.push("-k");
  }

  let finalUrl = applyPathParams(resolved.url, resolved.pathParams);
  const queryPairs: { key: string; value: string }[] = resolved.params
    .filter((p) => p.enabled && p.key.trim())
    .map((p) => ({ key: p.key.trim(), value: p.value }));
  if (
    resolved.auth.type === "api_key" &&
    resolved.auth.in_location === "query" &&
    resolved.auth.key.trim()
  ) {
    queryPairs.push({ key: resolved.auth.key.trim(), value: resolved.auth.value });
  }
  if (queryPairs.length > 0) {
    const sep = finalUrl.includes("?") ? "&" : "?";
    finalUrl = `${finalUrl}${sep}${queryPairs
      .map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`)
      .join("&")}`;
  }
  parts.push(shellQuote(finalUrl));

  for (const h of resolved.headers.filter((x) => x.enabled && x.key.trim())) {
    parts.push("-H", shellQuote(`${h.key}: ${h.value}`));
  }

  if (resolved.auth.type === "bearer" && resolved.auth.token) {
    parts.push("-H", shellQuote(`Authorization: Bearer ${resolved.auth.token}`));
  } else if (resolved.auth.type === "basic") {
    parts.push("-u", shellQuote(`${resolved.auth.username}:${resolved.auth.password}`));
  } else if (
    resolved.auth.type === "api_key" &&
    resolved.auth.in_location === "header" &&
    resolved.auth.key
  ) {
    parts.push("-H", shellQuote(`${resolved.auth.key}: ${resolved.auth.value}`));
  } else if (resolved.auth.type === "aws_sigv4") {
    const reg = resolved.auth.region.trim() || "us-east-1";
    const svc = resolved.auth.service.trim() || "execute-api";
    parts.push("--aws-sigv4", shellQuote(`aws:amz:${reg}:${svc}`));
    parts.push("--user", shellQuote(`${resolved.auth.access_key}:${maskSecrets ? "[REDACTED]" : resolved.auth.secret_key}`));
    if (resolved.auth.session_token.trim()) {
      parts.push("-H", shellQuote(`x-amz-security-token: ${maskSecrets ? "[REDACTED]" : resolved.auth.session_token}`));
    }
  } else if (resolved.auth.type === "jwt_bearer" && resolved.auth.in_location !== "query") {
    const pfx = resolved.auth.header_prefix.trim() || "Bearer";
    parts.push("-H", shellQuote(`Authorization: ${pfx} <JWT_SIGNED_AT_RUNTIME>`));
  } else if (resolved.auth.type === "digest") {
    parts.push("--digest", "-u", shellQuote(`${resolved.auth.username}:${maskSecrets ? "[REDACTED]" : resolved.auth.password}`));
  } else if (resolved.auth.type === "hawk") {
    parts.push("-H", shellQuote(`Authorization: Hawk id="${resolved.auth.id}", mac="<SIGNED_AT_RUNTIME>"`));
  } else if (resolved.auth.type === "ntlm") {
    const u = resolved.auth.domain.trim() ? `${resolved.auth.domain.trim()}\\${resolved.auth.username}` : resolved.auth.username;
    parts.push("--ntlm", "-u", shellQuote(`${u}:${maskSecrets ? "[REDACTED]" : resolved.auth.password}`));
  } else if (resolved.auth.type === "oauth1") {
    parts.push("-H", shellQuote(`Authorization: OAuth oauth_consumer_key="${resolved.auth.consumerKey}", oauth_signature_method="${resolved.auth.signatureMethod}", oauth_signature="<SIGNED_AT_RUNTIME>"`));
  } else if (resolved.auth.type === "akamai_edgegrid") {
    parts.push("-H", shellQuote(`Authorization: EG1-HMAC-SHA256 client_token=${resolved.auth.clientToken};access_token=${resolved.auth.accessToken};signature=<SIGNED_AT_RUNTIME>`));
  }

  if (resolved.body.mode === "json") {
    parts.push("--data-raw", shellQuote(resolved.body.content));
  } else if (resolved.body.mode === "raw") {
    parts.push("--data-raw", shellQuote(resolved.body.content));
  } else if (resolved.body.mode === "form") {
    const encoded = resolved.body.fields
      .filter((f) => f.enabled && f.key.trim())
      .map((f) => `${f.key}=${f.value}`)
      .join("&");
    if (encoded) parts.push("-d", shellQuote(encoded));
  } else if (resolved.body.mode === "multipart") {
    for (const f of resolved.body.fields.filter((x) => x.enabled && x.key.trim())) {
      const val = f.fieldType === "file" ? `@${f.value}` : f.value;
      const suffix = f.contentType.trim() ? `;type=${f.contentType.trim()}` : "";
      parts.push("-F", shellQuote(`${f.key}=${val}${suffix}`));
    }
  } else if (resolved.body.mode === "graphql") {
    let varsObj: unknown = {};
    try {
      varsObj = JSON.parse(resolved.body.variables || "{}");
    } catch {
      varsObj = {};
    }
    parts.push(
      "--data-raw",
      shellQuote(JSON.stringify({ query: resolved.body.query, variables: varsObj }))
    );
  }

  const cmd = parts.join(" ");
  return maskSecrets ? redactSecrets(cmd, vars) : cmd;
}
