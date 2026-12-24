import { Send, Sparkles } from "lucide-react";
import type { I18nDict } from "../../i18n";

interface StreamInputBarProps {
  dict: I18nDict;
  protocol: "ws" | "sse";
  sseMethod: string;
  sseBody: string;
  onSseBodyChange: (v: string) => void;
  onBeautifySseBody: () => void;
  outgoing: string;
  onOutgoingChange: (v: string) => void;
  onSendWs: () => void;
  connected: boolean;
  connecting: boolean;
}

export function StreamInputBar({
  dict,
  protocol,
  sseMethod,
  sseBody,
  onSseBodyChange,
  onBeautifySseBody,
  outgoing,
  onOutgoingChange,
  onSendWs,
  connected,
  connecting,
}: StreamInputBarProps) {
  if (protocol === "sse" && sseMethod === "POST") {
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-slate-400">{dict.streamBodyLabel}</span>
          <button
            type="button"
            onClick={onBeautifySseBody}
            className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-indigo-400" />
            <span>{dict.beautifyJson}</span>
          </button>
        </div>
        <textarea
          value={sseBody}
          onChange={(e) => onSseBodyChange(e.target.value)}
          disabled={connected || connecting}
          rows={3}
          className="w-full p-2 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60"
        />
      </div>
    );
  }

  if (protocol === "ws") {
    return (
      <div className="flex items-center gap-2">
        <input
          value={outgoing}
          onChange={(e) => onOutgoingChange(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onSendWs()}
          placeholder={dict.framePlaceholder}
          className="h-8 flex-1 px-3 rounded-md border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500"
        />
        <button
          type="button"
          disabled={!connected}
          onClick={onSendWs}
          className="h-8 px-3 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 cursor-pointer"
        >
          <Send className="w-3.5 h-3.5" />
          <span>{dict.sendMessage}</span>
        </button>
      </div>
    );
  }

  return null;
}
