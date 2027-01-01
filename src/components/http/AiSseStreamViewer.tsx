import {
  Bot, Brain, Check, ChevronDown, ChevronRight, Code2, Copy, Cpu, Radio, Sparkles, Terminal, Wrench,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { AiSseProvider } from "../../types/v080";
import { aggregateAiSseStream } from "../../utils/aiSseRenderer";

export interface AiSseStreamViewerProps {
  dict: I18nDict;
  body: string;
  durationMs?: number;
  onCopy?: (text: string) => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

const PROVIDER_META: Record<AiSseProvider, { label: string; cls: string }> = {
  openai: { label: "OpenAI", cls: "border-emerald-500/40 bg-emerald-950/70 text-emerald-300" },
  openai_responses: { label: "OpenAI", cls: "border-emerald-500/40 bg-emerald-950/70 text-emerald-300" },
  anthropic: { label: "Claude", cls: "border-amber-500/40 bg-amber-950/70 text-amber-300" },
  gemini: { label: "Gemini", cls: "border-sky-500/40 bg-sky-950/70 text-sky-300" },
  deepseek: { label: "DeepSeek", cls: "border-indigo-500/40 bg-indigo-950/70 text-indigo-300" },
  mcp: { label: "MCP", cls: "border-violet-500/40 bg-violet-950/70 text-violet-300" },
  unknown: { label: "SSE Stream", cls: "border-slate-700 bg-slate-900 text-slate-300" },
};

interface ContentSegment {
  kind: "text" | "code";
  lang?: string;
  text: string;
}

function splitMarkdownSegments(raw: string): ContentSegment[] {
  if (!raw) return [];
  const parts: ContentSegment[] = [];
  const re = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) {
      const before = raw.slice(last, m.index).trim();
      if (before) parts.push({ kind: "text", text: before });
    }
    parts.push({ kind: "code", lang: m[1] || "code", text: (m[2] ?? "").replace(/\n$/, "") });
    last = re.lastIndex;
  }
  const tail = raw.slice(last).trim();
  if (tail) parts.push({ kind: "text", text: tail });
  return parts;
}

export function AiSseStreamViewer({ dict, body, durationMs, onCopy }: AiSseStreamViewerProps) {
  const [showRaw, setShowRaw] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const state = useMemo(() => aggregateAiSseStream(body, durationMs), [body, durationMs]);
  const segments = useMemo(() => splitMarkdownSegments(state.contentMarkdown), [state.contentMarkdown]);
  const providerMeta = PROVIDER_META[state.provider] ?? PROVIDER_META.unknown;

  const copyText = (key: string, text: string) => {
    if (onCopy) onCopy(text);
    else void copyTextToClipboard(text);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1400);
  };

  if (!body.trim()) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-xs text-slate-500">
        {tr(dict, "aiSseEmpty", "No streaming AI SSE payload available.")}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0 bg-slate-950 text-slate-100 text-xs">
      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className={`px-2 py-0.5 rounded-md border font-semibold inline-flex items-center gap-1 ${providerMeta.cls}`}>
            <Bot className="w-3.5 h-3.5" />
            <span>{providerMeta.label}</span>
          </span>
          {state.model && (
            <span className="px-2 py-0.5 rounded-md border border-slate-700 bg-slate-950 font-mono text-[11px] text-slate-200 inline-flex items-center gap-1">
              <Cpu className="w-3 h-3 text-indigo-400" />
              <span>{state.model}</span>
            </span>
          )}
          <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${state.done ? "border-emerald-500/30 bg-emerald-950/60 text-emerald-300" : "border-amber-500/30 bg-amber-950/60 text-amber-300"}`}>
            {state.done ? tr(dict, "aiSseDone", "Completed") : tr(dict, "aiSsePartial", "Partial")}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {state.contentMarkdown && (
            <button type="button" onClick={() => copyText("content", state.contentMarkdown)} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
              {copiedKey === "content" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedKey === "content" ? tr(dict, "copied", "Copied") : tr(dict, "aiSseCopyContent", "Copy Content")}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowRaw((v) => !v)}
            className={`px-2.5 py-1 rounded-md border font-medium inline-flex items-center gap-1 cursor-pointer ${
              showRaw ? "border-indigo-500/60 bg-indigo-950 text-indigo-200" : "border-slate-700 bg-slate-950 text-slate-300 hover:text-slate-100"
            }`}
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>{showRaw ? tr(dict, "aiSseViewRendered", "Rendered") : tr(dict, "aiSseViewRaw", "Raw SSE")}</span>
          </button>
        </div>
      </div>

      <div className="px-3 py-2 border-b border-slate-800/80 bg-slate-950/80 flex items-center gap-2 flex-wrap font-mono text-[11px]">
        <span className="px-2 py-0.5 rounded-md border border-slate-800 bg-slate-900 text-slate-300">
          <span className="text-slate-500 mr-1">TTFT</span>
          <span className="text-sky-300 font-semibold">{state.ttftMs !== null ? `${state.ttftMs} ms` : "—"}</span>
        </span>
        <span className="px-2 py-0.5 rounded-md border border-slate-800 bg-slate-900 text-slate-300">
          <span className="text-slate-500 mr-1">{tr(dict, "aiSseTokensPerSec", "Tokens/s")}</span>
          <span className="text-emerald-300 font-semibold">{state.tokensPerSec !== null ? `${state.tokensPerSec}` : "—"}</span>
        </span>
        <span className="px-2 py-0.5 rounded-md border border-slate-800 bg-slate-900 text-slate-300">
          <span className="text-slate-500 mr-1">{tr(dict, "aiSseChunks", "Chunks")}</span>
          <span className="text-indigo-300 font-semibold">{state.chunkCount}</span>
          <span className="text-slate-500 ml-1">({state.estimatedTokens} tok)</span>
        </span>
        <span className="px-2 py-0.5 rounded-md border border-slate-800 bg-slate-900 text-slate-300">
          <span className="text-slate-500 mr-1">{tr(dict, "aiSseFinishReason", "Finish")}</span>
          <span className="text-amber-300 font-semibold">{state.finishReason || (state.done ? "stop" : "—")}</span>
        </span>
        {state.usage?.totalTokens != null && (
          <span className="px-2 py-0.5 rounded-md border border-slate-800 bg-slate-900 text-slate-400">
            Usage: {state.usage.promptTokens ?? 0} in / {state.usage.completionTokens ?? 0} out / {state.usage.totalTokens} total
          </span>
        )}
      </div>

      {showRaw ? (
        <div className="flex-1 flex flex-col min-h-0 p-3 gap-2">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono">
            <span>{tr(dict, "aiSseRawEvents", "Raw SSE Events")}: {state.rawEventCount}</span>
            <button type="button" onClick={() => copyText("raw", body)} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
              {copiedKey === "raw" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copiedKey === "raw" ? tr(dict, "copied", "Copied") : tr(dict, "copy", "Copy")}</span>
            </button>
          </div>
          <pre className="flex-1 rounded-lg border border-slate-800 bg-slate-900/70 p-3 overflow-auto font-mono text-[11px] leading-relaxed text-slate-200 whitespace-pre-wrap break-all">
            {body}
          </pre>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {state.reasoningText.trim().length > 0 && (
            <section className="rounded-xl border border-violet-500/35 bg-violet-950/20 overflow-hidden">
              <div className="px-3 py-2 flex items-center justify-between gap-2 bg-violet-950/40">
                <button
                  type="button"
                  onClick={() => setThinkingOpen((v) => !v)}
                  className="flex items-center gap-1.5 font-semibold text-violet-200 hover:text-white cursor-pointer"
                >
                  {thinkingOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  <Brain className="w-3.5 h-3.5 text-violet-400" />
                  <span>{tr(dict, "aiSseThinking", "Thinking / Reasoning")}</span>
                  <span className="font-mono text-[10px] text-violet-300/80">({state.reasoningText.length} chars)</span>
                </button>
                <button type="button" onClick={() => copyText("reasoning", state.reasoningText)} className="px-2 py-0.5 rounded border border-violet-500/30 bg-slate-950/70 text-violet-200 hover:border-violet-400 inline-flex items-center gap-1 text-[11px] cursor-pointer">
                  {copiedKey === "reasoning" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedKey === "reasoning" ? tr(dict, "copied", "Copied") : tr(dict, "copy", "Copy")}</span>
                </button>
              </div>
              {thinkingOpen && (
                <pre className="p-3 border-t border-violet-500/20 font-mono text-[11px] leading-relaxed text-violet-200/90 whitespace-pre-wrap break-words max-h-64 overflow-y-auto">
                  {state.reasoningText}
                </pre>
              )}
            </section>
          )}

          <section className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
            <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
                <span>{tr(dict, "aiSseStreamedContent", "Streamed Content")}</span>
              </span>
              {state.contentMarkdown && (
                <button type="button" onClick={() => copyText("content-card", state.contentMarkdown)} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 text-[11px] cursor-pointer">
                  {copiedKey === "content-card" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedKey === "content-card" ? tr(dict, "copied", "Copied") : tr(dict, "copy", "Copy")}</span>
                </button>
              )}
            </div>
            <div className="p-3 space-y-2.5 text-xs leading-relaxed text-slate-200">
              {segments.length === 0 ? (
                <div className="text-slate-500 italic">
                  {state.toolCalls.length > 0
                    ? tr(dict, "aiSseToolOnlyHint", "No text delta emitted — inspect structured tool calls below.")
                    : tr(dict, "aiSseNoTextContent", "No streamed text content extracted. Switch to Raw SSE to inspect frames.")}
                </div>
              ) : (
                segments.map((seg, idx) =>
                  seg.kind === "code" ? (
                    <div key={`code-${idx}`} className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
                      <div className="px-2.5 py-1 border-b border-slate-800 flex items-center justify-between text-[10px] font-mono text-slate-400">
                        <span>{seg.lang}</span>
                        <button type="button" onClick={() => copyText(`seg-${idx}`, seg.text)} className="text-slate-400 hover:text-indigo-300 inline-flex items-center gap-1 cursor-pointer">
                          {copiedKey === `seg-${idx}` ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedKey === `seg-${idx}` ? tr(dict, "copied", "Copied") : tr(dict, "copy", "Copy")}</span>
                        </button>
                      </div>
                      <pre className="p-2.5 overflow-x-auto font-mono text-[11px] text-emerald-300">{seg.text}</pre>
                    </div>
                  ) : (
                    <div key={`txt-${idx}`} className="whitespace-pre-wrap break-words text-slate-100">
                      {seg.text}
                    </div>
                  ),
                )
              )}
            </div>
          </section>

          {state.toolCalls.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                <Wrench className="w-3.5 h-3.5 text-amber-400" />
                <span>{tr(dict, "aiSseToolCalls", "Tool Calls")} ({state.toolCalls.length})</span>
              </div>
              <div className="grid grid-cols-1 gap-2">
                {state.toolCalls.map((tc, idx) => {
                  const formattedArgs = tc.parsedArguments !== undefined
                    ? JSON.stringify(tc.parsedArguments, null, 2)
                    : tc.argumentsText || "{}";
                  return (
                    <div key={`${tc.id}-${idx}`} className="rounded-xl border border-amber-500/30 bg-slate-900/70 overflow-hidden">
                      <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 font-mono">
                          <span className="px-1.5 py-0.5 rounded bg-amber-950/80 border border-amber-500/40 text-amber-300 font-semibold">
                            {tc.name || "anonymous_tool"}
                          </span>
                          <span className="text-[10px] text-slate-400">id: {tc.id}</span>
                        </div>
                        <button type="button" onClick={() => copyText(`tc-${idx}`, formattedArgs)} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 text-[11px] cursor-pointer">
                          {copiedKey === `tc-${idx}` ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedKey === `tc-${idx}` ? tr(dict, "copied", "Copied") : tr(dict, "copy", "Copy")}</span>
                        </button>
                      </div>
                      <pre className="p-2.5 bg-slate-950/80 font-mono text-[11px] text-sky-300 overflow-x-auto whitespace-pre-wrap break-all max-h-56">
                        {formattedArgs}
                      </pre>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {state.mcpNotifications && state.mcpNotifications.length > 0 && (
            <section className="rounded-xl border border-violet-500/30 bg-slate-900/60 p-3 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-violet-300">
                <Radio className="w-3.5 h-3.5" />
                <span>{tr(dict, "aiSseMcpEvents", "MCP Stream Notifications")} ({state.mcpNotifications.length})</span>
              </div>
              <div className="space-y-1 font-mono text-[11px]">
                {state.mcpNotifications.map((ev, i) => (
                  <div key={`${ev.method}-${i}`} className="px-2 py-1 rounded bg-slate-950 border border-slate-800 flex items-center gap-2">
                    <Terminal className="w-3 h-3 text-violet-400 shrink-0" />
                    <span className="text-violet-300">{ev.method}</span>
                    {ev.params !== undefined && <span className="text-slate-400 truncate">{JSON.stringify(ev.params)}</span>}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
