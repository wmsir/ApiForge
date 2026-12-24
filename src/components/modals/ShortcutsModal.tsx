import { Keyboard, X } from "lucide-react";
import { useId } from "react";
import type { I18nDict } from "../../i18n";

interface ShortcutsModalProps {
  dict: I18nDict;
  onClose: () => void;
}

const isMac =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? "⌘" : "Ctrl";

export function ShortcutsModal({ dict, onClose }: ShortcutsModalProps) {
  const titleId = useId();
  const groups = [
    {
      title: dict.shortcutsGroupGeneral,
      items: [
        { keys: `${MOD} + Shift + P`, desc: dict.shortcutCommandPalette },
        { keys: `${MOD} + K`, desc: dict.shortcutSearchSidebar },
        { keys: `${MOD} + B`, desc: dict.shortcutToggleSidebar },
        { keys: `${MOD} + Shift + D`, desc: dict.shortcutOpenToolkit },
        { keys: `${MOD} + /`, desc: dict.shortcutOpenShortcuts },
      ],
    },
    {
      title: dict.shortcutsGroupRequest,
      items: [
        { keys: `${MOD} + Enter`, desc: dict.shortcutSend },
        { keys: `${MOD} + S`, desc: dict.shortcutSave },
        { keys: `${MOD} + T`, desc: dict.shortcutNewTab },
        { keys: `${MOD} + W`, desc: dict.shortcutCloseTab },
        { keys: `${MOD} + N`, desc: dict.shortcutNewRequest },
      ],
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-indigo-400" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">
              {dict.shortcutsTitle}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.close}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[76vh] overflow-y-auto">
          {groups.map((group) => (
            <div key={group.title} className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                {group.title}
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 divide-y divide-slate-800/70">
                {group.items.map((item) => (
                  <div
                    key={item.keys}
                    className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="text-slate-200">{item.desc}</span>
                    <kbd className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[11px] font-mono text-indigo-300 whitespace-nowrap shrink-0">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="px-4 py-2.5 border-t border-slate-800 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            {dict.close}
          </button>
        </div>
      </div>
    </div>
  );
}
