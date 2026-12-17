import { useEffect, useState } from "react";
import type { Locale, ThemeMode } from "../types/api";

const THEME_KEY = "apiforge.theme";
const LOCALE_KEY = "apiforge.locale";

function readStoredTheme(): ThemeMode {
  try {
    const val = localStorage.getItem(THEME_KEY);
    if (val === "light" || val === "eyecare" || val === "dark") return val;
  } catch {
    // ignore storage restriction
  }
  return "light";
}

function readStoredLocale(): Locale {
  try {
    const val = localStorage.getItem(LOCALE_KEY);
    if (val === "zh-CN" || val === "en") return val;
  } catch {
    // ignore
  }
  return "zh-CN";
}

export function useThemeLocale() {
  const [theme, setTheme] = useState<ThemeMode>(readStoredTheme);
  const [locale, setLocale] = useState<Locale>(readStoredLocale);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      localStorage.setItem(LOCALE_KEY, locale);
    } catch {
      // ignore
    }
  }, [locale]);

  return { theme, setTheme, locale, setLocale };
}
