import { Copy, Pin, Plus, RotateCcw, X, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { isTabDirty, type RequestTab } from "../../hooks/useRequestTabs";
import type { I18nDict } from "../../i18n";
import { methodBadgeClass } from "../../utils/format";

interface TabStripProps {
  dict: I18nDict;
  tabs: RequestTab[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  onReorderTab?: (fromTabId: string, toTabId: string) => void;
  onTogglePinTab?: (tabId: string) => void;
  onReopenClosedTab?: () => void;
  canReopenTab?: boolean;
  onDuplicateTab?: (tabId: string) => void;
  onCloseOtherTabs?: (tabId: string) => void;
  onCloseSavedTabs?: () => void;
}

export function TabStrip({
  dict, tabs, activeTabId, onSelectTab, onCloseTab, onNewTab, onReorderTab,
  onTogglePinTab, onReopenClosedTab, canReopenTab = false,
  onDuplicateTab, onCloseOtherTabs, onCloseSavedTabs,
}: TabStripProps) {
  const tr = (k: string, fb: string) => (dict as Record<string, string>)[k] || fb;
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
    };
  }, [menu]);

  return (
    <div className="flex items-center border-b border-slate-800 bg-slate-950/80 px-1.5 pt-1 gap-1 overflow-x-auto shrink-0 select-none">
      {tabs.map((tab) => {
        const active = tab.tabId === activeTabId;
        const dirty = isTabDirty(tab);
        return (
          <div
            key={tab.tabId}
            draggable={Boolean(onReorderTab)}
            onDragStart={(e) => {
              setDragTabId(tab.tabId);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", tab.tabId);
            }}
            onDragOver={(e) => {
              if (!onReorderTab) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dragOverTabId !== tab.tabId) setDragOverTabId(tab.tabId);
            }}
            onDragLeave={() => { if (dragOverTabId === tab.tabId) setDragOverTabId(null); }}
            onDrop={(e) => {
              e.preventDefault();
              const fromId = dragTabId || e.dataTransfer.getData("text/plain");
              if (fromId && fromId !== tab.tabId) onReorderTab?.(fromId, tab.tabId);
              setDragTabId(null);
              setDragOverTabId(null);
            }}
            onDragEnd={() => { setDragTabId(null); setDragOverTabId(null); }}
            onAuxClick={(e) => {
              if (e.button === 1) {
                e.preventDefault();
                onCloseTab(tab.tabId);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ tabId: tab.tabId, x: Math.min(e.clientX, window.innerWidth - 180), y: e.clientY });
            }}
            className={`group flex items-center gap-1.5 max-w-52 shrink-0 rounded-t-md border border-b-0 px-2 py-1 text-xs transition-colors ${
              dragOverTabId === tab.tabId && dragTabId !== tab.tabId ? "border-s-2 border-s-indigo-400" : ""
            } ${
              active
                ? "bg-slate-900 text-slate-100 border-slate-700"
                : "bg-slate-950/40 text-slate-400 border-transparent hover:bg-slate-900/60 hover:text-slate-200"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectTab(tab.tabId)}
              className="flex items-center gap-1.5 min-w-0 flex-1 text-start cursor-pointer"
            >
              <span
                className={`text-[9px] font-mono font-bold px-1 py-0.5 rounded border shrink-0 leading-none ${methodBadgeClass(tab.request.method)}`}
              >
                {tab.request.method}
              </span>
              <span className="truncate font-medium">
                {tab.request.name.trim() || dict.newRequest}
              </span>
              {dirty && (
                <span
                  title={dict.unsavedChanges}
                  aria-label={dict.unsavedChanges}
                  className="w-1.5 h-1.5 rounded-full bg-indigo-400 shrink-0"
                />
              )}
            </button>
            {tab.pinned ? (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onTogglePinTab?.(tab.tabId); }}
                title={tr("tabUnpin", "Unpin Tab")}
                className="p-0.5 rounded text-amber-400 hover:bg-slate-800 cursor-pointer shrink-0"
              >
                <Pin className="w-3 h-3" />
              </button>
            ) : (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onCloseTab(tab.tabId); }}
              title={dict.closeTab}
              aria-label={dict.closeTab}
              className="p-0.5 rounded text-slate-500 hover:text-slate-100 hover:bg-slate-800 opacity-70 group-hover:opacity-100 cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
            )}
          </div>
        );
      })}

      <button
        type="button"
        onClick={onNewTab}
        title={dict.newTab}
        aria-label={dict.newTab}
        className="p-1.5 mb-0.5 rounded-md text-slate-400 hover:text-indigo-400 hover:bg-slate-900 cursor-pointer shrink-0"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
      {onReopenClosedTab && canReopenTab && (
        <button
          type="button"
          onClick={onReopenClosedTab}
          title={`${tr("tabReopenClosed", "Reopen Closed Tab")} (Ctrl+Shift+T)`}
          className="p-1.5 mb-0.5 rounded-md text-slate-400 hover:text-emerald-400 hover:bg-slate-900 cursor-pointer shrink-0"
        >
          <RotateCcw className="w-3 h-3" />
        </button>
      )}
      {onDuplicateTab && (
        <button
          type="button"
          onClick={() => onDuplicateTab(activeTabId)}
          title={dict.tabDuplicate}
          aria-label={dict.tabDuplicate}
          className="p-1.5 mb-0.5 rounded-md text-slate-500 hover:text-indigo-400 hover:bg-slate-900 cursor-pointer shrink-0"
        >
          <Copy className="w-3 h-3" />
        </button>
      )}
      {onCloseOtherTabs && tabs.length > 1 && (
        <button
          type="button"
          onClick={() => onCloseOtherTabs(activeTabId)}
          title={dict.tabCloseOthers}
          aria-label={dict.tabCloseOthers}
          className="p-1.5 mb-0.5 rounded-md text-slate-500 hover:text-rose-400 hover:bg-slate-900 cursor-pointer shrink-0"
        >
          <XCircle className="w-3 h-3" />
        </button>
      )}

      {menu && (
        <div
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-50 w-44 rounded-lg border border-slate-700 bg-slate-900 shadow-2xl py-1 text-xs"
        >
          {onTogglePinTab && (
            <button
              type="button"
              onClick={() => { onTogglePinTab(menu.tabId); setMenu(null); }}
              className="w-full px-3 py-1.5 text-start text-amber-300 hover:bg-slate-800 cursor-pointer"
            >
              {tabs.find((t) => t.tabId === menu.tabId)?.pinned ? tr("tabUnpin", "Unpin Tab") : tr("tabPin", "Pin Tab")}
            </button>
          )}
          {onDuplicateTab && (
            <button
              type="button"
              onClick={() => { onDuplicateTab(menu.tabId); setMenu(null); }}
              className="w-full px-3 py-1.5 text-start text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              {dict.tabDuplicate}
            </button>
          )}
          <button
            type="button"
            onClick={() => { onCloseTab(menu.tabId); setMenu(null); }}
            className="w-full px-3 py-1.5 text-start text-slate-200 hover:bg-slate-800 cursor-pointer"
          >
            {dict.closeTab}
          </button>
          {onCloseOtherTabs && tabs.length > 1 && (
            <button
              type="button"
              onClick={() => { onCloseOtherTabs(menu.tabId); setMenu(null); }}
              className="w-full px-3 py-1.5 text-start text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              {dict.tabCloseOthers}
            </button>
          )}
          {onCloseSavedTabs && tabs.length > 1 && (
            <button
              type="button"
              onClick={() => { onCloseSavedTabs(); setMenu(null); }}
              className="w-full px-3 py-1.5 text-start text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              {dict.tabCloseSaved}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
