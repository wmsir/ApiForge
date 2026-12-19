import { formatDecimalLocale, formatNumberLocale, type Locale } from "../i18n";

export const MAX_DISPLAY_CHARS = 250_000;
export const MAX_AUTO_FORMAT_CHARS = 2 * 1024 * 1024;

export interface ParsedJsonFormatResult {
  formatted: string;
  parsed: unknown;
  isJson: boolean;
}

export function parseAndFormatJson(raw: string, maxChars?: number): ParsedJsonFormatResult {
  if (maxChars !== undefined && raw.length > maxChars) {
    return { formatted: raw, parsed: null, isJson: false };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { formatted: "", parsed: null, isJson: false };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return { formatted: JSON.stringify(parsed, null, 2), parsed, isJson: true };
  } catch {
    return { formatted: raw, parsed: null, isJson: false };
  }
}

export function formatJsonSafe(raw: string): { formatted: string; isJson: boolean } {
  const { formatted, isJson } = parseAndFormatJson(raw);
  return { formatted, isJson };
}

export interface DisplaySliceResult {
  text: string;
  truncated: boolean;
  totalChars: number;
}

export function truncateForDisplay(
  text: string,
  maxChars = MAX_DISPLAY_CHARS
): DisplaySliceResult {
  if (text.length <= maxChars) {
    return { text, truncated: false, totalChars: text.length };
  }
  return {
    text: text.slice(0, maxChars),
    truncated: true,
    totalChars: text.length,
  };
}

export function filterLines(text: string, query: string): string {
  const q = query.trim().toLowerCase();
  if (!q) return text;
  return text
    .split("\n")
    .filter((line) => line.toLowerCase().includes(q))
    .join("\n");
}

export function formatBytes(bytes: number, locale?: Locale): string {
  if (!locale) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes < 1024) return `${formatNumberLocale(bytes, locale)} B`;
  if (bytes < 1024 * 1024) return `${formatDecimalLocale(bytes / 1024, 1, 1, locale)} KB`;
  return `${formatDecimalLocale(bytes / (1024 * 1024), 2, 2, locale)} MB`;
}

export function formatMs(ms: number, locale?: Locale): string {
  if (!locale) {
    if (ms < 1000) return `${Math.round(ms * 100) / 100} ms`;
    return `${(ms / 1000).toFixed(2)} s`;
  }
  if (ms < 1000) return `${formatDecimalLocale(Math.round(ms * 100) / 100, 0, 2, locale)} ms`;
  return `${formatDecimalLocale(ms / 1000, 2, 2, locale)} s`;
}

export function computePercentile(values: number[], percentile: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const clamped = Math.max(0, Math.min(100, percentile));
  const idx = Math.round((clamped / 100) * (sorted.length - 1));
  const picked = sorted[Math.min(idx, sorted.length - 1)] ?? 0;
  return Math.round(picked * 100) / 100;
}

export function computeLatencySummary(values: number[]): {
  min: number;
  avg: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
} {
  if (values.length === 0) {
    return { min: 0, avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return {
    min: round2(sorted[0] ?? 0),
    avg: round2(sum / sorted.length),
    p50: computePercentile(sorted, 50),
    p95: computePercentile(sorted, 95),
    p99: computePercentile(sorted, 99),
    max: round2(sorted[sorted.length - 1] ?? 0),
  };
}

export function methodBadgeClass(method: string): string {
  switch (method.toUpperCase()) {
    case "GET":
      return "text-emerald-400 bg-emerald-950/80 border-emerald-500/30";
    case "POST":
      return "text-indigo-400 bg-indigo-950/80 border-indigo-500/30";
    case "PUT":
    case "PATCH":
      return "text-amber-400 bg-amber-950/80 border-amber-500/30";
    case "DELETE":
      return "text-rose-400 bg-rose-950/80 border-rose-500/30";
    default:
      return "text-sky-400 bg-slate-800 border-slate-700";
  }
}

export function statusBadgeClass(status: number): string {
  if (status >= 200 && status < 300) {
    return "text-emerald-400 bg-emerald-950 border-emerald-500/40";
  }
  if (status >= 300 && status < 400) {
    return "text-sky-400 bg-slate-800 border-sky-500/40";
  }
  if (status >= 400 && status < 500) {
    return "text-amber-400 bg-amber-950 border-amber-500/40";
  }
  return "text-rose-400 bg-rose-950 border-rose-500/40";
}
