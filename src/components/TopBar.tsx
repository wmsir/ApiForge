import {
  Crown, Eye, Languages, Menu, Moon, PanelLeft, Replace, Search, Settings, ShieldCheck, Sun,
} from "lucide-react";
import { SUPPORTED_LOCALES, type I18nDict } from "../i18n";
import type {
  EnvironmentsFile,
  LicenseStatus,
  Locale,
  ThemeMode,
  WorkbenchMode,
} from "../types/api";
import { EnvQuickLookPopover } from "./EnvQuickLookPopover";

interface TopBarProps {
  dict: I18nDict;
  mode: WorkbenchMode;
  onModeChange: (mode: WorkbenchMode) => void;
  environments: EnvironmentsFile;
  onActiveEnvChange: (envId: string) => void;
  onQuickSaveVar: (scope: "env" | "global", key: string, value: string) => Promise<void>;
  onOpenEnvModal: () => void;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  license: LicenseStatus;
  onOpenLicense: () => void;
  onOpenSettings: () => void;
  onOpenCommandPalette?: () => void;
  onOpenGlobalFind?: () => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  isPreview: boolean;
  mobileSidebarOpen?: boolean;
  onToggleMobileSidebar?: () => void;
  onNotify: (msg: string) => void;
}

export function TopBar({
  dict,
  mode,
  onModeChange,
  environments,
  onActiveEnvChange,
  onQuickSaveVar,
  onOpenEnvModal,
  theme,
  onThemeChange,
  locale,
  onLocaleChange,
  license,
  onOpenLicense,
  onOpenSettings,
  onOpenCommandPalette,
  onOpenGlobalFind,
  sidebarCollapsed = false,
  onToggleSidebar,
  isPreview,
  mobileSidebarOpen = false,
  onToggleMobileSidebar,
  onNotify,
}: TopBarProps) {
  const isPro = license.state === "active";
  const modes: { id: WorkbenchMode; label: string }[] = [
    { id: "http", label: dict.modeHttp },
    { id: "runner", label: dict.modeRunner },
    { id: "stream", label: dict.modeStream },
    { id: "mcp", label: dict.modeMcp },
    { id: "proxy", label: dict.modeProxy },
    { id: "mock", label: dict.modeMock },
    { id: "benchmark", label: dict.modeBenchmark },
  ];

  const cycleTheme = () => {
    const order: ThemeMode[] = ["light", "eyecare", "dark"];
    const next = order[(order.indexOf(theme) + 1) % order.length] ?? "light";
    onThemeChange(next);
  };

  const themeLabel =
    theme === "light" ? dict.themeLight : theme === "eyecare" ? dict.themeEyecare : dict.themeDark;

  return (
    <header className="h-11 shrink-0 border-b border-slate-800 bg-slate-900 px-2.5 flex items-center justify-between gap-2 select-none">
      <div className="flex items-center gap-2 shrink-0">
        {onToggleMobileSidebar && (
          <button
            type="button"
            onClick={onToggleMobileSidebar}
            title={dict.collections}
            aria-label={dict.collections}
            aria-expanded={mobileSidebarOpen}
            className="md:hidden h-7 w-7 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-400 flex items-center justify-center shrink-0 cursor-pointer"
          >
            <Menu className="w-4 h-4" />
          </button>
        )}
        {onToggleSidebar && (
          <button
            type="button"
            onClick={onToggleSidebar}
            title={dict.toggleSidebar}
            aria-label={dict.toggleSidebar}
            aria-pressed={!sidebarCollapsed}
            className={`hidden md:flex h-7 w-7 rounded-md border bg-slate-950 items-center justify-center shrink-0 cursor-pointer ${
              sidebarCollapsed
                ? "border-indigo-500/60 text-indigo-400"
                : "border-slate-700 text-slate-400 hover:text-indigo-400"
            }`}
          >
            <PanelLeft className="w-3.5 h-3.5" />
          </button>
        )}
        <img src="./app-icon.png" alt={dict.appName} className="w-6 h-6 rounded-md shadow-xs shrink-0" />
        <div className="flex items-baseline gap-1.5 shrink-0">
          <span className="font-semibold text-sm tracking-tight text-slate-100">{dict.appName}</span>
          <span className="text-[11px] text-slate-500 hidden xl:inline">{dict.appSubtitle}</span>
        </div>
        {isPreview && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-950 text-amber-400 border border-amber-500/30 font-medium hidden lg:inline">
            {dict.previewBadge}
          </span>
        )}
        <select
          aria-label={dict.appName}
          value={mode}
          onChange={(e) => onModeChange(e.target.value as WorkbenchMode)}
          className="md:hidden h-7 px-2 rounded-md border border-slate-700 bg-slate-950 text-xs font-medium text-indigo-400 outline-none"
        >
          {modes.map((m) => (
            <option key={m.id} value={m.id} className="bg-slate-900 text-slate-100">
              {m.label}
            </option>
          ))}
        </select>
      </div>

      {onOpenCommandPalette && (
        <div className="hidden sm:flex flex-1 max-w-md items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenCommandPalette}
          className="flex-1 h-7 px-2.5 rounded-lg border border-slate-800 bg-slate-950 hover:border-indigo-500/50 text-xs text-slate-400 flex items-center justify-between gap-2 cursor-pointer transition-colors"
        >
          <span className="flex items-center gap-1.5 truncate">
            <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span className="truncate">{dict.commandPalettePlaceholder}</span>
          </span>
          <kbd className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-400 shrink-0">
            Ctrl+Shift+P
          </kbd>
        </button>
        {onOpenGlobalFind && (
          <button
            type="button"
            onClick={onOpenGlobalFind}
            title={`${(dict as Record<string, string>).globalFindTitle || "Global Find & Replace"} (Ctrl+Shift+F)`}
            className="h-7 px-2 rounded-lg border border-slate-800 bg-slate-950 hover:border-indigo-500/50 text-slate-400 hover:text-indigo-300 flex items-center gap-1 text-xs cursor-pointer shrink-0"
          >
            <Replace className="w-3.5 h-3.5" />
          </button>
        )}
        </div>
      )}

      <div className="flex items-center gap-1.5 shrink-0">
        <div className="flex items-center rounded-md border border-slate-700 bg-slate-950">
          <select
            aria-label={dict.environments}
            value={environments.activeId}
            onChange={(e) => onActiveEnvChange(e.target.value)}
            className="bg-transparent text-xs text-slate-200 px-2 py-1 outline-none cursor-pointer max-w-28"
          >
            {environments.profiles.map((p) => (
              <option key={p.id} value={p.id} className="bg-slate-900 text-slate-100">
                {p.name}
              </option>
            ))}
          </select>
          <EnvQuickLookPopover
            dict={dict}
            environments={environments}
            onQuickSaveVar={onQuickSaveVar}
            onOpenEnvModal={onOpenEnvModal}
            onNotify={onNotify}
          />
          <button
            type="button"
            onClick={onOpenEnvModal}
            title={dict.environments}
            aria-label={dict.environments}
            className="px-1.5 py-1 border-s border-slate-700 text-slate-400 hover:text-indigo-400 hover:bg-slate-800 text-xs cursor-pointer rounded-e-md"
          >
            {"{{}}"}
          </button>
        </div>

        <button
          type="button"
          onClick={cycleTheme}
          title={themeLabel}
          aria-label={themeLabel}
          className="h-7 px-2 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-400 flex items-center gap-1 text-xs cursor-pointer"
        >
          {theme === "light" ? (
            <Sun className="w-3.5 h-3.5" />
          ) : theme === "eyecare" ? (
            <Eye className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          )}
          <span className="hidden lg:inline">{themeLabel}</span>
        </button>

        <div className="h-7 px-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 flex items-center gap-1">
          <Languages className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <select
            aria-label={dict.languageLabel}
            title={dict.languageLabel}
            value={locale}
            onChange={(e) => onLocaleChange(e.target.value as Locale)}
            className="bg-transparent text-xs text-slate-200 outline-none cursor-pointer max-w-24"
          >
            {SUPPORTED_LOCALES.map((loc) => (
              <option key={loc.code} value={loc.code} className="bg-slate-900 text-slate-100">
                {loc.nativeName}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={onOpenLicense}
          title={isPro ? dict.proBadge : dict.freeBadge}
          className={`h-7 px-2.5 rounded-md border text-xs font-medium flex items-center gap-1 cursor-pointer ${
            isPro
              ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
              : "bg-indigo-950 text-indigo-400 border-indigo-500/40 hover:bg-indigo-500 hover:text-white"
          }`}
        >
          {isPro ? <ShieldCheck className="w-3.5 h-3.5" /> : <Crown className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">{isPro ? dict.proBadge : dict.freeBadge}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title={dict.settings}
          aria-label={dict.settings}
          className="md:hidden h-7 w-7 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-100 flex items-center justify-center cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
