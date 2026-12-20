import { AlertTriangle, X } from "lucide-react";
import { useEffect, useId } from "react";
import type { I18nDict } from "../../i18n";

export interface ConfirmDialogState {
  title?: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
}

interface ConfirmModalProps extends ConfirmDialogState {
  dict: I18nDict;
  onCancel: () => void;
}

export function ConfirmModal({
  dict,
  title,
  message,
  detail,
  confirmLabel,
  destructive = true,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle
              className={`w-4 h-4 shrink-0 ${destructive ? "text-rose-400" : "text-amber-400"}`}
            />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">
              {title ?? dict.confirmTitle}
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label={dict.close}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div id={descId} className="p-4 space-y-2 text-xs text-slate-200">
          <p className="leading-relaxed">{message}</p>
          {detail && (
            <div className="px-2.5 py-1.5 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] text-slate-400 break-all">
              {detail}
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-slate-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 hover:text-slate-100 cursor-pointer"
          >
            {dict.cancel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            autoFocus
            className={`px-3.5 py-1.5 text-xs rounded-md text-white font-semibold cursor-pointer ${
              destructive ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"
            }`}
          >
            {confirmLabel ?? dict.confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
