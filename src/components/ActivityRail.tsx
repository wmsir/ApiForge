import {
  Activity,
  Blocks,
  Cpu,
  Crown,
  Gauge,
  GitBranch,
  Globe,
  Keyboard,
  ListChecks,
  Radio,
  Server,
  Settings,
  Users,
  Wrench,
} from "lucide-react";
import type { I18nDict } from "../i18n";
import type { LicenseStatus, WorkbenchMode } from "../types/api";

interface ActivityRailProps {
  dict: I18nDict;
  mode: WorkbenchMode;
  onModeChange: (mode: WorkbenchMode) => void;
  license: LicenseStatus;
  onOpenDevTools: () => void;
  onOpenGitSync: () => void;
  onOpenPlugins: () => void;
  onOpenTeamHub: () => void;
  onOpenShortcuts: () => void;
  onOpenSettings: () => void;
}

export function ActivityRail({
  dict,
  mode,
  onModeChange,
  license,
  onOpenDevTools,
  onOpenGitSync,
  onOpenPlugins,
  onOpenTeamHub,
  onOpenShortcuts,
  onOpenSettings,
}: ActivityRailProps) {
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

  return (
    <nav
      aria-label={dict.appName}
      className="hidden md:flex w-14 shrink-0 border-e border-slate-800 bg-slate-900 flex-col items-center justify-between py-2 select-none"
    >
      <div className="flex flex-col items-center gap-1 w-full px-1">
        {modes.map((m) => {
          const Icon = m.icon;
          const active = mode === m.id;
          return (
            <button
              key={m.id}
              type="button"
              title={m.label}
              aria-label={m.label}
              aria-current={active ? "page" : undefined}
              onClick={() => onModeChange(m.id)}
              className={`relative w-full py-1.5 px-0.5 rounded-lg flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                active
                  ? "bg-indigo-950 text-indigo-400"
                  : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/70"
              }`}
            >
              {active && (
                <span className="absolute start-0 top-1.5 bottom-1.5 w-0.5 rounded-e bg-indigo-500" />
              )}
              <div className="relative">
                <Icon className="w-4 h-4" />
                {m.pro && !isPro && (
                  <Crown className="w-2.5 h-2.5 text-amber-400 absolute -top-1.5 -end-2" />
                )}
              </div>
              <span className="text-[9px] leading-tight font-medium truncate max-w-full px-0.5">
                {m.label}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center gap-1 w-full px-1 pt-2 border-t border-slate-800/80">
        <button
          type="button"
          onClick={onOpenTeamHub}
          title={(dict as Record<string, string>).teamHubTitle || "Team Hub"}
          aria-label={(dict as Record<string, string>).teamHubTitle || "Team Hub"}
          className="w-full py-1.5 rounded-lg text-slate-400 hover:text-sky-400 hover:bg-slate-800/70 flex flex-col items-center gap-0.5 cursor-pointer"
        >
          <Users className="w-4 h-4" />
          <span className="text-[9px] leading-tight truncate max-w-full px-0.5">
            {(dict as Record<string, string>).teamHubNavLabel || "Team"}
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenGitSync}
          title={(dict as Record<string, string>).gitSyncTitle || "Git Sync"}
          aria-label={(dict as Record<string, string>).gitSyncTitle || "Git Sync"}
          className="w-full py-1.5 rounded-lg text-slate-400 hover:text-emerald-400 hover:bg-slate-800/70 flex flex-col items-center gap-0.5 cursor-pointer"
        >
          <GitBranch className="w-4 h-4" />
          <span className="text-[9px] leading-tight truncate max-w-full px-0.5">Git</span>
        </button>
        <button
          type="button"
          onClick={onOpenPlugins}
          title={(dict as Record<string, string>).pluginsTitle || "Plugins"}
          aria-label={(dict as Record<string, string>).pluginsTitle || "Plugins"}
          className="w-full py-1.5 rounded-lg text-slate-400 hover:text-violet-400 hover:bg-slate-800/70 flex flex-col items-center gap-0.5 cursor-pointer"
        >
          <Blocks className="w-4 h-4" />
          <span className="text-[9px] leading-tight truncate max-w-full px-0.5">
            {(dict as Record<string, string>).pluginsNavLabel || "Plugins"}
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenDevTools}
          title={dict.devToolsTitle}
          aria-label={dict.devToolsTitle}
          className="w-full py-1.5 rounded-lg text-slate-400 hover:text-amber-400 hover:bg-slate-800/70 flex flex-col items-center gap-0.5 cursor-pointer"
        >
          <Wrench className="w-4 h-4" />
          <span className="text-[9px] leading-tight truncate max-w-full px-0.5">
            {dict.devToolsButton}
          </span>
        </button>
        <button
          type="button"
          onClick={onOpenShortcuts}
          title={dict.shortcutsTitle}
          aria-label={dict.shortcutsTitle}
          className="w-full py-1.5 rounded-lg text-slate-400 hover:text-indigo-400 hover:bg-slate-800/70 flex items-center justify-center cursor-pointer"
        >
          <Keyboard className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          title={dict.settings}
          aria-label={dict.settings}
          className="w-full py-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 flex items-center justify-center cursor-pointer"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </nav>
  );
}
