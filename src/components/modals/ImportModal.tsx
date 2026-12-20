import { FolderOpen, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";

interface ImportModalProps {
  dict: I18nDict;
  initialContent?: string;
  onImportCurl: (cmd: string) => Promise<void>;
  onImportSpec: (raw: string) => Promise<void>;
  onClose: () => void;
}

export function ImportModal({
  dict,
  initialContent = "",
  onImportCurl,
  onImportSpec,
  onClose,
}: ImportModalProps) {
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [raw, setRaw] = useState(initialContent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialContent) {
      setRaw(initialContent);
      setError(null);
    }
  }, [initialContent]);

  const run = async (fn: () => Promise<void>) => {
    if (!raw.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      setRaw(text);
    } catch (err) {
      setError(extractErrorMessage(err));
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
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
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
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.yaml,.yml,.har,.txt"
            onChange={(e) => {
              const file = e.target.files?.[0];
              void handleFileChange(file);
              e.target.value = "";
            }}
            className="hidden"
          />
          <textarea
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              if (error) setError(null);
            }}
            rows={12}
            placeholder={dict.importPlaceholder}
            aria-label={dict.importTitle}
            className="w-full p-3 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
          {error && (
            <div
              role="alert"
              className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 text-xs font-mono break-all"
            >
              {error}
            </div>
          )}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 hover:text-indigo-400 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5 text-indigo-400" />
              <span>{dict.importFromFile}</span>
            </button>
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
    </div>
  );
}
