import {
  ArrowLeftRight, ArrowRightLeft, BookmarkPlus, Cookie, Copy, Crosshair, FileCode2, FolderOpen, Link2, Pencil, Repeat,
  Send, ShieldBan, Sparkles,
} from "lucide-react";
import type { ComponentType } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { ProxyTrafficEntry } from "../../types/api";
import type { ProxyContextAction } from "../../types/v090";
import { methodBadgeClass } from "../../utils/format";

export interface ProxyTrafficContextMenuProps {
  dict: I18nDict;
  entry: ProxyTrafficEntry;
  x: number;
  y: number;
  onAction: (action: ProxyContextAction, entry: ProxyTrafficEntry) => void;
  onClose: () => void;
}

interface MenuItemSpec {
  action: ProxyContextAction;
  labelKey: string;
  fallback: string;
  icon: ComponentType<{ className?: string }>;
  tone?: "default" | "accent" | "danger";
}

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

const MENU_GROUPS: readonly (readonly MenuItemSpec[])[] = [
  [
    { action: "compose", labelKey: "proxyCtxCompose", fallback: "Compose & Replay", icon: Send, tone: "accent" },
    { action: "repeat_advanced", labelKey: "proxyCtxRepeat", fallback: "Repeat Advanced...", icon: Repeat },
    { action: "focus_host", labelKey: "proxyCtxFocusHost", fallback: "Focus Host", icon: Crosshair },
    { action: "pin_diff", labelKey: "proxyPinForDiff", fallback: "Pin for Diff", icon: ArrowLeftRight },
  ],
  [
    { action: "copy_url", labelKey: "proxyCtxCopyUrl", fallback: "Copy URL", icon: Link2 },
    { action: "copy_curl", labelKey: "copyCurl", fallback: "Copy cURL", icon: Copy },
    { action: "copy_response", labelKey: "proxyCtxCopyResp", fallback: "Copy Response Body", icon: FileCode2 },
  ],
  [
    { action: "save_collection", labelKey: "saveToCollection", fallback: "Save to Collection", icon: BookmarkPlus },
    { action: "save_mock", labelKey: "saveAsMock", fallback: "Save as Mock", icon: Sparkles },
    { action: "sync_cookies", labelKey: "proxyCtxSyncCookies", fallback: "Sync Cookies to Jar", icon: Cookie },
  ],
  [
    { action: "rewrite_rule", labelKey: "proxyCtxRewriteRule", fallback: "Create Rewrite Rule", icon: Pencil },
    { action: "map_local", labelKey: "proxyCtxMapLocal", fallback: "Map Local File...", icon: FolderOpen },
    { action: "map_remote", labelKey: "proxyCtxMapRemote", fallback: "Map Remote URL...", icon: ArrowRightLeft },
    { action: "block_host", labelKey: "proxyCtxBlockHost", fallback: "Block Host", icon: ShieldBan, tone: "danger" },
  ],
];

const MARGIN = 8;
const EST_W = 236;
const EST_H = 388;

function clampCoords(x: number, y: number, width: number, height: number): { left: number; top: number } {
  if (typeof window === "undefined") return { left: Math.max(MARGIN, x), top: Math.max(MARGIN, y) };
  const maxX = Math.max(MARGIN, window.innerWidth - width - MARGIN);
  const maxY = Math.max(MARGIN, window.innerHeight - height - MARGIN);
  return {
    left: Math.min(Math.max(MARGIN, x), maxX),
    top: Math.min(Math.max(MARGIN, y), maxY),
  };
}

function getEntrySubtitle(entry: ProxyTrafficEntry): string {
  if (entry.host?.trim()) return entry.host.trim();
  try {
    return new URL(entry.url).host || entry.url;
  } catch {
    return entry.url;
  }
}

export function ProxyTrafficContextMenu({
  dict,
  entry,
  x,
  y,
  onAction,
  onClose,
}: ProxyTrafficContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() => clampCoords(x, y, EST_W, EST_H));

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) {
      setPos(clampCoords(x, y, EST_W, EST_H));
      return;
    }
    const rect = el.getBoundingClientRect();
    setPos(clampCoords(x, y, rect.width || EST_W, rect.height || EST_H));
  }, [x, y, entry.id]);

  useEffect(() => {
    const firstBtn = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    firstBtn?.focus();

    const handlePointerDown = (ev: MouseEvent | TouchEvent) => {
      const target = ev.target;
      if (menuRef.current && target instanceof Node && !menuRef.current.contains(target)) {
        onClose();
      }
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" || ev.key === "Tab") {
        ev.preventDefault();
        onClose();
        return;
      }
      if (!menuRef.current) return;
      const items = Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      if (items.length === 0) return;
      const curIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        items[(curIdx + 1) % items.length]?.focus();
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        items[(curIdx - 1 + items.length) % items.length]?.focus();
      } else if (ev.key === "Home") {
        ev.preventDefault();
        items[0]?.focus();
      } else if (ev.key === "End") {
        ev.preventDefault();
        items[items.length - 1]?.focus();
      }
    };

    const handleResize = () => onClose();

    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("touchstart", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleResize);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("touchstart", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [onClose]);

  const subtitle = useMemo(() => getEntrySubtitle(entry), [entry]);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={tr(dict, "proxyCtxMenuLabel", "Captured request actions")}
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      className="fixed z-50 w-60 max-w-[calc(100vw-16px)] rounded-xl border border-slate-700/90 bg-slate-900/98 shadow-2xl shadow-slate-950/80 py-1.5 text-xs select-none backdrop-blur-md"
    >
      <div className="px-2.5 py-1.5 border-b border-slate-800 flex items-center gap-1.5">
        <span className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(entry.method)}`}>
          {entry.method}
        </span>
        <span className="font-mono text-[11px] text-slate-300 truncate" title={entry.url}>
          {subtitle}
        </span>
      </div>

      {MENU_GROUPS.map((group, gIdx) => (
        <div
          key={gIdx}
          role="group"
          className={gIdx > 0 ? "mt-1 pt-1 border-t border-slate-800/90 px-1" : "pt-1 px-1"}
        >
          {group.map((item) => {
            const Icon = item.icon;
            const toneCls =
              item.tone === "danger"
                ? "text-rose-300 hover:bg-rose-950/70 hover:text-rose-200 focus-visible:bg-rose-950/70 focus-visible:text-rose-200"
                : item.tone === "accent"
                  ? "text-indigo-200 hover:bg-indigo-950/80 hover:text-indigo-100 focus-visible:bg-indigo-950/80 focus-visible:text-indigo-100"
                  : "text-slate-200 hover:bg-slate-800/90 hover:text-white focus-visible:bg-indigo-950/70 focus-visible:text-indigo-100";
            const iconCls =
              item.tone === "danger"
                ? "text-rose-400"
                : item.tone === "accent"
                  ? "text-indigo-400"
                  : "text-slate-400";
            return (
              <button
                key={item.action}
                type="button"
                role="menuitem"
                onClick={() => {
                  onAction(item.action, entry);
                  onClose();
                }}
                className={`w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-left transition-colors outline-none cursor-pointer ${toneCls}`}
              >
                <Icon className={`w-3.5 h-3.5 shrink-0 ${iconCls}`} />
                <span className="truncate font-medium">{tr(dict, item.labelKey, item.fallback)}</span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
