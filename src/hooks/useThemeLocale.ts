import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { applyDocumentLocale, initLocaleFromHost, useLocale } from "../i18n";
import { isTauriRuntime, ohosSetWindowTheme } from "../services/ohosBridge";
import { getInitialLocale } from "../services/tauriBridge";
import type { ThemeMode } from "../types/api";

const THEME_KEY = "apiforge.theme";
const THEME_BG: Record<ThemeMode, string> = {
  light: "#faf8ff",
  eyecare: "#edf3e8",
  dark: "#11131c",
};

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
    const root = document.documentElement;
    root.setAttribute("data-theme", theme);
    root.style.backgroundColor = THEME_BG[theme];
    root.style.colorScheme = theme === "dark" ? "dark" : "light";
    ohosSetWindowTheme(theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore storage restriction
    }
  }, [theme]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let revealed = false;
    const reveal = () => {
      if (revealed) return;
      revealed = true;
      void getCurrentWindow()
        .show()
        .catch(() => undefined);
    };
    const immediateTimer = setTimeout(reveal, 0);
    const fallbackTimer = setTimeout(reveal, 600);
    return () => {
      clearTimeout(immediateTimer);
      clearTimeout(fallbackTimer);
    };
  }, []);

  useEffect(() => {
    applyDocumentLocale(locale);
  }, [locale]);

  return { theme, setTheme, locale, setLocale };
}
