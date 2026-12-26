import { validateJsonAgainstSchema } from "./schemaValidator";
import { createCryptoJsShim } from "./scriptCryptoShim";
import { createCheerioShim, createXml2JsShim } from "./scriptMarkupShim";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

function splitPath(path: string | string[]): string[] {
  if (Array.isArray(path)) return path.map(String);
  return String(path).replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
}

function createLodashShim() {
  const get = (obj: unknown, path: string | string[], fallback?: unknown): unknown => {
    let cur: unknown = obj;
    for (const seg of splitPath(path)) {
      if (cur === null || cur === undefined || typeof cur !== "object") return fallback;
      cur = (cur as Record<string, unknown>)[seg];
    }
    return cur === undefined ? fallback : cur;
  };
  const set = (obj: Obj, path: string | string[], value: unknown): Obj => {
    const segs = splitPath(path);
    let cur: Obj = obj;
    for (let i = 0; i < segs.length - 1; i++) {
      const k = segs[i]!;
      if (!isObj(cur[k])) cur[k] = {};
      cur = cur[k] as Obj;
    }
    const last = segs[segs.length - 1];
    if (last !== undefined) cur[last] = value;
    return obj;
  };
  const merge = (target: Obj, ...sources: Obj[]): Obj => {
    for (const src of sources) {
      if (!isObj(src)) continue;
      for (const [k, v] of Object.entries(src)) {
        target[k] = isObj(v) && isObj(target[k]) ? merge({ ...(target[k] as Obj) }, v) : structuredClone(v);
      }
    }
    return target;
  };
  const words = (s: string) => String(s).replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^a-zA-Z0-9]+/).filter(Boolean);
  return {
    get, set,
    has: (obj: unknown, path: string | string[]) => get(obj, path, Symbol.for("nf")) !== Symbol.for("nf"),
    pick: (obj: Obj, keys: string[]) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]])),
    omit: (obj: Obj, keys: string[]) => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k))),
    merge, cloneDeep: <T>(v: T): T => structuredClone(v), isEqual: deepEqual,
    isEmpty: (v: unknown) => v == null || (typeof v === "string" || Array.isArray(v) ? v.length === 0 : isObj(v) ? Object.keys(v).length === 0 : true),
    uniq: <T>(arr: T[]) => Array.from(new Set(arr)),
    uniqBy: <T>(arr: T[], fn: string | ((x: T) => unknown)) => {
      const seen = new Set<unknown>();
      return arr.filter((x) => { const k = typeof fn === "function" ? fn(x) : get(x, fn); if (seen.has(k)) return false; seen.add(k); return true; });
    },
    flatten: <T>(arr: T[][]) => arr.flat(),
    chunk: <T>(arr: T[], size = 1) => {
      const out: T[][] = [];
      const n = Math.max(1, Math.floor(size));
      for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
      return out;
    },
    groupBy: <T>(arr: T[], fn: string | ((x: T) => unknown)) => {
      const out: Record<string, T[]> = {};
      for (const x of arr) { const k = String(typeof fn === "function" ? fn(x) : get(x, fn)); (out[k] ??= []).push(x); }
      return out;
    },
    keyBy: <T>(arr: T[], fn: string | ((x: T) => unknown)) => {
      const out: Record<string, T> = {};
      for (const x of arr) out[String(typeof fn === "function" ? fn(x) : get(x, fn))] = x;
      return out;
    },
    sortBy: <T>(arr: T[], fn: string | ((x: T) => unknown)) => [...arr].sort((a, b) => {
      const ka = typeof fn === "function" ? fn(a) : get(a, fn);
      const kb = typeof fn === "function" ? fn(b) : get(b, fn);
      return String(ka) < String(kb) ? -1 : String(ka) > String(kb) ? 1 : 0;
    }),
    sum: (arr: number[]) => arr.reduce((a, b) => a + Number(b), 0),
    mean: (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + Number(b), 0) / arr.length : 0),
    compact: <T>(arr: T[]) => arr.filter(Boolean),
    camelCase: (s: string) => words(s).map((w, i) => (i === 0 ? w.toLowerCase() : w[0]!.toUpperCase() + w.slice(1).toLowerCase())).join(""),
    snakeCase: (s: string) => words(s).map((w) => w.toLowerCase()).join("_"),
    kebabCase: (s: string) => words(s).map((w) => w.toLowerCase()).join("-"),
    capitalize: (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1).toLowerCase() : ""),
    range: (start: number, end?: number, step = 1) => {
      const s = end === undefined ? 0 : start;
      const e = end === undefined ? start : end;
      const out: number[] = [];
      for (let i = s; step > 0 ? i < e : i > e; i += step) out.push(i);
      return out;
    },
  };
}

interface DayWrap {
  format(fmt?: string): string;
  add(amount: number, unit: string): DayWrap;
  subtract(amount: number, unit: string): DayWrap;
  unix(): number;
  valueOf(): number;
  toISOString(): string;
  toDate(): Date;
  isBefore(other: unknown): boolean;
  isAfter(other: unknown): boolean;
  diff(other: unknown, unit?: string): number;
  isValid(): boolean;
}

function unitMs(unit: string): number {
  const u = unit.replace(/s$/, "").toLowerCase();
  if (u === "d" || u === "day") return 86_400_000;
  if (u === "h" || u === "hour") return 3_600_000;
  if (u === "m" || u === "minute") return 60_000;
  if (u === "s" || u === "second") return 1_000;
  if (u === "w" || u === "week") return 604_800_000;
  return 1;
}

function createDayjsShim() {
  const toMs = (inp?: unknown): number => {
    if (inp === undefined) return Date.now();
    if (inp && typeof inp === "object" && typeof (inp as DayWrap).valueOf === "function") return Number((inp as DayWrap).valueOf());
    return new Date(inp as string | number | Date).getTime();
  };
  const wrap = (ms: number): DayWrap => ({
    format(fmt = "YYYY-MM-DDTHH:mm:ssZ"): string {
      const d = new Date(ms);
      const p2 = (n: number) => String(n).padStart(2, "0");
      const map: Record<string, string> = {
        YYYY: String(d.getFullYear()), YY: String(d.getFullYear()).slice(-2),
        MM: p2(d.getMonth() + 1), M: String(d.getMonth() + 1),
        DD: p2(d.getDate()), D: String(d.getDate()),
        HH: p2(d.getHours()), H: String(d.getHours()),
        mm: p2(d.getMinutes()), m: String(d.getMinutes()),
        ss: p2(d.getSeconds()), s: String(d.getSeconds()),
        SSS: String(d.getMilliseconds()).padStart(3, "0"),
        X: String(Math.floor(ms / 1000)), x: String(ms), Z: "Z",
      };
      return fmt.replace(/YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss|s|SSS|X|x|Z/g, (t) => map[t] ?? t);
    },
    add(amount: number, unit: string): DayWrap {
      const u = unit.replace(/s$/, "").toLowerCase();
      const d = new Date(ms);
      if (u === "year" || u === "y") { d.setFullYear(d.getFullYear() + amount); return wrap(d.getTime()); }
      if (u === "month") { d.setMonth(d.getMonth() + amount); return wrap(d.getTime()); }
      return wrap(ms + amount * unitMs(unit));
    },
    subtract(amount: number, unit: string): DayWrap { return this.add(-amount, unit); },
    unix: () => Math.floor(ms / 1000),
    valueOf: () => ms,
    toISOString: () => new Date(ms).toISOString(),
    toDate: () => new Date(ms),
    isBefore: (other: unknown) => ms < toMs(other),
    isAfter: (other: unknown) => ms > toMs(other),
    diff: (other: unknown, unit = "millisecond") => Math.trunc((ms - toMs(other)) / unitMs(unit)),
    isValid: () => !Number.isNaN(ms),
  });
  return Object.assign((inp?: unknown) => wrap(toMs(inp)), {
    unix: (sec: number) => wrap(sec * 1000),
    utc: (inp?: unknown) => wrap(toMs(inp)),
  });
}

function generateUuidV4(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

class AjvShim {
  errors: Array<{ path: string; message: string }> | null = null;
  compile(schema: Record<string, unknown>) {
    const validator = Object.assign(
      (data: unknown): boolean => {
        const issues = validateJsonAgainstSchema(data, schema);
        validator.errors = issues.length > 0 ? issues : null;
        this.errors = validator.errors;
        return issues.length === 0;
      },
      { errors: null as Array<{ path: string; message: string }> | null }
    );
    return validator;
  }
  validate(schema: Record<string, unknown>, data: unknown): boolean {
    return this.compile(schema)(data);
  }
}

export function createScriptRequire(): (modName: string) => unknown {
  const lodash = createLodashShim();
  const dayjs = createDayjsShim();
  const cryptoJs = createCryptoJsShim();
  const uuid = {
    v4: generateUuidV4,
    NIL: "00000000-0000-0000-0000-000000000000",
    validate: (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s),
  };
  const registry: Record<string, unknown> = {
    lodash, _: lodash, dayjs, moment: dayjs, "crypto-js": cryptoJs, cryptojs: cryptoJs,
    uuid, ajv: AjvShim, xml2js: createXml2JsShim(), cheerio: createCheerioShim(),
  };
  return (modName: string): unknown => {
    const key = String(modName).trim().toLowerCase();
    if (key in registry) return registry[key];
    throw new Error(`Module "${modName}" is not available in ApiForge script sandbox`);
  };
}
