import { Check, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { Locale } from "../../types/api";
import { DYNAMIC_VAR_SPECS } from "../../utils/interpolation";

interface DynamicVarPopoverProps {
  dict: I18nDict;
  locale: Locale;
  onSelect?: (token: string) => void;
  align?: "left" | "right";
}

function getDynamicVarLabel(dict: I18nDict, token: string, fallback: string): string {
  switch (token) {
    case "{{$uuid}}":
      return dict.dynUuid;
    case "{{$guid}}":
      return dict.dynGuid;
    case "{{$timestamp}}":
      return dict.dynTimestamp;
    case "{{$timestampMs}}":
      return dict.dynTimestampMs;
    case "{{$isoTimestamp}}":
      return dict.dynIsoTimestamp;
    case "{{$randomInt}}":
      return dict.dynRandomInt;
    case "{{$randomString}}":
      return dict.dynRandomString;
    case "{{$randomHex}}":
      return dict.dynRandomHex;
    case "{{$randomEmail}}":
      return dict.dynRandomEmail;
    default:
      return fallback;
  }
}

export function DynamicVarPopover({
  dict,
  onSelect,
  align = "right",
}: DynamicVarPopoverProps) {
  const [open, setOpen] = useState(false);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const handlePick = async (token: string) => {
    onSelect?.(token);
    await copyTextToClipboard(token);
    setCopiedToken(token);
    setTimeout(() => setCopiedToken((cur) => (cur === token ? null : cur)), 1200);
  };

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={dict.dynamicVarsHint}
        aria-label={dict.dynamicVars}
        aria-expanded={open}
        className="px-2 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 flex items-center gap-1 cursor-pointer"
      >
        <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
        <span className="font-mono text-[11px]">{"{{$}}"}</span>
      </button>

      {open && (
        <div
          className={`absolute z-40 mt-1.5 w-80 rounded-xl border border-slate-700 bg-slate-900 shadow-2xl p-2.5 space-y-2 ${
            align === "right" ? "end-0" : "start-0"
          }`}
        >
          <div className="space-y-0.5 px-1">
            <div className="text-xs font-semibold text-slate-100">{dict.dynamicVars}</div>
            <div className="text-[11px] text-slate-400 leading-snug">{dict.dynamicVarsHint}</div>
          </div>

          <div className="max-h-64 overflow-y-auto space-y-1">
            {DYNAMIC_VAR_SPECS.map((item) => {
              const isCopied = copiedToken === item.token;
              return (
                <button
                  key={item.token}
                  type="button"
                  onClick={() => void handlePick(item.token)}
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-800 bg-slate-950/70 hover:border-indigo-500/50 text-start flex items-center justify-between gap-2 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-mono font-semibold text-indigo-400 truncate">
                      {item.token}
                    </div>
                    <div className="text-[10px] text-slate-400 truncate">
                      {getDynamicVarLabel(dict, item.token, item.labelEn)}
                    </div>
                  </div>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0 flex items-center gap-1">
                    {isCopied ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" />
                        <span>{dict.copied}</span>
                      </>
                    ) : (
                      <span>{onSelect ? dict.insertVar : dict.copyCode}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
