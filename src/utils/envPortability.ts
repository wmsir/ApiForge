import type { EnvVariable } from "../types/api";

const SECRET_KEY_RE = /(?:TOKEN|SECRET|KEY|PASS|AUTH|COOKIE|PRIVATE)/i;

export function isLikelySecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key.trim());
}

function unescapeDoubleQuoted(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function parseDotEnvValue(rawVal: string): string {
  const trimmed = rawVal.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === '"' && last === '"') {
      return unescapeDoubleQuoted(trimmed.slice(1, -1));
    }
    if ((first === "'" && last === "'") || (first === "`" && last === "`")) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed.replace(/\s+#.*$/, "").trim();
}

function parsePostmanEnvironment(parsed: unknown): EnvVariable[] | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const rec = parsed as Record<string, unknown>;
  if (!Array.isArray(rec.values)) return null;

  const out: EnvVariable[] = [];
  for (const entry of rec.values) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const key = typeof item.key === "string" ? item.key.trim() : "";
    if (!key) continue;
    const value =
      item.value === undefined || item.value === null ? "" : String(item.value);
    const enabled = typeof item.enabled === "boolean" ? item.enabled : true;
    const typeFlag = typeof item.type === "string" ? item.type.toLowerCase() : "";
    const secret = typeFlag === "secret" || isLikelySecretKey(key);
    out.push({ key, value, secret, enabled });
  }
  return out;
}

export function parseEnvOrPostman(raw: string): EnvVariable[] {
  const cleaned = raw.replace(/^\uFEFF/, "").trim();
  if (!cleaned) return [];

  if (cleaned.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(cleaned);
      const postmanVars = parsePostmanEnvironment(parsed);
      if (postmanVars !== null) return postmanVars;
    } catch {
      // Fall through to .env line parser when input is not valid JSON.
    }
  }

  const out: EnvVariable[] = [];
  const lines = cleaned.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const body = trimmed.replace(/^export\s+/i, "");
    const eqIdx = body.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = body.slice(0, eqIdx).trim();
    if (!key || /\s/.test(key)) continue;
    const value = parseDotEnvValue(body.slice(eqIdx + 1));
    out.push({
      key,
      value,
      secret: isLikelySecretKey(key),
      enabled: true,
    });
  }
  return out;
}

function formatDotEnvValue(val: string): string {
  if (val.length === 0) return "";
  if (/[\s#"'\r\n=]/.test(val)) {
    const escaped = val
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r");
    return `"${escaped}"`;
  }
  return val;
}

export function exportDotEnv(vars: EnvVariable[], maskSecrets: boolean): string {
  const lines: string[] = [];
  for (const v of vars) {
    const key = v.key.trim();
    if (!key) continue;
    if (v.secret && maskSecrets) {
      lines.push(`# ${key}=`);
    } else if (!v.enabled) {
      lines.push(`# ${key}=${formatDotEnvValue(v.value)}`);
    } else {
      lines.push(`${key}=${formatDotEnvValue(v.value)}`);
    }
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

export function mergeEnvVariables(
  existing: EnvVariable[],
  imported: EnvVariable[]
): EnvVariable[] {
  const next = existing.map((v) => ({ ...v }));
  for (const item of imported) {
    const key = item.key.trim();
    if (!key) continue;
    const found = next.find((v) => v.key.trim() === key);
    if (found) {
      found.value = item.value;
      found.enabled = item.enabled;
      found.secret = found.secret || item.secret;
    } else {
      next.push({ ...item, key });
    }
  }
  return next;
}
