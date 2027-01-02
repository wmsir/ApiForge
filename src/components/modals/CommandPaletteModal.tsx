import {
  Activity,
  Clock,
  Cpu,
  Gauge,
  Globe,
  Keyboard,
  Layers,
  ListChecks,
  PanelLeft,
  Radio,
  Search,
  Server,
  Settings,
  Sun,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { I18nDict } from "../../i18n";
import type {
  CollectionFile,
  EnvironmentsFile,
  HistoryEntry,
  HttpRequestSpec,
  ProxyTrafficEntry,
  ThemeMode,
  WorkbenchMode,
} from "../../types/api";
import { methodBadgeClass } from "../../utils/format";
import { buildProPaletteItems, getProPaletteItemIcon } from "./CommandPaletteProxySection";

interface PaletteItem {
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  badge?: string;
  icon: ReactNode;
  run: () => void;
}

interface CommandPaletteModalProps {
  dict: I18nDict;
  collections: CollectionFile[];
  history: HistoryEntry[];
  environments: EnvironmentsFile;
  proxyEntries?: ProxyTrafficEntry[];
  onSelectProxyEntry?: (entry: ProxyTrafficEntry) => void;
  onToggleSystemProxy?: () => void;
  onOpenEnvMatrix?: () => void;
  onSelectRequest: (collectionId: string, req: HttpRequestSpec) => void;
  onSelectHistory: (entry: HistoryEntry) => void;
  onSelectEnv: (envId: string) => void;
  onSelectMode: (mode: WorkbenchMode) => void;
  onSelectTheme: (theme: ThemeMode) => void;
  onAction: (
    action:
      | "new_tab"
      | "reopen_tab"
      | "new_request"
      | "global_find"
      | "tls_inspect"
      | "import"
      | "env_modal"
      | "cookie_jar"
      | "toolkit"
      | "shortcuts"
      | "settings"
      | "toggle_sidebar"
  ) => void;
  onClose: () => void;
}

export function CommandPaletteModal({
  dict,
  collections,
  history,
  environments,
  proxyEntries,
  onSelectProxyEntry,
  onToggleSystemProxy,
  onOpenEnvMatrix,
  onSelectRequest,
  onSelectHistory,
  onSelectEnv,
  onSelectMode,
  onSelectTheme,
  onAction,
  onClose,
}: CommandPaletteModalProps) {
  const titleId = useId();
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    for (const col of collections) {
      for (const req of col.requests) {
        list.push({
          id: `req-${col.id}-${req.id}`,
          kind: dict.commandKindEndpoint,
          title: req.name || dict.newRequest,
          subtitle: `${col.name} · ${req.url}`,
          badge: req.method,
          icon: <Globe className="w-3.5 h-3.5 text-indigo-400" />,
          run: () => onSelectRequest(col.id, req),
        });
      }
    }

    const modeDefs: { id: WorkbenchMode; label: string; icon: ReactNode }[] = [
      { id: "http", label: dict.modeHttp, icon: <Globe className="w-3.5 h-3.5 text-indigo-400" /> },
      { id: "runner", label: dict.modeRunner, icon: <ListChecks className="w-3.5 h-3.5 text-emerald-400" /> },
      { id: "stream", label: dict.modeStream, icon: <Radio className="w-3.5 h-3.5 text-sky-400" /> },
      { id: "mcp", label: dict.modeMcp, icon: <Cpu className="w-3.5 h-3.5 text-violet-400" /> },
      { id: "proxy", label: dict.modeProxy, icon: <Activity className="w-3.5 h-3.5 text-amber-400" /> },
      { id: "mock", label: dict.modeMock, icon: <Server className="w-3.5 h-3.5 text-emerald-400" /> },
      { id: "benchmark", label: dict.modeBenchmark, icon: <Gauge className="w-3.5 h-3.5 text-rose-400" /> },
    ];
    for (const m of modeDefs) {
      list.push({
        id: `mode-${m.id}`,
        kind: dict.commandKindMode,
        title: m.label,
        subtitle: m.id.toUpperCase(),
        icon: m.icon,
        run: () => onSelectMode(m.id),
      });
    }

    for (const env of environments.profiles) {
      list.push({
        id: `env-${env.id}`,
        kind: dict.commandKindEnv,
        title: env.name,
        subtitle: `${env.variables.length} vars${env.id === environments.activeId ? " ✓" : ""}`,
        icon: <Layers className="w-3.5 h-3.5 text-emerald-400" />,
        run: () => onSelectEnv(env.id),
      });
    }

    const actionItems: PaletteItem[] = [
      { id: "act-global-find", kind: dict.commandKindAction, title: (dict as Record<string, string>).globalFindTitle || "Global Find & Replace", subtitle: "Ctrl/⌘ + Shift + F", icon: <Search className="w-3.5 h-3.5 text-indigo-400" />, run: () => onAction("global_find") },
      { id: "act-reopen-tab", kind: dict.commandKindAction, title: (dict as Record<string, string>).tabReopenClosed || "Reopen Closed Tab", subtitle: "Ctrl/⌘ + Shift + T", icon: <Clock className="w-3.5 h-3.5 text-emerald-400" />, run: () => onAction("reopen_tab") },
      { id: "act-tls-inspect", kind: dict.commandKindAction, title: (dict as Record<string, string>).tlsInspectTitle || "Inspect TLS Certificate", subtitle: "SSL/TLS Chain · SAN · Expiry", icon: <Globe className="w-3.5 h-3.5 text-emerald-400" />, run: () => onAction("tls_inspect") },
      { id: "act-new-tab", kind: dict.commandKindAction, title: dict.newTab, subtitle: "Ctrl/⌘ + T", icon: <Globe className="w-3.5 h-3.5 text-indigo-400" />, run: () => onAction("new_tab") },
      { id: "act-new-req", kind: dict.commandKindAction, title: dict.newRequest, subtitle: "Ctrl/⌘ + N", icon: <Globe className="w-3.5 h-3.5 text-indigo-400" />, run: () => onAction("new_request") },
      { id: "act-toolkit", kind: dict.commandKindAction, title: dict.devToolsTitle, subtitle: "JWT / JSON → Types / Base64 / URL", icon: <Wrench className="w-3.5 h-3.5 text-amber-400" />, run: () => onAction("toolkit") },
      { id: "act-sidebar", kind: dict.commandKindAction, title: dict.toggleSidebar, subtitle: "Ctrl/⌘ + B", icon: <PanelLeft className="w-3.5 h-3.5 text-indigo-400" />, run: () => onAction("toggle_sidebar") },
      { id: "act-import", kind: dict.commandKindAction, title: dict.importSpec, subtitle: "cURL / Postman / OpenAPI / Swagger / HAR", icon: <Globe className="w-3.5 h-3.5 text-emerald-400" />, run: () => onAction("import") },
      { id: "act-env", kind: dict.commandKindAction, title: dict.envTitle, subtitle: "{{variable}}", icon: <Layers className="w-3.5 h-3.5 text-indigo-400" />, run: () => onAction("env_modal") },
      { id: "act-cookie", kind: dict.commandKindAction, title: dict.cookieJarTitle, subtitle: dict.cookieJarButton, icon: <Globe className="w-3.5 h-3.5 text-amber-400" />, run: () => onAction("cookie_jar") },
      { id: "act-shortcuts", kind: dict.commandKindAction, title: dict.shortcutsTitle, subtitle: "Ctrl/⌘ + /", icon: <Keyboard className="w-3.5 h-3.5 text-indigo-400" />, run: () => onAction("shortcuts") },
      { id: "act-settings", kind: dict.commandKindAction, title: dict.settingsTitle, subtitle: dict.settings, icon: <Settings className="w-3.5 h-3.5 text-slate-400" />, run: () => onAction("settings") },
    ];
    list.push(...actionItems);

    const themes: { id: ThemeMode; label: string }[] = [
      { id: "light", label: dict.themeLight },
      { id: "eyecare", label: dict.themeEyecare },
      { id: "dark", label: dict.themeDark },
    ];
    for (const th of themes) {
      list.push({
        id: `theme-${th.id}`,
        kind: dict.commandKindTheme,
        title: th.label,
        subtitle: th.id,
        icon: <Sun className="w-3.5 h-3.5 text-amber-400" />,
        run: () => onSelectTheme(th.id),
      });
    }

    for (const h of history.slice(0, 15)) {
      list.push({
        id: `hist-${h.id}`,
        kind: dict.commandKindHistory,
        title: h.url,
        subtitle: `HTTP ${h.status} · ${h.durationMs} ms`,
        badge: h.method,
        icon: <Clock className="w-3.5 h-3.5 text-slate-400" />,
        run: () => onSelectHistory(h),
      });
    }

    const proItems: PaletteItem[] = buildProPaletteItems({
      dict,
      query,
      proxyEntries,
      onSelectProxyEntry,
      onToggleSystemProxy,
      onOpenEnvMatrix,
    }).map((item) => ({
      ...item,
      icon: getProPaletteItemIcon(item.id),
    }));

    if (!q) return [...proItems.slice(0, 4), ...list].slice(0, 22);
    const filteredBase = list.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.subtitle.toLowerCase().includes(q) ||
        it.kind.toLowerCase().includes(q) ||
        (it.badge?.toLowerCase().includes(q) ?? false)
    );
    return [...proItems, ...filteredBase].slice(0, 26);
  }, [query, collections, history, environments, proxyEntries, dict, onSelectRequest, onSelectHistory, onSelectEnv, onSelectMode, onSelectTheme, onAction, onSelectProxyEntry, onToggleSystemProxy, onOpenEnvMatrix]);

  useEffect(() => setSelectedIdx(0), [query]);
  useEffect(() => {
    itemRefs.current[selectedIdx]?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[11vh] p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-3.5 py-2.5 border-b border-slate-800 bg-slate-950/60 flex items-center gap-2.5">
          <Search className="w-4 h-4 text-indigo-400 shrink-0" />
          <span id={titleId} className="sr-only">
            {dict.commandPaletteTitle}
          </span>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" && items.length > 0) {
                e.preventDefault();
                setSelectedIdx((i) => (i + 1) % items.length);
              } else if (e.key === "ArrowUp" && items.length > 0) {
                e.preventDefault();
                setSelectedIdx((i) => (i - 1 + items.length) % items.length);
              } else if (e.key === "Enter") {
                const target = items[selectedIdx] ?? items[0];
                if (target) {
                  e.preventDefault();
                  onClose();
                  target.run();
                }
              }
            }}
            placeholder={dict.commandPalettePlaceholder}
            aria-label={dict.commandPaletteTitle}
            className="flex-1 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-500"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.close}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto divide-y divide-slate-800/60">
          {items.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">{dict.commandPaletteEmpty}</div>
          ) : (
            items.map((item, idx) => (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => {
                  onClose();
                  item.run();
                }}
                className={`w-full px-3.5 py-2 flex items-center gap-2.5 text-start cursor-pointer transition-colors ${
                  idx === selectedIdx ? "bg-indigo-950/70 text-slate-100" : "hover:bg-slate-800/60 text-slate-200"
                }`}
              >
                <span className="shrink-0">{item.icon}</span>
                {item.badge && (
                  <span
                    className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(item.badge)}`}
                  >
                    {item.badge}
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium truncate">{item.title}</div>
                  <div className="text-[11px] font-mono text-slate-400 truncate">{item.subtitle}</div>
                </div>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400 shrink-0">
                  {item.kind}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
