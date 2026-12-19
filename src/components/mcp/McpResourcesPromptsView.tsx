import { FileCode2, MessageSquareText, Play } from "lucide-react";
import { useMemo } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { McpClientCallResult, McpPromptInfo, McpResourceInfo } from "../../types/mcp";
import { McpResultCard } from "./McpResultCard";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface McpResourcesViewProps {
  dict: I18nDict;
  locale: Locale;
  resources: McpResourceInfo[];
  selectedUri: string;
  running: boolean;
  result: McpClientCallResult | null;
  onSelect: (uri: string) => void;
  onRead: () => void;
  onNotify: (msg: string) => void;
}

export function McpResourcesView({
  dict,
  locale,
  resources,
  selectedUri,
  running,
  result,
  onSelect,
  onRead,
  onNotify,
}: McpResourcesViewProps) {
  const selected = resources.find((r) => r.uri === selectedUri) ?? resources[0] ?? null;

  if (resources.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
        {dict.mcpNoItems}
      </div>
    );
  }

  return (
    <div className="flex-1 grid grid-cols-1 lg:grid-cols-[280px_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
      <div className="overflow-y-auto p-2 space-y-1 bg-slate-950/30">
        {resources.map((res) => (
          <button
            key={res.uri}
            type="button"
            onClick={() => onSelect(res.uri)}
            className={`w-full text-left p-2 rounded-md border transition-colors cursor-pointer ${
              selected?.uri === res.uri
                ? "bg-indigo-950/80 border-indigo-500/50 text-indigo-200"
                : "bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700"
            }`}
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold truncate">
              <FileCode2 className="w-3 h-3 text-emerald-400 shrink-0" />
              <span className="truncate">{res.name}</span>
            </div>
            <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{res.uri}</div>
            {res.mimeType && (
              <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] font-mono text-slate-400">
                {res.mimeType}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="overflow-y-auto p-3 space-y-3 bg-slate-900/30">
        {selected && (
          <>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm font-semibold text-slate-100">{selected.name}</div>
                <div className="text-xs font-mono text-indigo-400 break-all">{selected.uri}</div>
                {selected.description && (
                  <p className="text-xs text-slate-400">{selected.description}</p>
                )}
              </div>
              <button
                type="button"
                disabled={running}
                onClick={onRead}
                className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{running ? dict.runnerRunning : dict.mcpReadResource}</span>
              </button>
            </div>
            <McpResultCard dict={dict} locale={locale} result={result} onNotify={onNotify} />
          </>
        )}
      </div>
    </div>
  );
}

export interface McpPromptsViewProps {
  dict: I18nDict;
  locale: Locale;
  prompts: McpPromptInfo[];
  selectedName: string;
  argsText: string;
  running: boolean;
  result: McpClientCallResult | null;
  onSelect: (prompt: McpPromptInfo) => void;
  onArgsChange: (value: string) => void;
  onPreview: () => void;
  onNotify: (msg: string) => void;
}

export function McpPromptsView({
  dict,
  locale,
  prompts,
  selectedName,
  argsText,
  running,
  result,
  onSelect,
  onArgsChange,
  onPreview,
  onNotify,
}: McpPromptsViewProps) {
  const selected = prompts.find((p) => p.name === selectedName) ?? prompts[0] ?? null;

  const jsonValid = useMemo(() => {
    const trimmed = argsText.trim();
    if (!trimmed) return true;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return isRecord(parsed);
    } catch {
      return false;
    }
  }, [argsText]);

  if (prompts.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
        {dict.mcpNoItems}
      </div>
    );
  }

  return (
    <div className="flex-1 grid grid-cols-1 lg:grid-cols-[260px_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
      <div className="overflow-y-auto p-2 space-y-1 bg-slate-950/30">
        {prompts.map((prompt) => (
          <button
            key={prompt.name}
            type="button"
            onClick={() => onSelect(prompt)}
            className={`w-full text-left p-2 rounded-md border transition-colors cursor-pointer ${
              selected?.name === prompt.name
                ? "bg-indigo-950/80 border-indigo-500/50 text-indigo-200"
                : "bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700"
            }`}
          >
            <div className="flex items-center gap-1.5 text-xs font-mono font-semibold truncate">
              <MessageSquareText className="w-3 h-3 text-amber-400 shrink-0" />
              <span className="truncate">{prompt.name}</span>
            </div>
            {prompt.description && (
              <div className="text-[11px] text-slate-400 line-clamp-2 mt-0.5">
                {prompt.description}
              </div>
            )}
          </button>
        ))}
      </div>

      <div className="overflow-y-auto p-3 space-y-3 bg-slate-900/30">
        {selected && (
          <>
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-mono font-semibold text-slate-100">{selected.name}</div>
                {selected.description && (
                  <p className="text-xs text-slate-400">{selected.description}</p>
                )}
              </div>
              <button
                type="button"
                disabled={running || !jsonValid}
                onClick={onPreview}
                className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{running ? dict.runnerRunning : dict.mcpGetPrompt}</span>
              </button>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-400">{dict.mcpArgumentsLabel}</span>
                <span className={`font-mono ${jsonValid ? "text-emerald-400" : "text-rose-400"}`}>
                  {jsonValid ? dict.jsonValid : dict.jsonInvalid}
                </span>
              </div>
              <textarea
                value={argsText}
                onChange={(e) => onArgsChange(e.target.value)}
                rows={5}
                className="w-full p-2.5 rounded-md border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>
            <McpResultCard dict={dict} locale={locale} result={result} onNotify={onNotify} />
          </>
        )}
      </div>
    </div>
  );
}
