import { Cookie, FolderOpen, GitBranch, Keyboard, PanelLeft, Terminal, Wrench } from "lucide-react";
import type { I18nDict } from "../i18n";
import { StatusBarProxyPill } from "./StatusBarProxyPill";

interface StatusBarProps {
  dict: I18nDict;
  consoleCount: number;
  consoleErrors: number;
  consoleOpen: boolean;
  onToggleConsole: () => void;
  cookieCount: number;
  onOpenCookieJar: () => void;
  workspacePath: string;
  onChooseWorkspace: () => void;
  onOpenGitSync: () => void;
  activeEnvName: string;
  globalsCount: number;
  onOpenEnvModal: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenDevTools: () => void;
  onOpenShortcuts: () => void;
  proxyCapturedCount?: number;
  onOpenProxy?: () => void;
  onNotify?: (msg: string) => void;
  appVersion?: string;
}

export function StatusBar({
  dict,
  consoleCount,
  consoleErrors,
  consoleOpen,
  onToggleConsole,
  cookieCount,
  onOpenCookieJar,
  workspacePath,
  onChooseWorkspace,
  onOpenGitSync,
  activeEnvName,
  globalsCount,
  onOpenEnvModal,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenDevTools,
  onOpenShortcuts,
  proxyCapturedCount,
  onOpenProxy,
  onNotify,
  appVersion = "0.9.0",
}: StatusBarProps) {
  return (
    <footer className="h-7 shrink-0 border-t border-slate-800 bg-slate-900 px-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-400 select-none">
      <div className="flex items-center gap-2 min-w-0">
        <button
          type="button"
          onClick={onToggleConsole}
          aria-pressed={consoleOpen}
          className={`px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors ${
            consoleOpen
              ? "bg-indigo-500 text-white"
              : "hover:bg-slate-800 hover:text-slate-100"
          }`}
        >
          <Terminal className="w-3 h-3" />
          <span>{dict.statusBarConsole}</span>
          {consoleCount > 0 && (
            <span
              className={`px-1 rounded-full font-mono text-[10px] ${
                consoleErrors > 0
                  ? "bg-rose-500/20 text-rose-300"
                  : consoleOpen
                    ? "bg-white/20 text-white"
                    : "bg-slate-800 text-slate-300"
              }`}
            >
              {consoleCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenCookieJar}
          className="px-1.5 py-0.5 rounded hover:bg-slate-800 hover:text-slate-100 flex items-center gap-1 cursor-pointer"
        >
          <Cookie className="w-3 h-3 text-amber-400" />
          <span>{dict.cookieJarButton}</span>
          {cookieCount > 0 && <span className="font-mono text-indigo-400">({cookieCount})</span>}
        </button>

        <button
          type="button"
          onClick={onOpenGitSync}
          title={(dict as Record<string, string>).gitSyncTitle || "Git Sync"}
          className="px-1.5 py-0.5 rounded hover:bg-slate-800 hover:text-emerald-300 flex items-center gap-1 cursor-pointer"
        >
          <GitBranch className="w-3 h-3 text-emerald-400 shrink-0" />
          <span className="hidden sm:inline">Git</span>
        </button>

        <button
          type="button"
          onClick={onChooseWorkspace}
          title={workspacePath}
          className="hidden lg:flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-800 hover:text-slate-200 max-w-64 truncate cursor-pointer"
        >
          <FolderOpen className="w-3 h-3 text-indigo-400 shrink-0" />
          <span className="truncate font-mono text-[10px]">{workspacePath}</span>
        </button>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <StatusBarProxyPill
          dict={dict}
          capturedCount={proxyCapturedCount}
          onOpenProxy={onOpenProxy}
          onNotify={onNotify}
        />
        <button
          type="button"
          onClick={onOpenEnvModal}
          className="hidden sm:flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-800 hover:text-slate-100 cursor-pointer"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
          <span>{activeEnvName}</span>
          {globalsCount > 0 && (
            <span className="text-[10px] font-mono text-slate-500">+{globalsCount}G</span>
          )}
        </button>
        <button
          type="button"
          onClick={onOpenDevTools}
          title={dict.devToolsTitle}
          className="px-1.5 py-0.5 rounded hover:bg-slate-800 hover:text-amber-300 flex items-center gap-1 cursor-pointer"
        >
          <Wrench className="w-3 h-3" />
          <span className="hidden xl:inline">{dict.devToolsButton}</span>
        </button>
        <button
          type="button"
          onClick={onOpenShortcuts}
          title={dict.shortcutsTitle}
          className="hidden sm:flex px-1.5 py-0.5 rounded hover:bg-slate-800 hover:text-slate-100 items-center gap-1 cursor-pointer"
        >
          <Keyboard className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={onToggleSidebar}
          title={dict.toggleSidebar}
          aria-pressed={!sidebarCollapsed}
          className="hidden md:flex px-1.5 py-0.5 rounded hover:bg-slate-800 hover:text-indigo-400 items-center cursor-pointer"
        >
          <PanelLeft className="w-3 h-3" />
        </button>
        <span className="font-mono text-[10px] text-slate-500 hidden sm:inline">v{appVersion}</span>
      </div>
    </footer>
  );
}
