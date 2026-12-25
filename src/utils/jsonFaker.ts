const SAMPLE_NAMES = ["Ada Lovelace", "Linus Chen", "Grace Hopper", "Kenji Sato", "Elena Park"];
const SAMPLE_CITIES = ["Shanghai", "San Francisco", "Tokyo", "Berlin", "Singapore"];

function randomHex(len: number): string {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

function fakeUuid(): string {
  return `${randomHex(8)}-${randomHex(4)}-4${randomHex(3)}-a${randomHex(3)}-${randomHex(12)}`;
}

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]!;
}

function fakeByKey(key: string, sample: unknown): unknown {
  const k = key.toLowerCase();
  if (typeof sample === "boolean" || /^(is|has|can|enable|active|verified|deleted)/.test(k)) {
    return true;
  }
  if (typeof sample === "number") {
    if (/(price|amount|cost|total|fee|balance)/.test(k)) return Number((19.9 + Math.random() * 200).toFixed(2));
    if (/(age)/.test(k)) return 22 + Math.floor(Math.random() * 25);
    if (/(page|limit|size|qty|count)/.test(k)) return 10;
    return 1000 + Math.floor(Math.random() * 8999);
  }
  if (/(uuid|guid|traceid|requestid)/.test(k)) return fakeUuid();
  if (/(email|mail)/.test(k)) return `dev_${randomHex(5)}@example.test`;
  if (/(phone|mobile|tel)/.test(k)) return `+86-138${Math.floor(10000000 + Math.random() * 89999999)}`;
  if (/(avatar|image|img|icon|photo|url|website|link|href)/.test(k)) {
    return `https://cdn.example.test/assets/${randomHex(6)}.png`;
  }
  if (/(time|date|createdat|updatedat|timestamp|expires)/.test(k)) {
    return new Date().toISOString();
  }
  if (/(city|region|location)/.test(k)) return pick(SAMPLE_CITIES);
  if (/(username|account|login)/.test(k)) return `user_${randomHex(4)}`;
  if (/(name|author|owner|nickname)/.test(k)) return pick(SAMPLE_NAMES);
  if (/(title|subject)/.test(k)) return `Sample Title #${Math.floor(100 + Math.random() * 899)}`;
  if (/(desc|description|bio|note|summary|content|message)/.test(k)) {
    return "Generated realistic payload by ApiForge Smart Mock.";
  }
  if (/(status|state)/.test(k)) return "active";
  if (/(currency)/.test(k)) return "USD";
  if (/(lang|locale)/.test(k)) return "en-US";
  if (/(id|code|sku)$/.test(k)) return `${k.slice(0, 3)}_${randomHex(6)}`;
  return typeof sample === "string" && sample.trim().length > 0 ? sample : `sample_${randomHex(4)}`;
}

function fillValue(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) {
    if (value.length === 0) return [fakeByKey(key || "item", "")];
    return value.map((item) => fillValue(item, key));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = fillValue(v, k);
    }
    return out;
  }
  return fakeByKey(key, value);
}

/** Populates empty or template JSON payloads with realistic domain-aware mock values (Apifox-style). */
export function generateSmartMockJson(rawJson: string): string {
  const trimmed = rawJson.trim();
  if (!trimmed || trimmed === "{}" || trimmed === "{\n  \n}") {
    const sample = {
      requestId: fakeUuid(),
      name: pick(SAMPLE_NAMES),
      email: `dev_${randomHex(5)}@example.test`,
      amount: Number((29.5 + Math.random() * 120).toFixed(2)),
      active: true,
      createdAt: new Date().toISOString(),
    };
    return JSON.stringify(sample, null, 2);
  }
  const parsed: unknown = JSON.parse(trimmed);
  return JSON.stringify(fillValue(parsed), null, 2);
}
