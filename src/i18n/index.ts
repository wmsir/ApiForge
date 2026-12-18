import { useEffect, useState } from "react";
import enLocale from "./locales/en.json";
import zhCNLocale from "./locales/zh-CN.json";

export type Locale =
  | "en"
  | "zh-CN"
  | "zh-TW"
  | "de"
  | "ja"
  | "hi"
  | "fr"
  | "ru"
  | "it"
  | "pt"
  | "ko"
  | "es"
  | "tr"
  | "id"
  | "nl"
  | "ar"
  | "vi";

export interface LocaleMeta {
  code: Locale;
  nativeName: string;
  dir: "ltr" | "rtl";
}

export const SUPPORTED_LOCALES: readonly LocaleMeta[] = [
  { code: "en", nativeName: "English", dir: "ltr" },
  { code: "zh-CN", nativeName: "简体中文", dir: "ltr" },
  { code: "zh-TW", nativeName: "繁體中文", dir: "ltr" },
  { code: "de", nativeName: "Deutsch", dir: "ltr" },
  { code: "ja", nativeName: "日本語", dir: "ltr" },
  { code: "hi", nativeName: "हिन्दी", dir: "ltr" },
  { code: "fr", nativeName: "Français", dir: "ltr" },
  { code: "ru", nativeName: "Русский", dir: "ltr" },
  { code: "it", nativeName: "Italiano", dir: "ltr" },
  { code: "pt", nativeName: "Português", dir: "ltr" },
  { code: "ko", nativeName: "한국어", dir: "ltr" },
  { code: "es", nativeName: "Español", dir: "ltr" },
  { code: "tr", nativeName: "Türkçe", dir: "ltr" },
  { code: "id", nativeName: "Bahasa Indonesia", dir: "ltr" },
  { code: "nl", nativeName: "Nederlands", dir: "ltr" },
  { code: "ar", nativeName: "العربية", dir: "rtl" },
  { code: "vi", nativeName: "Tiếng Việt", dir: "ltr" },
] as const;

export type I18nDict = typeof enLocale;

const LOADED_BUNDLES: Partial<Record<Locale, I18nDict>> = {
  en: enLocale,
  "zh-CN": zhCNLocale,
};

const LOCALE_LOADERS: Partial<Record<Locale, () => Promise<{ default: I18nDict }>>> = {
  "zh-TW": () => import("./locales/zh-TW.json"),
  de: () => import("./locales/de.json"),
  ja: () => import("./locales/ja.json"),
  hi: () => import("./locales/hi.json"),
  fr: () => import("./locales/fr.json"),
  ru: () => import("./locales/ru.json"),
  it: () => import("./locales/it.json"),
  pt: () => import("./locales/pt.json"),
  ko: () => import("./locales/ko.json"),
  es: () => import("./locales/es.json"),
  tr: () => import("./locales/tr.json"),
  id: () => import("./locales/id.json"),
  nl: () => import("./locales/nl.json"),
  ar: () => import("./locales/ar.json"),
  vi: () => import("./locales/vi.json"),
};

const INFLIGHT_LOADS = new Map<Locale, Promise<I18nDict>>();
const TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const NUM_FORMATTERS = new Map<string, Intl.NumberFormat>();
const DECIMAL_FORMATTERS = new Map<string, Intl.NumberFormat>();

const VALID_SET = new Set<string>(SUPPORTED_LOCALES.map((l) => l.code));
export const LS_LOCALE_KEY = "apiforge.locale";
const listeners = new Set<() => void>();

export function isRtlLocale(loc: Locale): boolean {
  return loc === "ar";
}

export function normalizeLocale(raw?: string | null): Locale {
  if (!raw) return "en";
  const cleaned = raw.trim().replace(/_/g, "-");
  if (!cleaned) return "en";
  if (VALID_SET.has(cleaned)) return cleaned as Locale;
  const lower = cleaned.toLowerCase();
  if (lower === "zh" || lower.startsWith("zh-hans") || lower === "zh-cn" || lower === "zh-sg") {
    return "zh-CN";
  }
  if (lower.startsWith("zh-hant") || lower === "zh-tw" || lower === "zh-hk" || lower === "zh-mo") {
    return "zh-TW";
  }
  if (lower.startsWith("zh")) return "zh-CN";
  const base = lower.split("-")[0] ?? "";
  if (base === "in") return "id";
  if (VALID_SET.has(base)) return base as Locale;
  return "en";
}

function hasSavedLocale(): boolean {
  try {
    return typeof localStorage !== "undefined" && Boolean(localStorage.getItem(LS_LOCALE_KEY));
  } catch {
    return false;
  }
}

export function detectDefaultLocale(): Locale {
  try {
    if (typeof localStorage !== "undefined") {
      const saved = localStorage.getItem(LS_LOCALE_KEY);
      if (saved) return normalizeLocale(saved);
    }
  } catch {
    // ignore storage errors
  }
  if (typeof navigator !== "undefined") {
    const list =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : [navigator.language];
    for (const item of list) {
      if (!item) continue;
      const mapped = normalizeLocale(item);
      if (mapped !== "en" || item.toLowerCase().startsWith("en")) return mapped;
    }
  }
  return "en";
}

export function applyDocumentLocale(loc: Locale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = loc;
  document.documentElement.dir = isRtlLocale(loc) ? "rtl" : "ltr";
}

let currentLocale: Locale = detectDefaultLocale();
applyDocumentLocale(currentLocale);

export function getLocale(): Locale {
  return currentLocale;
}

function notifyListeners(): void {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore
    }
  });
}

function broadcast(loc: Locale): void {
  currentLocale = loc;
  applyDocumentLocale(loc);
  notifyListeners();
}

export async function loadLocale(loc: Locale): Promise<I18nDict> {
  const existing = LOADED_BUNDLES[loc];
  if (existing) return existing;
  const loader = LOCALE_LOADERS[loc];
  if (!loader) return enLocale;
  const pending = INFLIGHT_LOADS.get(loc);
  if (pending) return pending;
  const promise = loader()
    .then((mod) => {
      LOADED_BUNDLES[loc] = mod.default;
      INFLIGHT_LOADS.delete(loc);
      if (currentLocale === loc) notifyListeners();
      return mod.default;
    })
    .catch(() => {
      INFLIGHT_LOADS.delete(loc);
      return enLocale;
    });
  INFLIGHT_LOADS.set(loc, promise);
  return promise;
}

if (!LOADED_BUNDLES[currentLocale]) {
  void loadLocale(currentLocale);
}

export function setLocale(loc: string): void {
  const next = normalizeLocale(loc);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LS_LOCALE_KEY, next);
    }
  } catch {
    // ignore storage errors
  }
  broadcast(next);
  if (!LOADED_BUNDLES[next]) {
    void loadLocale(next);
  }
}

let hostInitDone = false;

export async function initLocaleFromHost(fetcher: () => Promise<string | null>): Promise<void> {
  if (hostInitDone || hasSavedLocale()) return;
  hostInitDone = true;
  try {
    const raw = await fetcher();
    if (raw && !hasSavedLocale()) {
      const next = normalizeLocale(raw);
      await loadLocale(next);
      if (next !== currentLocale) broadcast(next);
    }
  } catch {
    // ignore host init failures
  }
}

export function useLocale(): [Locale, (loc: string) => void] {
  const [, setTick] = useState(0);
  useEffect(() => {
    const cb = () => setTick((t) => t + 1);
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  }, []);
  return [currentLocale, setLocale];
}

export function getDict(loc: Locale = currentLocale): I18nDict {
  return LOADED_BUNDLES[loc] ?? enLocale;
}

export function fmt(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k: string) => String(params[k] ?? ""));
}

export function formatNumberLocale(value: number, loc: Locale = currentLocale): string {
  try {
    let formatter = NUM_FORMATTERS.get(loc);
    if (!formatter) {
      formatter = new Intl.NumberFormat(loc);
      NUM_FORMATTERS.set(loc, formatter);
    }
    return formatter.format(value);
  } catch {
    return String(value);
  }
}

export function formatDecimalLocale(
  value: number,
  minDigits: number,
  maxDigits: number,
  loc: Locale = currentLocale
): string {
  const key = `${loc}:${minDigits}:${maxDigits}`;
  try {
    let formatter = DECIMAL_FORMATTERS.get(key);
    if (!formatter) {
      formatter = new Intl.NumberFormat(loc, {
        minimumFractionDigits: minDigits,
        maximumFractionDigits: maxDigits,
      });
      DECIMAL_FORMATTERS.set(key, formatter);
    }
    return formatter.format(value);
  } catch {
    return value.toFixed(maxDigits);
  }
}

export function formatTimeLocale(value: Date | number | string, loc: Locale = currentLocale): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value ?? "");
  try {
    let formatter = TIME_FORMATTERS.get(loc);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat(loc, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      TIME_FORMATTERS.set(loc, formatter);
    }
    return formatter.format(d);
  } catch {
    return d.toISOString().slice(11, 19);
  }
}
