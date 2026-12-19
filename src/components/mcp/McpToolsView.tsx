import { Play, Wrench } from "lucide-react";
import { useMemo } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { McpClientCallResult, McpToolInfo } from "../../types/mcp";
import { McpResultCard } from "./McpResultCard";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface SchemaFieldHint {
  name: string;
  type: string;
  required: boolean;
}

function extractSchemaHints(schema: unknown): SchemaFieldHint[] {
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  const requiredSet = new Set<string>(
    Array.isArray(schema.required) ? schema.required.map((r) => String(r)) : []
  );
  return Object.entries(schema.properties).map(([name, val]) => {
    const rawType = isRecord(val) ? val.type : undefined;
    const type = Array.isArray(rawType)
      ? rawType.map(String).join("|")
      : typeof rawType === "string"
        ? rawType
        : "json";
    return { name, type, required: requiredSet.has(name) };
  });
}

export interface McpToolsViewProps {
  dict: I18nDict;
  locale: Locale;
  tools: McpToolInfo[];
  selectedName: string;
  argsText: string;
  running: boolean;
  result: McpClientCallResult | null;
  onSelect: (tool: McpToolInfo) => void;
  onArgsChange: (value: string) => void;
  onRun: () => void;
  onNotify: (msg: string) => void;
}

export function McpToolsView({
  dict,
  locale,
  tools,
  selectedName,
  argsText,
  running,
  result,
  onSelect,
  onArgsChange,
  onRun,
  onNotify,
}: McpToolsViewProps) {
  const selected = tools.find((t) => t.name === selectedName) ?? tools[0] ?? null;
  const hints = useMemo(() => (selected ? extractSchemaHints(selected.inputSchema) : []), [selected]);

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

  if (tools.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
        {dict.mcpNoItems}
      </div>
    );
  }

  return (
    <div className="flex-1 grid grid-cols-1 lg:grid-cols-[260px_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
      <div className="overflow-y-auto p-2 space-y-1 bg-slate-950/30">
        {tools.map((tool) => (
          <button
            key={tool.name}
            type="button"
            onClick={() => onSelect(tool)}
            className={`w-full text-left p-2 rounded-md border transition-colors cursor-pointer ${
              selected?.name === tool.name
                ? "bg-indigo-950/80 border-indigo-500/50 text-indigo-200"
                : "bg-slate-900/70 border-slate-800 text-slate-300 hover:border-slate-700"
            }`}
          >
            <div className="flex items-center gap-1.5 text-xs font-mono font-semibold truncate">
              <Wrench className="w-3 h-3 text-indigo-400 shrink-0" />
              <span className="truncate">{tool.name}</span>
            </div>
            {tool.description && (
              <div className="text-[11px] text-slate-400 line-clamp-2 mt-0.5">{tool.description}</div>
            )}
          </button>
        ))}
      </div>

      <div className="overflow-y-auto p-3 space-y-3 bg-slate-900/30">
        {selected && (
          <>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-mono font-semibold text-slate-100">{selected.name}</span>
                <button
                  type="button"
                  disabled={running || !jsonValid}
                  onClick={onRun}
                  className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{running ? dict.runnerRunning : dict.mcpInvokeTool}</span>
                </button>
              </div>
              {selected.description && (
                <p className="text-xs text-slate-400">{selected.description}</p>
              )}
              {hints.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1">
                  {hints.map((h) => (
                    <span
                      key={h.name}
                      className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] font-mono text-slate-300"
                    >
                      {h.name}
                      {h.required ? <span className="text-rose-400">*</span> : null}:{" "}
                      <span className="text-indigo-400">{h.type}</span>
                    </span>
                  ))}
                </div>
              )}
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
                rows={6}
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
