import { Check, Code2, Copy, ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { AuthConfig, EnvVariable, HttpRequestSpec, KeyValueItem } from "../../types/api";
import {
  CODE_TARGETS,
  generateCodeSnippet,
  type CodeTarget,
} from "../../utils/codeGenerator";

interface CodeSnippetModalProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  envVariables: EnvVariable[];
  collectionAuth?: AuthConfig | null;
  collectionHeaders?: KeyValueItem[] | null;
  onClose: () => void;
}

export function CodeSnippetModal({
  dict,
  request,
  envVariables,
  collectionAuth,
  collectionHeaders,
  onClose,
}: CodeSnippetModalProps) {
  const titleId = useId();
  const [target, setTarget] = useState<CodeTarget>("curl");
  const [maskSecrets, setMaskSecrets] = useState(true);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, [onClose]);

  const snippet = useMemo(
    () =>
      generateCodeSnippet(request, envVariables, target, {
        maskSecrets,
        collectionAuth,
        collectionHeaders,
      }),
    [request, envVariables, target, maskSecrets, collectionAuth, collectionHeaders]
  );

  const handleCopy = async () => {
    try {
      await copyTextToClipboard(snippet);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch {
      // ignore clipboard errors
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
        className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[84vh]"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Code2 className="w-4 h-4 text-indigo-400" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">
              {dict.codeModalTitle}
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

        <div className="px-4 pt-3 pb-2 border-b border-slate-800 space-y-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            {CODE_TARGETS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTarget(item.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                  target === item.id
                    ? "bg-indigo-500 text-white border-indigo-500"
                    : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/50"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={maskSecrets}
                onChange={(e) => setMaskSecrets(e.target.checked)}
                className="accent-indigo-500"
              />
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="font-medium">{dict.maskSecretsToggle}</span>
              <span className="text-[11px] text-slate-400 hidden sm:inline">
                — {dict.maskSecretsHint}
              </span>
            </label>

            <button
              type="button"
              onClick={() => void handleCopy()}
              className="px-3 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? dict.copied : dict.copyCode}</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-slate-950 p-4">
          <pre className="text-xs font-mono text-slate-200 leading-relaxed whitespace-pre-wrap break-all">
            {snippet}
          </pre>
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
