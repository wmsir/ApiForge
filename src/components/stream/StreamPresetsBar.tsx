import { HeartPulse, Sparkles } from "lucide-react";
import type { I18nDict } from "../../i18n";
import {
  AI_SSE_PRESETS,
  type StreamPreset,
  WS_PING_INTERVALS,
  type WsPingIntervalSec,
} from "../../utils/streamPresets";

interface StreamPresetsBarProps {
  dict: I18nDict;
  protocol: "ws" | "sse";
  disabled: boolean;
  pingSec: WsPingIntervalSec;
  onPingSecChange: (sec: WsPingIntervalSec) => void;
  onApplyPreset: (preset: StreamPreset) => void;
}

export function StreamPresetsBar({
  dict,
  protocol,
  disabled,
  pingSec,
  onPingSecChange,
  onApplyPreset,
}: StreamPresetsBarProps) {
  if (protocol === "sse") {
    return (
      <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
        <span className="text-slate-400 inline-flex items-center gap-1">
          <Sparkles className="w-3 h-3 text-indigo-400" />
          <span>{dict.streamAiPresets}:</span>
        </span>
        {AI_SSE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={disabled}
            onClick={() => onApplyPreset(preset)}
            className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-300 disabled:opacity-40 cursor-pointer"
          >
            {preset.label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 text-[11px] text-slate-300">
      <HeartPulse className={`w-3.5 h-3.5 ${pingSec > 0 ? "text-emerald-400" : "text-slate-500"}`} />
      <span>{dict.wsAutoPing}:</span>
      <div className="flex items-center gap-1">
        {WS_PING_INTERVALS.map((sec) => (
          <button
            key={sec}
            type="button"
            onClick={() => onPingSecChange(sec)}
            className={`px-2 py-0.5 rounded border font-mono cursor-pointer ${
              pingSec === sec
                ? "border-emerald-500/60 bg-emerald-950/70 text-emerald-300"
                : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
            }`}
          >
            {sec === 0 ? dict.wsPingOff : `${sec}s`}
          </button>
        ))}
      </div>
    </div>
  );
}
