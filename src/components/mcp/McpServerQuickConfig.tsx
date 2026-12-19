import { Check, Copy, Eye, EyeOff, Lock, Terminal, Wrench } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { McpServerConfig } from "../../types/mcp";
import {
  buildMcpConfigSnippet,
  EXPOSED_MCP_TOOLS,
  MCP_CONFIG_TARGETS,
  type McpConfigTarget,
} from "./McpConfigSnippets";

interface McpServerQuickConfigProps {
  dict: I18nDict;
  endpointUrl: string;
  authToken: string;
  config: McpServerConfig;
  onNotify: (msg: string) => void;
}

export function McpServerQuickConfig({
  dict,
  endpointUrl,
  authToken,
  config,
  onNotify,
}: McpServerQuickConfigProps) {
  const [target, setTarget] = useState<McpConfigTarget>("streamable_http");
  const [maskPreview, setMaskPreview] = useState(true);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const previewSnippet = useMemo(
    () => buildMcpConfigSnippet(target, endpointUrl, authToken, maskPreview),
    [target, endpointUrl, authToken, maskPreview]
  );

  const copySnippet = useMemo(
    () => buildMcpConfigSnippet(target, endpointUrl, authToken, false),
    [target, endpointUrl, authToken]
  );

  const handleCopy = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(copySnippet);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      setCopied(true);
      onNotify(dict.copied);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-slate-800 bg-slate-900 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
            <Terminal className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.mcpClientConfigTitle}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMaskPreview((v) => !v)}
              aria-label={dict.revealSecret}
              title={dict.maskSecretsToggle}
              className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-[11px] text-slate-300 hover:text-slate-100 flex items-center gap-1 cursor-pointer"
            >
              {maskPreview ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
              <span>{dict.maskSecretsToggle}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? dict.copied : dict.mcpCopyConfig}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {MCP_CONFIG_TARGETS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTarget(opt.id)}
              className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer ${
                target === opt.id
                  ? "bg-indigo-950 text-indigo-300 border-indigo-500/50"
                  : "bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <pre className="p-2.5 rounded-md border border-slate-800 bg-slate-950 text-[11px] font-mono text-slate-200 overflow-x-auto max-h-48 leading-relaxed whitespace-pre">
          {previewSnippet}
        </pre>
      </div>

      <div className="rounded-lg border border-slate-800 bg-slate-900 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
            <Wrench className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.mcpToolsExposed}</span>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            {
              EXPOSED_MCP_TOOLS.filter(
                (t) =>
                  t.scope === "read" ||
                  (t.scope === "write" && config.allowWrite) ||
                  (t.scope === "execute" && config.allowExecute)
              ).length
            }
            /{EXPOSED_MCP_TOOLS.length}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {EXPOSED_MCP_TOOLS.map((tool) => {
            const enabled =
              tool.scope === "read" ||
              (tool.scope === "write" && config.allowWrite) ||
              (tool.scope === "execute" && config.allowExecute);
            const activeTone =
              tool.scope === "read"
                ? "bg-emerald-950/70 text-emerald-300 border-emerald-500/30"
                : tool.scope === "write"
                  ? "bg-indigo-950/80 text-indigo-300 border-indigo-500/40"
                  : "bg-amber-950/80 text-amber-300 border-amber-500/40";
            return (
              <span
                key={tool.name}
                className={`px-2 py-0.5 rounded border text-[11px] font-mono inline-flex items-center gap-1 ${
                  enabled
                    ? activeTone
                    : "bg-slate-950 text-slate-500 border-slate-800 opacity-70"
                }`}
              >
                {!enabled && <Lock className="w-2.5 h-2.5 shrink-0" />}
                <span>{tool.name}</span>
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
