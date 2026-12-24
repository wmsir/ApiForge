import {
  Activity,
  Command,
  Cpu,
  Crown,
  Eye,
  Gauge,
  Globe,
  Keyboard,
  Languages,
  ListChecks,
  Menu,
  Moon,
  PanelLeft,
  Radio,
  Server,
  Settings,
  ShieldCheck,
  Sun,
  Wrench,
} from "lucide-react";
import { SUPPORTED_LOCALES, type I18nDict } from "../i18n";
import type {
  EnvironmentsFile,
  LicenseStatus,
  Locale,
  ThemeMode,
  WorkbenchMode,
} from "../types/api";

interface TopBarProps {
  dict: I18nDict;
  mode: WorkbenchMode;
  onModeChange: (mode: WorkbenchMode) => void;
  environments: EnvironmentsFile;
  onActiveEnvChange: (envId: string) => void;
  onOpenEnvModal: () => void;
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
  locale: Locale;
  onLocaleChange: (locale: Locale) => void;
  license: LicenseStatus;
  onOpenLicense: () => void;
  onOpenSettings: () => void;
  onOpenCommandPalette?: () => void;
  onOpenDevTools?: () => void;
  onOpenShortcuts?: () => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  isPreview: boolean;
  mobileSidebarOpen?: boolean;
  onToggleMobileSidebar?: () => void;
}

export function TopBar({
  dict,
  mode,
  onModeChange,
  environments,
  onActiveEnvChange,
  onOpenEnvModal,
  theme,
  onThemeChange,
  locale,
  onLocaleChange,
  license,
  onOpenLicense,
  onOpenSettings,
  onOpenCommandPalette,
  onOpenDevTools,
  onOpenShortcuts,
  sidebarCollapsed = false,
  onToggleSidebar,
  isPreview,
  mobileSidebarOpen = false,
  onToggleMobileSidebar,
}: TopBarProps) {
  const isPro = license.state === "active";
  const modes: { id: WorkbenchMode; label: string; icon: typeof Globe; pro?: boolean }[] = [
    { id: "http", label: dict.modeHttp, icon: Globe },
    { id: "runner", label: dict.modeRunner, icon: ListChecks },
    { id: "stream", label: dict.modeStream, icon: Radio },
    { id: "mcp", label: dict.modeMcp, icon: Cpu },
    { id: "proxy", label: dict.modeProxy, icon: Activity, pro: true },
    { id: "mock", label: dict.modeMock, icon: Server, pro: true },
    { id: "benchmark", label: dict.modeBenchmark, icon: Gauge, pro: true },
  ];

  const cycleTheme = () => {
    const order: ThemeMode[] = ["light", "eyecare", "dark"];
    const next = order[(order.indexOf(theme) + 1) % order.length] ?? "light";
    onThemeChange(next);
  };

  const themeLabel =
    theme === "light" ? dict.themeLight : theme === "eyecare" ? dict.themeEyecare : dict.themeDark;

  return (
    <header className="h-12 shrink-0 border-b border-slate-800 bg-slate-900 px-2 xl:px-3 flex items-center justify-between gap-1.5 xl:gap-2 select-none">
      <div className="flex items-center gap-1.5 xl:gap-2.5 shrink-0">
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
        <img
          src="./app-icon.png"
          alt={dict.appName}
          title={dict.appName}
          className="w-7 h-7 rounded-lg shadow-xs shrink-0"
        />
        <div className="flex items-baseline gap-1.5 shrink-0">
          <span className="font-semibold text-sm tracking-tight text-slate-100 hidden xl:inline">
            {dict.appName}
          </span>
          <span className="text-[11px] text-slate-500 hidden 2xl:inline">{dict.appSubtitle}</span>
        </div>
        {isPreview && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-950 text-amber-400 border border-amber-500/30 font-medium hidden lg:inline">
            {dict.previewBadge}
          </span>
        )}
      </div>

      <nav className="flex items-center gap-0.5 xl:gap-1 bg-slate-950 p-0.5 xl:p-1 rounded-lg border border-slate-800 min-w-0 overflow-x-auto">
        {modes.map((m) => {
          const Icon = m.icon;
          const active = mode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              title={m.label}
              aria-current={active ? "page" : undefined}
              onClick={() => onModeChange(m.id)}
              className={`px-1.5 xl:px-2.5 py-1 rounded-md text-[11px] xl:text-xs font-medium flex items-center gap-1 xl:gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? "bg-indigo-500 text-white shadow-xs"
                  : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/70"
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{m.label}</span>
              {m.pro && !isPro && (
                <Crown
                  className={`w-3 h-3 hidden xl:inline-block shrink-0 ${active ? "text-amber-200" : "text-amber-400"}`}
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-1 xl:gap-1.5 shrink-0">
        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title={dict.commandPaletteTitle}
            aria-label={dict.commandPaletteTitle}
            className="h-7 w-7 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-indigo-400 flex items-center justify-center cursor-pointer"
          >
            <Command className="w-3.5 h-3.5" />
          </button>
        )}
        {onOpenDevTools && (
          <button
            type="button"
            onClick={onOpenDevTools}
            title={dict.devToolsTitle}
            aria-label={dict.devToolsTitle}
            className="h-7 px-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-400 flex items-center gap-1 text-xs cursor-pointer"
          >
            <Wrench className="w-3.5 h-3.5 text-amber-400" />
            <span className="hidden 2xl:inline">{dict.devToolsButton}</span>
          </button>
        )}
        <div className="flex items-center rounded-md border border-slate-700 bg-slate-950 overflow-hidden">
          <select
            aria-label={dict.environments}
            value={environments.activeId}
            onChange={(e) => onActiveEnvChange(e.target.value)}
            className="bg-transparent text-xs text-slate-200 px-1.5 xl:px-2 py-1 outline-none cursor-pointer max-w-20 xl:max-w-32"
          >
            {environments.profiles.map((p) => (
              <option key={p.id} value={p.id} className="bg-slate-900 text-slate-100">
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onOpenEnvModal}
            title={dict.environments}
            aria-label={dict.environments}
            className="px-1.5 xl:px-2 py-1 border-s border-slate-700 text-slate-400 hover:text-indigo-400 hover:bg-slate-800 text-xs cursor-pointer"
          >
            {"{{}}"}
          </button>
        </div>

        <button
          type="button"
          onClick={cycleTheme}
          title={themeLabel}
          aria-label={themeLabel}
          className="h-7 px-1.5 xl:px-2 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-400 flex items-center gap-1 text-xs cursor-pointer"
        >
          {theme === "light" ? (
            <Sun className="w-3.5 h-3.5" />
          ) : theme === "eyecare" ? (
            <Eye className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          )}
          <span className="hidden 2xl:inline">{themeLabel}</span>
        </button>

        <div className="h-7 px-1 xl:px-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 flex items-center gap-1">
          <Languages className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <select
            aria-label={dict.languageLabel}
            title={dict.languageLabel}
            value={locale}
            onChange={(e) => onLocaleChange(e.target.value as Locale)}
            className="bg-transparent text-xs text-slate-200 outline-none cursor-pointer max-w-16 xl:max-w-28"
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
          className={`h-7 px-2 xl:px-2.5 rounded-md border text-xs font-medium flex items-center gap-1 cursor-pointer ${
            isPro
              ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
              : "bg-indigo-950 text-indigo-400 border-indigo-500/40 hover:bg-indigo-500 hover:text-white"
          }`}
        >
          {isPro ? <ShieldCheck className="w-3.5 h-3.5" /> : <Crown className="w-3.5 h-3.5" />}
          <span className="hidden xl:inline">{isPro ? dict.proBadge : dict.freeBadge}</span>
        </button>

        {onOpenShortcuts && (
          <button
            type="button"
            onClick={onOpenShortcuts}
            title={dict.shortcutsTitle}
            aria-label={dict.shortcutsTitle}
            className="hidden sm:flex h-7 w-7 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-indigo-400 items-center justify-center cursor-pointer"
          >
            <Keyboard className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={onOpenSettings}
          title={dict.settings}
          aria-label={dict.settings}
          className="h-7 w-7 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-100 flex items-center justify-center cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
