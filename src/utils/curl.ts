import type { AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec, KeyValueItem } from "../types/api";
import { interpolateRequestSpec, redactSecrets } from "./interpolation";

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
  let forceGet = false;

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
    parsed.search = "";
    cleanUrl = parsed.toString();
  } catch {
    // Allow templated URLs like {{baseUrl}}/path
  }

  const finalMethod = forceGet ? "GET" : method ?? (dataParts.length > 0 ? "POST" : "GET");
  let body: BodyConfig = { mode: "none" };
  if (!forceGet && dataParts.length > 0) {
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
    params,
    headers,
    auth,
    body,
    assertions: [],
    extractors: [],
    timeoutMs: 15000,
    followRedirects: true,
  };
}

function shellQuote(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

export function buildCurlClient(
  req: HttpRequestSpec,
  vars: EnvVariable[],
  maskSecrets = true
): string {
  const resolved = interpolateRequestSpec(req, vars);
  const parts: string[] = ["curl"];
  if (resolved.method.toUpperCase() !== "GET") {
    parts.push("-X", resolved.method.toUpperCase());
  }

  let finalUrl = resolved.url;
  const activeParams = resolved.params.filter((p) => p.enabled && p.key.trim());
  if (activeParams.length > 0) {
    const sep = finalUrl.includes("?") ? "&" : "?";
    finalUrl = `${finalUrl}${sep}${activeParams.map((p) => `${p.key}=${p.value}`).join("&")}`;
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
