import { Plug, Sparkles, Trash2, Unplug } from "lucide-react";
import { useMemo } from "react";
import type { I18nDict } from "../../i18n";
import type { KeyValueItem } from "../../types/api";
import type { McpClientSessionInfo } from "../../types/mcp";
import { KeyValueEditor } from "../KeyValueEditor";

export type McpClientTab = "tools" | "resources" | "prompts" | "timeline";

interface McpClientConnectionBarProps {
  dict: I18nDict;
  url: string;
  headers: KeyValueItem[];
  verifyTls: boolean;
  showHeaders: boolean;
  connecting: boolean;
  localRunning: boolean;
  session: McpClientSessionInfo | null;
  activeTab: McpClientTab;
  logCount: number;
  onUrlChange: (value: string) => void;
  onHeadersChange: (items: KeyValueItem[]) => void;
  onVerifyTlsChange: (value: boolean) => void;
  onToggleHeaders: () => void;
  onUseLocalServer: () => void;
  onToggleConnect: () => void;
  onSelectTab: (tab: McpClientTab) => void;
  onClearLogs: () => void;
}

export function McpClientConnectionBar({
  dict,
  url,
  headers,
  verifyTls,
  showHeaders,
  connecting,
  localRunning,
  session,
  activeTab,
  logCount,
  onUrlChange,
  onHeadersChange,
  onVerifyTlsChange,
  onToggleHeaders,
  onUseLocalServer,
  onToggleConnect,
  onSelectTab,
  onClearLogs,
}: McpClientConnectionBarProps) {
  const capabilityKeys = useMemo(() => {
    if (!session || typeof session.capabilities !== "object" || session.capabilities === null) {
      return [];
    }
    return Object.keys(session.capabilities);
  }, [session]);

  const activeHeaderCount = headers.filter((h) => h.enabled && h.key.trim()).length;
  const tabs: ReadonlyArray<readonly [McpClientTab, string, number]> = [
    ["tools", dict.mcpToolsTab, session?.tools.length ?? 0],
    ["resources", dict.mcpResourcesTab, session?.resources.length ?? 0],
    ["prompts", dict.mcpPromptsTab, session?.prompts.length ?? 0],
    ["timeline", dict.mcpTimelineTab, logCount],
  ];

  return (
    <>
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs font-semibold text-slate-100">{dict.mcpClientTitle}</span>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              disabled={Boolean(session)}
              onClick={onUseLocalServer}
              className={`px-2.5 py-1 rounded border text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                localRunning
                  ? "border-emerald-500/50 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-950"
                  : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/50"
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>{dict.mcpUseLocalServer}</span>
            </button>
            <button
              type="button"
              onClick={onToggleHeaders}
              className="px-2.5 py-1 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-300 hover:text-slate-100 cursor-pointer"
            >
              {dict.tabHeaders} ({activeHeaderCount})
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <input
            aria-label={dict.mcpEndpointLabel}
            value={url}
            onChange={(e) => onUrlChange(e.target.value)}
            disabled={Boolean(session)}
            placeholder={dict.mcpClientUrlPlaceholder}
            className="h-9 flex-1 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60"
          />
          <button
            type="button"
            disabled={connecting}
            onClick={onToggleConnect}
            className={`h-9 px-4 rounded-lg text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
              session ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"
            }`}
          >
            {session ? <Unplug className="w-3.5 h-3.5" /> : <Plug className="w-3.5 h-3.5" />}
            <span>{session ? dict.mcpDisconnect : dict.mcpConnect}</span>
          </button>
        </div>

        {showHeaders && (
          <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/60 space-y-2">
            <KeyValueEditor
              items={headers}
              onChange={onHeadersChange}
              keyPlaceholder={dict.headerNamePlaceholder}
              valuePlaceholder={dict.valueLabel}
              addLabel={dict.addRow}
              removeLabel={dict.removeRow}
            />
            <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={verifyTls}
                disabled={Boolean(session)}
                onChange={(e) => onVerifyTlsChange(e.target.checked)}
                className="accent-indigo-500"
              />
              <span>{dict.reqVerifyTls}</span>
            </label>
          </div>
        )}

        {session && (
          <div className="px-2.5 py-1.5 rounded-md border border-emerald-500/30 bg-emerald-950/25 flex items-center justify-between gap-2 flex-wrap text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <span className="font-semibold text-slate-100 truncate">{session.serverName}</span>
              <span className="font-mono text-[11px] text-slate-400">v{session.serverVersion}</span>
              <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 font-mono text-[10px] text-indigo-300">
                MCP {session.protocolVersion}
              </span>
            </div>
            <div className="flex items-center gap-1 flex-wrap">
              {capabilityKeys.map((cap) => (
                <span
                  key={cap}
                  className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-emerald-400"
                >
                  {cap}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="px-3 py-1.5 border-b border-slate-800 bg-slate-900/40 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 flex-wrap">
          {tabs.map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                activeTab === id
                  ? "bg-indigo-500 text-white"
                  : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/60"
              }`}
            >
              <span>{label}</span>
              <span className="font-mono text-[10px] opacity-80">({count})</span>
            </button>
          ))}
        </div>
        {activeTab === "timeline" && (
          <button
            type="button"
            onClick={onClearLogs}
            className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-300 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>{dict.clearFrames}</span>
          </button>
        )}
      </div>
    </>
  );
}
