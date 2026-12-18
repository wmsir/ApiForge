import { X } from "lucide-react";
import { useId, useState } from "react";
import type { I18nDict } from "../../i18n";

interface ImportModalProps {
  dict: I18nDict;
  onImportCurl: (cmd: string) => Promise<void>;
  onImportSpec: (raw: string) => Promise<void>;
  onClose: () => void;
}

export function ImportModal({ dict, onImportCurl, onImportSpec, onClose }: ImportModalProps) {
  const titleId = useId();
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    if (!raw.trim()) return;
    setBusy(true);
    try {
      await fn();
      onClose();
    } finally {
      setBusy(false);
    }
  };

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
        className="w-full max-w-2xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <h3 id={titleId} className="text-sm font-semibold text-slate-100">
            {dict.importTitle}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.close}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <textarea
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
            rows={12}
            placeholder={dict.importPlaceholder}
            aria-label={dict.importTitle}
            className="w-full p-3 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 cursor-pointer"
            >
              {dict.cancel}
            </button>
            <button
              type="button"
              disabled={busy || !raw.trim()}
              onClick={() => void run(() => onImportCurl(raw))}
              className="px-3 py-1.5 text-xs rounded-md border border-indigo-500/50 bg-indigo-950 text-indigo-300 font-semibold disabled:opacity-40 cursor-pointer"
            >
              {dict.importAsCurl}
            </button>
            <button
              type="button"
              disabled={busy || !raw.trim()}
              onClick={() => void run(() => onImportSpec(raw))}
              className="px-3.5 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold disabled:opacity-40 cursor-pointer"
            >
              {dict.importAsSpec}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
