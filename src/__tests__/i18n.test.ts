import { describe, expect, it } from "vitest";
import { enUS } from "../i18n/en";
import { zhCN } from "../i18n/zh";

describe("Bilingual i18n dictionary parity", () => {
  it("has identical key sets across zh-CN and en", () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(enUS).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it("has non-empty translations for every key", () => {
    for (const [k, v] of Object.entries(zhCN)) {
      expect(v.trim().length, `zh-CN.${k}`).toBeGreaterThan(0);
    }
    for (const [k, v] of Object.entries(enUS)) {
      expect(v.trim().length, `en.${k}`).toBeGreaterThan(0);
    }
  });
});
