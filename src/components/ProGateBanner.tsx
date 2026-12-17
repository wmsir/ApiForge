import { Crown } from "lucide-react";
import type { I18nDict } from "../i18n";

interface ProGateBannerProps {
  dict: I18nDict;
  onUnlock: () => void;
}

export function ProGateBanner({ dict, onUnlock }: ProGateBannerProps) {
  return (
    <div className="mx-3 mt-3 p-3 rounded-lg border border-indigo-500/40 bg-indigo-950/70 flex items-center justify-between gap-3">
      <div className="flex items-start gap-2.5 min-w-0">
        <Crown className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="text-xs font-semibold text-indigo-200">{dict.proLockedTitle}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">{dict.proLockedDesc}</div>
        </div>
      </div>
      <button
        type="button"
        onClick={onUnlock}
        className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold shrink-0 cursor-pointer"
      >
        {dict.unlockPro}
      </button>
    </div>
  );
}
