import type { AuthConfig, CollectionFile, EnvVariable, KeyValueItem } from "../types/api";
import type { GeneratedSdkFile, SdkLanguage } from "../types/v029";
import { interpolateRequestSpec, redactSecrets } from "./interpolation";
import { extractPathParamNames } from "./pathParams";

interface PreparedEndpoint {
  name: string; method: string; path: string; pathParams: string[]; queryKeys: string[];
  hasBody: boolean; headers: KeyValueItem[]; camelName: string; snakeName: string; pascalName: string;
}

const RESERVED = new Set([
  "break", "case", "catch", "class", "const", "continue", "default", "def", "del", "delete",
  "do", "else", "export", "extends", "false", "finally", "for", "from", "func", "function",
  "global", "go", "if", "import", "in", "interface", "lambda", "let", "map", "new", "none",
  "package", "pass", "raise", "range", "return", "select", "struct", "super", "switch",
  "this", "throw", "true", "try", "type", "typeof", "var", "void", "while", "with", "yield",
]);

const toSlug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "api-client";

const safeIdent = (name: string): string => {
  const c = name.replace(/[^a-zA-Z0-9_]/g, "_") || "param";
  return /^\d/.test(c) || RESERVED.has(c.toLowerCase()) ? `p_${c}` : c;
};

const splitWords = (input: string): string[] =>
  input.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^a-zA-Z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean).map((w) => w.toLowerCase());

function makeMethodNames(reqName: string, method: string, path: string, used: Set<string>) {
  let words = splitWords(reqName);
  if (words.length === 0) words = [method.toLowerCase(), ...splitWords(path.replace(/[:{}]/g, " "))];
  if (words.length === 0) words = [method.toLowerCase(), "request"];
  if (/^\d/.test(words[0] ?? "")) words.unshift("op");

  const rawCamel = words.map((w, i) => (i === 0 ? w : `${w.slice(0, 1).toUpperCase()}${w.slice(1)}`)).join("");
  const baseCamel = RESERVED.has(rawCamel.toLowerCase()) ? `${rawCamel}Request` : rawCamel;
  let suffix = "";
  for (let i = 2; used.has(`${baseCamel}${suffix}`.toLowerCase()); i++) suffix = String(i);
  used.add(`${baseCamel}${suffix}`.toLowerCase());

  const snakeParts = RESERVED.has(words.join("_")) ? [...words, "request"] : words;
  const snakeName = `${snakeParts.join("_")}${suffix}`;
  const pascalName = `${snakeParts.map((w) => `${w.slice(0, 1).toUpperCase()}${w.slice(1)}`).join("")}${suffix}`;
  return { camelName: `${baseCamel}${suffix}`, snakeName, pascalName };
}

function extractOriginAndPath(url: string): { origin: string | null; path: string; inlineQueryKeys: string[] } {
  const trimmed = url.trim();
  const qIdx = trimmed.indexOf("?");
  const noQuery = qIdx >= 0 ? trimmed.slice(0, qIdx) : trimmed;
  const inlineQueryKeys: string[] = [];
  if (qIdx >= 0) {
    for (const part of (trimmed.slice(qIdx + 1).split("#")[0] ?? "").split("&")) {
      const key = part.split("=")[0]?.trim();
      if (key) inlineQueryKeys.push(decodeURIComponent(key));
    }
  }
  const m = /^(https?:\/\/[^/]+)(\/.*)?$/i.exec(noQuery);
  if (m?.[1]) return { origin: m[1], path: m[2] || "/", inlineQueryKeys };
  const stripped = noQuery.replace(/^\{\{[^}]+\}\}/, "");
  return { origin: null, path: stripped.startsWith("/") ? stripped : `/${stripped}`, inlineQueryKeys };
}

const detectApiKeyHeader = (auth?: AuthConfig): string =>
  auth?.type === "api_key" && auth.in_location === "header" && auth.key.trim() ? auth.key.trim() : "X-API-Key";

function sanitizeHeader(key: string, value: string, maskSecrets: boolean): string {
  if (!maskSecrets) return value;
  const l = key.toLowerCase();
  if (l === "authorization" || l.includes("api-key") || l.includes("token") || l.includes("secret")) {
    return /\{\{[^}]+\}\}/.test(value) ? value : "<REDACTED>";
  }
  return value;
}

function prepareEndpoints(collection: CollectionFile, envVars: EnvVariable[], maskSecrets: boolean) {
  let baseUrl = "";
  let apiKeyHeader = detectApiKeyHeader(collection.auth);
  const used = new Set<string>();
  const endpoints: PreparedEndpoint[] = [];

  for (const rawReq of collection.requests) {
    const req = interpolateRequestSpec(rawReq, envVars, { preserveSecretPlaceholders: maskSecrets, resolveDynamic: false });
    if (apiKeyHeader === "X-API-Key") {
      const detected = detectApiKeyHeader(req.auth);
      if (detected !== "X-API-Key") apiKeyHeader = detected;
    }
    const { origin, path, inlineQueryKeys } = extractOriginAndPath(req.url);
    if (!baseUrl && origin) baseUrl = origin;
    const relPath = origin && baseUrl && origin !== baseUrl ? `${origin}${path}` : path;
    const method = (req.method || "GET").trim().toUpperCase();
    const pathParams = extractPathParamNames(req.url);
    const queryKeys = Array.from(new Set([...inlineQueryKeys, ...req.params.filter((p) => p.enabled && p.key.trim()).map((p) => p.key.trim())]));
    const hasBody = req.body.mode !== "none" || method === "POST" || method === "PUT" || method === "PATCH";
    const headers = req.headers
      .filter((h) => h.enabled && h.key.trim() && h.key.trim().toLowerCase() !== "authorization")
      .map((h) => ({ key: h.key.trim(), value: sanitizeHeader(h.key.trim(), h.value, maskSecrets), enabled: true }));
    endpoints.push({ name: req.name, method, path: relPath, pathParams, queryKeys, hasBody, headers, ...makeMethodNames(req.name, method, relPath, used) });
  }
  return { baseUrl: baseUrl || "https://api.example.com", apiKeyHeader, endpoints };
}

function renderTypeScriptSdk(colName: string, baseUrl: string, apiKeyHeader: string, endpoints: PreparedEndpoint[]): string {
  const header = `// Generated by ApiForge SDK Generator — ${colName}

export interface ApiClientConfig {
  baseUrl?: string; token?: string; apiKey?: string; apiKeyHeader?: string; headers?: Record<string, string>;
}

export interface RequestOptions {
  pathParams?: Record<string, string | number>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown; headers?: Record<string, string>;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly apiKey?: string;
  private readonly apiKeyHeader: string;
  private readonly defaultHeaders: Record<string, string>;

  constructor(config: ApiClientConfig = {}) {
    this.baseUrl = (config.baseUrl ?? ${JSON.stringify(baseUrl)}).replace(/\\/+$/, "");
    this.token = config.token; this.apiKey = config.apiKey;
    this.apiKeyHeader = config.apiKeyHeader ?? ${JSON.stringify(apiKeyHeader)};
    this.defaultHeaders = { ...(config.headers ?? {}) };
  }

  async request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    let resolved = path;
    for (const [key, val] of Object.entries(opts.pathParams ?? {})) {
      const enc = encodeURIComponent(String(val));
      resolved = resolved.replaceAll(\`:\${key}\`, enc).replaceAll(\`{\${key}}\`, enc);
    }
    const url = /^https?:\\/\\//i.test(resolved)
      ? new URL(resolved)
      : new URL(\`\${this.baseUrl}\${resolved.startsWith("/") ? "" : "/"}\${resolved}\`);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    const headers: Record<string, string> = { ...this.defaultHeaders, ...(opts.headers ?? {}) };
    if (this.token) headers.Authorization = \`Bearer \${this.token}\`;
    if (this.apiKey) headers[this.apiKeyHeader] = this.apiKey;
    if (opts.body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(url.toString(), {
      method, headers,
      body: opts.body === undefined ? undefined : (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body)),
    });
    const data: unknown = (res.headers.get("content-type") ?? "").includes("application/json") ? await res.json() : await res.text();
    if (!res.ok) throw new Error(\`HTTP \${res.status}: \${typeof data === "string" ? data : JSON.stringify(data)}\`);
    return data as T;
  }`;

  const methods = endpoints.map((ep) => {
    const pp = ep.pathParams.length > 0
      ? `pathParams: { ${ep.pathParams.map((p) => `${JSON.stringify(p)}: string | number`).join("; ")} }; `
      : "";
    const optDefault = ep.pathParams.length > 0 ? "" : " = {}";
    const hint = ep.queryKeys.length > 0 ? ` // query: ${ep.queryKeys.join(", ")}` : "";
    const hdrs = ep.headers.length > 0
      ? `{ ${ep.headers.map((h) => `${JSON.stringify(h.key)}: ${JSON.stringify(h.value)}`).join(", ")}, ...(opts.headers ?? {}) }`
      : "opts.headers";
    return `\n  /** ${ep.method} ${ep.path} — ${ep.name} */\n  async ${ep.camelName}<T = unknown>(opts: { ${pp}query?: RequestOptions["query"]; ${ep.hasBody ? "body?: unknown; " : ""}headers?: Record<string, string> }${optDefault}): Promise<T> {${hint}\n    return this.request<T>(${JSON.stringify(ep.method)}, ${JSON.stringify(ep.path)}, { ${ep.pathParams.length > 0 ? "pathParams: opts.pathParams, " : ""}query: opts.query, ${ep.hasBody ? "body: opts.body, " : ""}headers: ${hdrs} });\n  }`;
  });
  return `${header}${methods.join("\n")}\n}\n`;
}

function renderPythonSdk(colName: string, baseUrl: string, apiKeyHeader: string, endpoints: PreparedEndpoint[]): string {
  const header = `# Generated by ApiForge SDK Generator — ${colName}
from __future__ import annotations
from typing import Any, Dict, Optional
from urllib.parse import quote
import requests


class ApiClient:
    def __init__(self, base_url: str = ${JSON.stringify(baseUrl)}, token: Optional[str] = None,
                 api_key: Optional[str] = None, api_key_header: str = ${JSON.stringify(apiKeyHeader)},
                 headers: Optional[Dict[str, str]] = None, timeout: float = 30.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.session = requests.Session()
        if headers:
            self.session.headers.update(headers)
        if token:
            self.session.headers["Authorization"] = f"Bearer {token}"
        if api_key:
            self.session.headers[api_key_header] = api_key

    def _request(self, method: str, path: str, path_params: Optional[Dict[str, Any]] = None,
                 params: Optional[Dict[str, Any]] = None, body: Any = None,
                 headers: Optional[Dict[str, str]] = None) -> Any:
        resolved = path
        for key, value in (path_params or {}).items():
            enc = quote(str(value), safe="")
            resolved = resolved.replace(f":{key}", enc).replace(f"{{{key}}}", enc)
        url = resolved if resolved.startswith(("http://", "https://")) else f"{self.base_url}/{resolved.lstrip('/')}"
        kwargs: Dict[str, Any] = {"params": params, "headers": headers, "timeout": self.timeout}
        if body is not None:
            kwargs["json" if isinstance(body, (dict, list)) else "data"] = body
        resp = self.session.request(method, url, **kwargs)
        resp.raise_for_status()
        return resp.json() if "application/json" in resp.headers.get("content-type", "") else resp.text`;

  const methods = endpoints.map((ep) => {
    const args = ["self", ...ep.pathParams.map((p) => `${safeIdent(p)}: Any`), "params: Optional[Dict[str, Any]] = None"];
    if (ep.hasBody) args.push("body: Any = None");
    args.push("headers: Optional[Dict[str, str]] = None");
    const ppDict = ep.pathParams.length > 0
      ? `{${ep.pathParams.map((p) => `${JSON.stringify(p)}: ${safeIdent(p)}`).join(", ")}}`
      : "None";
    return `\n    def ${ep.snakeName}(${args.join(", ")}) -> Any:\n        """${ep.method} ${ep.path} — ${ep.name}"""\n        return self._request(${JSON.stringify(ep.method)}, ${JSON.stringify(ep.path)}, path_params=${ppDict}, params=params, body=${ep.hasBody ? "body" : "None"}, headers=headers)`;
  });
  return `${header}${methods.join("\n")}\n`;
}

function renderGoSdk(colName: string, baseUrl: string, apiKeyHeader: string, endpoints: PreparedEndpoint[]): string {
  const header = `// Generated by ApiForge SDK Generator — ${colName}
package apiclient

import (
\t"bytes"
\t"context"
\t"encoding/json"
\t"fmt"
\t"io"
\t"net/http"
\t"net/url"
\t"strings"
\t"time"
)

type Client struct {
\tBaseURL, Token, APIKey, APIKeyHeader string
\tHeaders                              map[string]string
\tHTTPClient                           *http.Client
}

func NewClient(baseURL, token, apiKey string) *Client {
\tif strings.TrimSpace(baseURL) == "" { baseURL = ${JSON.stringify(baseUrl)} }
\treturn &Client{
\t\tBaseURL: strings.TrimRight(baseURL, "/"), Token: token, APIKey: apiKey,
\t\tAPIKeyHeader: ${JSON.stringify(apiKeyHeader)}, Headers: map[string]string{},
\t\tHTTPClient: &http.Client{Timeout: 30 * time.Second},
\t}
}

func (c *Client) Do(ctx context.Context, method, path string, pathParams map[string]string, query url.Values, body interface{}) ([]byte, error) {
\tresolved := path
\tfor k, v := range pathParams {
\t\tenc := url.PathEscape(v)
\t\tresolved = strings.ReplaceAll(strings.ReplaceAll(resolved, ":"+k, enc), "{"+k+"}", enc)
\t}
\tfullURL := resolved
\tif !strings.HasPrefix(resolved, "http://") && !strings.HasPrefix(resolved, "https://") {
\t\tfullURL = strings.TrimRight(c.BaseURL, "/") + "/" + strings.TrimLeft(resolved, "/")
\t}
\tif len(query) > 0 {
\t\tsep := "?"
\t\tif strings.Contains(fullURL, "?") { sep = "&" }
\t\tfullURL += sep + query.Encode()
\t}
\tvar bodyReader io.Reader
\tif body != nil {
\t\traw, err := json.Marshal(body)
\t\tif err != nil { return nil, err }
\t\tbodyReader = bytes.NewReader(raw)
\t}
\treq, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
\tif err != nil { return nil, err }
\tfor k, v := range c.Headers { req.Header.Set(k, v) }
\tif c.Token != "" { req.Header.Set("Authorization", "Bearer "+c.Token) }
\tif c.APIKey != "" { req.Header.Set(c.APIKeyHeader, c.APIKey) }
\tif body != nil && req.Header.Get("Content-Type") == "" { req.Header.Set("Content-Type", "application/json") }
\thc := c.HTTPClient
\tif hc == nil { hc = http.DefaultClient }
\tresp, err := hc.Do(req)
\tif err != nil { return nil, err }
\tdefer resp.Body.Close()
\tdata, err := io.ReadAll(resp.Body)
\tif err != nil { return nil, err }
\tif resp.StatusCode >= 400 { return data, fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(data)) }
\treturn data, nil
}`;

  const methods = endpoints.map((ep) => {
    const args = ["ctx context.Context", ...ep.pathParams.map((p) => `${safeIdent(p)} string`), "query url.Values"];
    if (ep.hasBody) args.push("body interface{}");
    const ppMap = ep.pathParams.length > 0
      ? `map[string]string{${ep.pathParams.map((p) => `${JSON.stringify(p)}: ${safeIdent(p)}`).join(", ")}}`
      : "nil";
    return `\n// ${ep.pascalName}: ${ep.method} ${ep.path} — ${ep.name}\nfunc (c *Client) ${ep.pascalName}(${args.join(", ")}) ([]byte, error) {\n\treturn c.Do(ctx, ${JSON.stringify(ep.method)}, ${JSON.stringify(ep.path)}, ${ppMap}, query, ${ep.hasBody ? "body" : "nil"})\n}`;
  });
  return `${header}${methods.join("\n")}\n`;
}

export function generateCollectionSdk(
  collection: CollectionFile, lang: SdkLanguage, envVars: EnvVariable[], maskSecrets = true
): GeneratedSdkFile {
  const { baseUrl, apiKeyHeader, endpoints } = prepareEndpoints(collection, envVars, maskSecrets);
  const slug = toSlug(collection.name);
  const raw = lang === "typescript" ? renderTypeScriptSdk(collection.name, baseUrl, apiKeyHeader, endpoints)
    : lang === "python" ? renderPythonSdk(collection.name, baseUrl, apiKeyHeader, endpoints)
    : renderGoSdk(collection.name, baseUrl, apiKeyHeader, endpoints);
  const filename = lang === "typescript" ? `${slug}-client.ts`
    : lang === "python" ? `${slug.replace(/-/g, "_")}_client.py`
    : `${slug.replace(/-/g, "_")}_client.go`;
  return { filename, content: maskSecrets ? redactSecrets(raw, envVars, "<REDACTED>") : raw };
}
