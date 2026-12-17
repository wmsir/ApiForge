import type { Locale } from "../types/api";
import { enUS } from "./en";
import type { I18nDict } from "./types";
import { zhCN } from "./zh";

export const dictionaries: Record<Locale, I18nDict> = {
  "zh-CN": zhCN,
  en: enUS,
};

export function getDict(locale: Locale): I18nDict {
  return dictionaries[locale] ?? zhCN;
}

export type { I18nDict };
