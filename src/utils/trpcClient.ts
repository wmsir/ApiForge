import type { BodyConfig, HttpRequestSpec, KeyValueItem } from "../types/api";

export interface TrpcBuildOptions {
  baseUrl: string;
  procedure: string;
  type: "query" | "mutation";
  inputJson: string;
  batch?: boolean;
  headers?: KeyValueItem[];
}

export interface TrpcUnwrapResult {
  ok: boolean;
  data: unknown;
  error?: string;
}

function parseInputJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return JSON.parse(trimmed);
}

export function buildTrpcRequest(opts: TrpcBuildOptions): HttpRequestSpec {
  const cleanBase = opts.baseUrl.trim().replace(/\/+$/, "");
  const cleanProc = opts.procedure.trim().replace(/^\/+/, "");
  const url = cleanProc ? `${cleanBase}/${cleanProc}` : cleanBase;
  const isBatch = Boolean(opts.batch);
  const parsedInput = parseInputJson(opts.inputJson);

  const params: KeyValueItem[] = [];
  if (isBatch) {
    params.push({ key: "batch", value: "1", enabled: true });
  }

  let body: BodyConfig = { mode: "none" };
  const method = opts.type === "mutation" ? "POST" : "GET";

  if (opts.type === "query") {
    if (isBatch) {
      const payload = parsedInput !== undefined ? { "0": parsedInput } : { "0": {} };
      params.push({ key: "input", value: JSON.stringify(payload), enabled: true });
    } else if (parsedInput !== undefined) {
      params.push({ key: "input", value: JSON.stringify(parsedInput), enabled: true });
    }
  } else {
    const bodyObj = isBatch
      ? { "0": parsedInput !== undefined ? parsedInput : {} }
      : (parsedInput !== undefined ? parsedInput : {});
    body = { mode: "json", content: JSON.stringify(bodyObj, null, 2) };
  }

  const headers: KeyValueItem[] = (opts.headers ?? []).map((h) => ({ ...h }));
  if (!headers.some((h) => h.key.toLowerCase() === "content-type")) {
    headers.push({ key: "Content-Type", value: "application/json", enabled: true });
  }

  return {
    id: `trpc-${Date.now().toString(36)}`,
    name: `tRPC ${opts.type}: ${cleanProc || "procedure"}`,
    method,
    url,
    params,
    headers,
    auth: { type: "none" },
    body,
    assertions: [],
    timeoutMs: 15000,
    followRedirects: true,
    verifyTls: true,
  };
}

function unwrapSuperjson(val: unknown): unknown {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>;
    if ("json" in rec && Object.keys(rec).every((k) => k === "json" || k === "meta")) {
      return rec.json;
    }
  }
  return val;
}

export function unwrapTrpcResponse(body: string, batch?: boolean): TrpcUnwrapResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, data: null, error: "Invalid JSON response from tRPC endpoint" };
  }

  const envelope: unknown = Array.isArray(parsed) && (batch || parsed.length === 1)
    ? parsed[0]
    : parsed;

  if (envelope && typeof envelope === "object" && !Array.isArray(envelope)) {
    const rec = envelope as Record<string, unknown>;
    if ("error" in rec && rec.error !== undefined) {
      const errObj = unwrapSuperjson(rec.error);
      const errRec = errObj && typeof errObj === "object" ? (errObj as Record<string, unknown>) : null;
      const msg = typeof errRec?.message === "string"
        ? errRec.message
        : typeof errObj === "string"
          ? errObj
          : "tRPC procedure returned an error";
      return { ok: false, data: errObj, error: msg };
    }
    if ("result" in rec && rec.result && typeof rec.result === "object") {
      const resRec = rec.result as Record<string, unknown>;
      if ("data" in resRec) {
        return { ok: true, data: unwrapSuperjson(resRec.data) };
      }
      return { ok: true, data: unwrapSuperjson(rec.result) };
    }
  }

  return { ok: true, data: envelope };
}
