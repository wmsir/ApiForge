import type { AssertionRule, HttpResponseData } from "../types/api";

const MAX_AUTO_FIELD_ASSERTIONS = 5;

function ruleKey(rule: Pick<AssertionRule, "kind" | "target">): string {
  return `${rule.kind}::${rule.target.trim().toLowerCase()}`;
}

/** Generates practical, deduplicated assertions from a live `HttpResponseData`. */
export function generateAssertionsFromResponse(
  response: HttpResponseData,
  existing: AssertionRule[]
): AssertionRule[] {
  const seen = new Set(existing.map(ruleKey));
  const created: AssertionRule[] = [];
  const stamp = Date.now().toString(36);
  let seq = 0;

  const pushIfNew = (
    kind: AssertionRule["kind"],
    target: string,
    expected: string
  ) => {
    const key = ruleKey({ kind, target });
    if (seen.has(key)) return;
    seen.add(key);
    seq += 1;
    created.push({
      id: `auto-${stamp}-${seq}`,
      kind,
      target,
      expected,
      enabled: true,
    });
  };

  pushIfNew("status_equals", "", String(response.status));

  const trimmed = response.body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        pushIfNew("json_array_length", "$", String(parsed.length));
      } else if (parsed && typeof parsed === "object") {
        let added = 0;
        for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
          if (added >= MAX_AUTO_FIELD_ASSERTIONS) break;
          if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
            const strVal = String(val);
            if (strVal.length <= 80) {
              pushIfNew("json_field_equals", key, strVal);
            } else {
              pushIfNew("json_field_exists", key, "");
            }
            added += 1;
          } else if (val !== null) {
            pushIfNew("json_field_exists", key, "");
            added += 1;
          }
        }
      }
    } catch {
      // Non-JSON response: keep status assertion only.
    }
  }

  return created;
}
