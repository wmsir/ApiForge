import {
  Activity,
  Crown,
  Eye,
  Gauge,
  Globe,
  Languages,
  ListChecks,
  Moon,
  Radio,
  Server,
  Settings,
  ShieldCheck,
  Sun,
} from "lucide-react";
import type { I18nDict } from "../i18n";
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
  isPreview: boolean;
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
  isPreview,
}: TopBarProps) {
  const isPro = license.state === "active";
  const modes: { id: WorkbenchMode; label: string; icon: typeof Globe; pro?: boolean }[] = [
    { id: "http", label: dict.modeHttp, icon: Globe },
    { id: "runner", label: dict.modeRunner, icon: ListChecks },
    { id: "stream", label: dict.modeStream, icon: Radio },
    { id: "proxy", label: dict.modeProxy, icon: Activity, pro: true },
    { id: "mock", label: dict.modeMock, icon: Server, pro: true },
    { id: "benchmark", label: dict.modeBenchmark, icon: Gauge, pro: true },
  ];

  const cycleTheme = () => {
    const order: ThemeMode[] = ["light", "eyecare", "dark"];
    const next = order[(order.indexOf(theme) + 1) % order.length] ?? "light";
    onThemeChange(next);
  };

  return (
    <header className="h-12 shrink-0 border-b border-slate-800 bg-slate-900 px-3 flex items-center justify-between gap-2 select-none">
      <div className="flex items-center gap-2.5 min-w-0">
        <img
          src="./app-icon.png"
          alt="ApiForge"
          className="w-7 h-7 rounded-lg shadow-xs shrink-0"
        />
        <div className="flex items-baseline gap-1.5 shrink-0">
          <span className="font-semibold text-sm tracking-tight text-slate-100">
            {dict.appName}
          </span>
          <span className="text-[11px] text-slate-500 hidden xl:inline">{dict.appSubtitle}</span>
        </div>
        {isPreview && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-950 text-amber-400 border border-amber-500/30 font-medium">
            {dict.previewBadge}
          </span>
        )}
      </div>

      <nav className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 overflow-x-auto">
        {modes.map((m) => {
          const Icon = m.icon;
          const active = mode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => onModeChange(m.id)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                active
                  ? "bg-indigo-500 text-white shadow-xs"
                  : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/70"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{m.label}</span>
              {m.pro && !isPro && (
                <Crown className={`w-3 h-3 ${active ? "text-amber-200" : "text-amber-400"}`} />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex items-center gap-1.5 shrink-0">
        <div className="flex items-center rounded-md border border-slate-700 bg-slate-950 overflow-hidden">
          <select
            aria-label={dict.environments}
            value={environments.activeId}
            onChange={(e) => onActiveEnvChange(e.target.value)}
            className="bg-transparent text-xs text-slate-200 px-2 py-1 outline-none cursor-pointer"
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
            className="px-2 py-1 border-l border-slate-700 text-slate-400 hover:text-indigo-400 hover:bg-slate-800 text-xs cursor-pointer"
          >
            {"{{}}"}
          </button>
        </div>

        <button
          type="button"
          onClick={cycleTheme}
          title={
            theme === "light"
              ? dict.themeLight
              : theme === "eyecare"
                ? dict.themeEyecare
                : dict.themeDark
          }
          className="h-7 px-2 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-400 flex items-center gap-1 text-xs cursor-pointer"
        >
          {theme === "light" ? (
            <Sun className="w-3.5 h-3.5" />
          ) : theme === "eyecare" ? (
            <Eye className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          )}
          <span className="hidden 2xl:inline">
            {theme === "light"
              ? dict.themeLight
              : theme === "eyecare"
                ? dict.themeEyecare
                : dict.themeDark}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onLocaleChange(locale === "zh-CN" ? "en" : "zh-CN")}
          title="Switch Language"
          className="h-7 px-2 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-400 flex items-center gap-1 text-xs cursor-pointer"
        >
          <Languages className="w-3.5 h-3.5" />
          <span>{locale === "zh-CN" ? "EN" : "中文"}</span>
        </button>

        <button
          type="button"
          onClick={onOpenLicense}
          className={`h-7 px-2.5 rounded-md border text-xs font-medium flex items-center gap-1 cursor-pointer ${
            isPro
              ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
              : "bg-indigo-950 text-indigo-400 border-indigo-500/40 hover:bg-indigo-500 hover:text-white"
          }`}
        >
          {isPro ? <ShieldCheck className="w-3.5 h-3.5" /> : <Crown className="w-3.5 h-3.5" />}
          <span>{isPro ? dict.proBadge : dict.freeBadge}</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title={dict.settings}
          className="h-7 w-7 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-100 flex items-center justify-center cursor-pointer"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
