import type { EnvVariable, HttpRequestSpec, KeyValueItem } from "../types/api";

export const SECRET_MASK = "••••••••";

export function interpolateTemplate(input: string, vars: EnvVariable[]): string {
  if (!input.includes("{{")) return input;
  const map = new Map<string, string>();
  for (const v of vars) {
    if (v.enabled && v.key.trim()) {
      map.set(v.key.trim(), v.value);
    }
  }
  return input.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (match, rawKey: string) => {
    const val = map.get(rawKey.trim());
    return val !== undefined ? val : match;
  });
}

export function redactSecrets(input: string, vars: EnvVariable[]): string {
  let out = input;
  for (const v of vars) {
    if (v.enabled && v.secret && v.value.length > 0) {
      out = out.split(v.value).join(SECRET_MASK);
    }
  }
  return out;
}

export function interpolatePreviewUrl(
  url: string,
  params: KeyValueItem[],
  vars: EnvVariable[]
): string {
  let base = interpolateTemplate(url, vars);
  const enabledParams = params.filter((p) => p.enabled && p.key.trim().length > 0);
  if (enabledParams.length > 0) {
    const sep = base.includes("?") ? "&" : "?";
    const qs = enabledParams
      .map(
        (p) =>
          `${encodeURIComponent(interpolateTemplate(p.key, vars))}=${encodeURIComponent(
            interpolateTemplate(p.value, vars)
          )}`
      )
      .join("&");
    base = `${base}${sep}${qs}`;
  }
  return redactSecrets(base, vars);
}

export function interpolateRequestSpec(
  req: HttpRequestSpec,
  vars: EnvVariable[]
): HttpRequestSpec {
  const mapKv = (items: KeyValueItem[]) =>
    items.map((i) => ({
      ...i,
      key: interpolateTemplate(i.key, vars),
      value: interpolateTemplate(i.value, vars),
    }));

  const auth =
    req.auth.type === "bearer"
      ? { type: "bearer" as const, token: interpolateTemplate(req.auth.token, vars) }
      : req.auth.type === "basic"
        ? {
            type: "basic" as const,
            username: interpolateTemplate(req.auth.username, vars),
            password: interpolateTemplate(req.auth.password, vars),
          }
        : req.auth.type === "api_key"
          ? {
              type: "api_key" as const,
              key: interpolateTemplate(req.auth.key, vars),
              value: interpolateTemplate(req.auth.value, vars),
              in_location: req.auth.in_location,
            }
          : { type: "none" as const };

  const body =
    req.body.mode === "json"
      ? { mode: "json" as const, content: interpolateTemplate(req.body.content, vars) }
      : req.body.mode === "raw"
        ? {
            mode: "raw" as const,
            content: interpolateTemplate(req.body.content, vars),
            content_type: interpolateTemplate(req.body.content_type, vars),
          }
        : req.body.mode === "form"
          ? { mode: "form" as const, fields: mapKv(req.body.fields) }
          : req.body.mode === "graphql"
            ? {
                mode: "graphql" as const,
                query: interpolateTemplate(req.body.query, vars),
                variables: interpolateTemplate(req.body.variables, vars),
              }
            : { mode: "none" as const };

  return {
    ...req,
    url: interpolateTemplate(req.url, vars),
    params: mapKv(req.params),
    headers: mapKv(req.headers),
    auth,
    body,
  };
}
