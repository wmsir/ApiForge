import { useEffect, useState } from "react";
import { applyDocumentLocale, initLocaleFromHost, useLocale } from "../i18n";
import { ohosSetWindowTheme } from "../services/ohosBridge";
import { getInitialLocale } from "../services/tauriBridge";
import type { ThemeMode } from "../types/api";

const THEME_KEY = "apiforge.theme";

function readStoredTheme(): ThemeMode {
  try {
    const val = localStorage.getItem(THEME_KEY);
    if (val === "light" || val === "eyecare" || val === "dark") return val;
  } catch {
    // ignore storage restriction
  }
  return "light";
}

export function useThemeLocale() {
  const [theme, setTheme] = useState<ThemeMode>(readStoredTheme);
  const [locale, setLocale] = useLocale();

  useEffect(() => {
    void initLocaleFromHost(getInitialLocale);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    ohosSetWindowTheme(theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore storage restriction
    }
  }, [theme]);

  useEffect(() => {
    applyDocumentLocale(locale);
  }, [locale]);

  return { theme, setTheme, locale, setLocale };
}
