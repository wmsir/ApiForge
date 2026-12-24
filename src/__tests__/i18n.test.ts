import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  fmt,
  formatNumberLocale,
  getDict,
  isRtlLocale,
  loadLocale,
  normalizeLocale,
  SUPPORTED_LOCALES,
} from "../i18n";
import { formatBytes, formatMs } from "../utils/format";

const LOCALES_DIR = path.resolve(__dirname, "../i18n/locales");

describe("17-locale i18n JSON parity, normalization & RTL", () => {
  it("supports all 17 canonical FWPT locales with native names", () => {
    expect(SUPPORTED_LOCALES).toHaveLength(17);
    const codes = SUPPORTED_LOCALES.map((l) => l.code);
    for (const code of [
      "en",
      "zh-CN",
      "zh-TW",
      "de",
      "ja",
      "hi",
      "fr",
      "ru",
      "it",
      "pt",
      "ko",
      "es",
      "tr",
      "id",
      "nl",
      "ar",
      "vi",
    ]) {
      expect(codes).toContain(code);
    }
  });

  it("has 100% key and placeholder parity across all 17 JSON files", () => {
    const en = JSON.parse(
      fs.readFileSync(path.join(LOCALES_DIR, "en.json"), "utf-8")
    ) as Record<string, string>;
    const enKeys = Object.keys(en).sort();
    const phRe = /\{\{[a-zA-Z0-9_.]+\}\}|\{[a-zA-Z0-9_.]+\}/g;

    for (const meta of SUPPORTED_LOCALES) {
      const file = path.join(LOCALES_DIR, `${meta.code}.json`);
      expect(fs.existsSync(file), `${meta.code}.json exists`).toBe(true);
      const data = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, string>;
      expect(Object.keys(data).sort(), `${meta.code} keys`).toEqual(enKeys);

      for (const k of enKeys) {
        const val = data[k] ?? "";
        expect(val.trim().length, `${meta.code}.${k} non-empty`).toBeGreaterThan(0);
        const enPh = (en[k]?.match(phRe) ?? []).sort();
        const locPh = (val.match(phRe) ?? []).sort();
        expect(locPh, `${meta.code}.${k} placeholders`).toEqual(enPh);
      }
    }
  });

  it("normalizes locales cleanly and falls back to en (never forcing zh-CN)", () => {
    expect(normalizeLocale(null)).toBe("en");
    expect(normalizeLocale("")).toBe("en");
    expect(normalizeLocale("sv-SE")).toBe("en");
    expect(normalizeLocale("unknown-XX")).toBe("en");
    expect(normalizeLocale("pt-BR")).toBe("pt");
    expect(normalizeLocale("pt_PT")).toBe("pt");
    expect(normalizeLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(normalizeLocale("zh-SG")).toBe("zh-CN");
    expect(normalizeLocale("zh-Hant-TW")).toBe("zh-TW");
    expect(normalizeLocale("zh-HK")).toBe("zh-TW");
    expect(normalizeLocale("in-ID")).toBe("id");
    expect(normalizeLocale("ar-SA")).toBe("ar");
  });

  it("detects Arabic RTL and formats placeholders & Intl numbers", () => {
    expect(isRtlLocale("ar")).toBe(true);
    expect(isRtlLocale("en")).toBe(false);
    expect(isRtlLocale("zh-CN")).toBe(false);
    expect(fmt("Saved {file} ({count})", { file: "api.yaml", count: 3 })).toBe(
      "Saved api.yaml (3)"
    );
    expect(formatNumberLocale(12345, "en")).toBe("12,345");
    expect(formatBytes(2048, "en")).toBe("2.0 KB");
    expect(formatMs(1250, "en")).toBe("1.25 s");
  });

  it("lazily loads non-bundled locales and returns localized dictionary via getDict", async () => {
    const jaDict = await loadLocale("ja");
    expect(jaDict.commandPaletteTitle).toBe("コマンドパレット");
    expect(getDict("ja").commandPaletteTitle).toBe("コマンドパレット");
  });
});
