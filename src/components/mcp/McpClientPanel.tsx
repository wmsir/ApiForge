import { useVirtualizer } from "@tanstack/react-virtual";
import { AlertCircle, ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import {
  mcpClientCallTool,
  mcpClientConnect,
  mcpClientDisconnect,
  mcpClientGetPrompt,
  mcpClientReadResource,
  subscribeMcpClientLog,
} from "../../services/mcpBridge";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { EnvVariable, KeyValueItem } from "../../types/api";
import type {
  McpClientCallResult,
  McpClientLogEntry,
  McpClientSessionInfo,
  McpServerStatus,
} from "../../types/mcp";
import { type BatchQueue, createBatchQueue, prependBounded } from "../../utils/batchQueue";
import { formatMs, parseAndFormatJson } from "../../utils/format";
import { McpClientConnectionBar, type McpClientTab } from "./McpClientConnectionBar";
import { buildDefaultArgsFromSchema, buildDefaultPromptArgs } from "./McpConfigSnippets";
import { McpPromptsView, McpResourcesView } from "./McpResourcesPromptsView";
import { McpToolsView } from "./McpToolsView";

const MAX_CLIENT_LOGS = 500;

interface McpClientPanelProps {
  dict: I18nDict;
  locale: Locale;
  envVariables: EnvVariable[];
  localServerStatus: McpServerStatus;
  onNotify: (msg: string) => void;
}

function parseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const parsed: unknown = JSON.parse(trimmed);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Arguments must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function badgeTone(dir: string): string {
  if (dir === "err" || dir === "error") return "bg-rose-950 text-rose-400";
  return dir === "out" ? "bg-indigo-950 text-indigo-400" : "bg-emerald-950 text-emerald-400";
}

function DirectionIcon({ dir }: { dir: string }) {
  if (dir === "err" || dir === "error") return <AlertCircle className="w-3 h-3" />;
  return dir === "out" ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownLeft className="w-3 h-3" />;
}

export function McpClientPanel({
  dict,
  locale,
  envVariables,
  localServerStatus,
  onNotify,
}: McpClientPanelProps) {
  const [url, setUrl] = useState("http://127.0.0.1:9199/mcp");
  const [headers, setHeaders] = useState<KeyValueItem[]>([]);
  const [verifyTls, setVerifyTls] = useState(true);
  const [showHeaders, setShowHeaders] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [session, setSession] = useState<McpClientSessionInfo | null>(null);
  const [activeTab, setActiveTab] = useState<McpClientTab>("tools");

  const [selectedTool, setSelectedTool] = useState("");
  const [toolArgsText, setToolArgsText] = useState("{}");
  const [toolResult, setToolResult] = useState<McpClientCallResult | null>(null);
  const [selectedResourceUri, setSelectedResourceUri] = useState("");
  const [resourceResult, setResourceResult] = useState<McpClientCallResult | null>(null);
  const [selectedPrompt, setSelectedPrompt] = useState("");
  const [promptArgsText, setPromptArgsText] = useState("{}");
  const [promptResult, setPromptResult] = useState<McpClientCallResult | null>(null);

  const [runningAction, setRunningAction] = useState(false);
  const [logs, setLogs] = useState<McpClientLogEntry[]>([]);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);

  const logListRef = useRef<HTMLDivElement>(null);
  const logQueueRef = useRef<BatchQueue<McpClientLogEntry> | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const activeMountRef = useRef(true);
  const connectSeqRef = useRef(0);

  useEffect(() => {
    activeMountRef.current = true;
    let active = true;
    let unlisten: (() => void) | null = null;
    const queue = createBatchQueue<McpClientLogEntry>((batch) => {
      if (active) setLogs((prev) => prependBounded(prev, batch, MAX_CLIENT_LOGS));
    });
    logQueueRef.current = queue;
    void subscribeMcpClientLog((entry) => queue.push(entry)).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      activeMountRef.current = false;
      connectSeqRef.current += 1;
      queue.dispose();
      logQueueRef.current = null;
      unlisten?.();
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sid) void mcpClientDisconnect(sid).catch(() => undefined);
    };
  }, []);

  const logVirtualizer = useVirtualizer({
    count: logs.length,
    getScrollElement: () => logListRef.current,
    estimateSize: () => 40,
    overscan: 12,
  });

  const selectedLog = useMemo(
    () => logs.find((item) => item.id === selectedLogId) ?? logs[0] ?? null,
    [logs, selectedLogId]
  );

  const formattedLogPayload = useMemo(() => {
    if (!selectedLog) return "";
    const parsed = parseAndFormatJson(selectedLog.payload);
    return parsed.isJson ? parsed.formatted : selectedLog.payload;
  }, [selectedLog]);

  const handleUseLocalServer = () => {
    const endpoint =
      localServerStatus.endpointUrl || `http://127.0.0.1:${localServerStatus.port || 9199}/mcp`;
    setUrl(endpoint);
    setHeaders((prev) => [
      { key: "Authorization", value: `Bearer ${localServerStatus.authToken}`, enabled: true },
      ...prev.filter((h) => h.key.trim().toLowerCase() !== "authorization"),
    ]);
    onNotify(dict.mcpUseLocalServer);
  };

  const handleToggleConnect = async () => {
    if (session) {
      connectSeqRef.current += 1;
      const sid = session.sessionId;
      sessionIdRef.current = null;
      setSession(null);
      await mcpClientDisconnect(sid).catch(() => undefined);
      return;
    }
    if (!url.trim()) return;
    const seq = ++connectSeqRef.current;
    setConnecting(true);
    try {
      const info = await mcpClientConnect({
        url: url.trim(),
        headers,
        envVariables,
        timeoutMs: 30000,
        verifyTls,
      });
      if (!activeMountRef.current || connectSeqRef.current !== seq) {
        void mcpClientDisconnect(info.sessionId).catch(() => undefined);
        return;
      }
      sessionIdRef.current = info.sessionId;
      setSession(info);
      setToolResult(null);
      setResourceResult(null);
      setPromptResult(null);
      const firstTool = info.tools[0];
      setSelectedTool(firstTool?.name ?? "");
      setToolArgsText(firstTool ? buildDefaultArgsFromSchema(firstTool.inputSchema) : "{}");
      setSelectedResourceUri(info.resources[0]?.uri ?? "");
      const firstPrompt = info.prompts[0];
      setSelectedPrompt(firstPrompt?.name ?? "");
      setPromptArgsText(firstPrompt ? buildDefaultPromptArgs(firstPrompt.arguments) : "{}");
    } catch (err) {
      if (activeMountRef.current && connectSeqRef.current === seq) {
        onNotify(extractErrorMessage(err));
      }
    } finally {
      if (activeMountRef.current && connectSeqRef.current === seq) {
        setConnecting(false);
      }
    }
  };

  const runAction = async (task: () => Promise<void>) => {
    setRunningAction(true);
    try {
      await task();
    } catch (err) {
      if (activeMountRef.current) onNotify(extractErrorMessage(err));
    } finally {
      if (activeMountRef.current) setRunningAction(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <McpClientConnectionBar
        dict={dict}
        url={url}
        headers={headers}
        verifyTls={verifyTls}
        showHeaders={showHeaders}
        connecting={connecting}
        localRunning={localServerStatus.running}
        session={session}
        activeTab={activeTab}
        logCount={logs.length}
        onUrlChange={setUrl}
        onHeadersChange={setHeaders}
        onVerifyTlsChange={setVerifyTls}
        onToggleHeaders={() => setShowHeaders((v) => !v)}
        onUseLocalServer={handleUseLocalServer}
        onToggleConnect={() => void handleToggleConnect()}
        onSelectTab={setActiveTab}
        onClearLogs={() => {
          logQueueRef.current?.clear();
          setLogs([]);
          setSelectedLogId(null);
        }}
      />

      {activeTab === "timeline" ? (
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1.1fr_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
          <div ref={logListRef} className="overflow-y-auto p-2 bg-slate-950/30">
            {logs.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                {dict.streamEmptyFrames}
              </div>
            ) : (
              <div style={{ height: `${logVirtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
                {logVirtualizer.getVirtualItems().map((row) => {
                  const item = logs[row.index];
                  if (!item) return null;
                  const dir = item.direction.toLowerCase();
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedLogId(item.id)}
                      style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${row.start}px)` }}
                      className={`h-9 px-2 rounded-md flex items-center gap-2 text-xs text-left cursor-pointer ${
                        selectedLog?.id === item.id
                          ? "bg-indigo-950 text-indigo-200 border border-indigo-500/40"
                          : "hover:bg-slate-800/70 text-slate-300 border border-transparent"
                      }`}
                    >
                      <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold inline-flex items-center gap-0.5 shrink-0 ${badgeTone(dir)}`}>
                        <DirectionIcon dir={dir} />
                        {dir.toUpperCase()}
                      </span>
                      <span className="font-mono truncate flex-1">{item.method}</span>
                      {item.durationMs !== null && (
                        <span className="font-mono text-[10px] text-slate-400 shrink-0">
                          {formatMs(item.durationMs, locale)}
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-slate-500 shrink-0">
                        {formatTimeLocale(item.timestampMs, locale)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="overflow-y-auto p-3 bg-slate-900/40">
            {selectedLog ? (
              <pre className="p-2.5 rounded-md border border-slate-800 bg-slate-950 text-xs font-mono text-slate-200 whitespace-pre-wrap break-all leading-relaxed">
                {formattedLogPayload}
              </pre>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-500">
                {dict.streamEmptyFrames}
              </div>
            )}
          </div>
        </div>
      ) : !session ? (
        <div className="flex-1 flex items-center justify-center p-6 text-center text-xs text-slate-500">
          {dict.mcpNotConnectedHint}
        </div>
      ) : activeTab === "tools" ? (
        <McpToolsView
          dict={dict}
          locale={locale}
          tools={session.tools}
          selectedName={selectedTool}
          argsText={toolArgsText}
          running={runningAction}
          result={toolResult}
          onSelect={(t) => { setSelectedTool(t.name); setToolArgsText(buildDefaultArgsFromSchema(t.inputSchema)); setToolResult(null); }}
          onArgsChange={setToolArgsText}
          onRun={() => void runAction(async () => { if (selectedTool) setToolResult(await mcpClientCallTool(session.sessionId, selectedTool, parseJsonObject(toolArgsText))); })}
          onNotify={onNotify}
        />
      ) : activeTab === "resources" ? (
        <McpResourcesView
          dict={dict}
          locale={locale}
          resources={session.resources}
          selectedUri={selectedResourceUri}
          running={runningAction}
          result={resourceResult}
          onSelect={(uri) => { setSelectedResourceUri(uri); setResourceResult(null); }}
          onRead={() => void runAction(async () => { if (selectedResourceUri) setResourceResult(await mcpClientReadResource(session.sessionId, selectedResourceUri)); })}
          onNotify={onNotify}
        />
      ) : (
        <McpPromptsView
          dict={dict}
          locale={locale}
          prompts={session.prompts}
          selectedName={selectedPrompt}
          argsText={promptArgsText}
          running={runningAction}
          result={promptResult}
          onSelect={(p) => { setSelectedPrompt(p.name); setPromptArgsText(buildDefaultPromptArgs(p.arguments)); setPromptResult(null); }}
          onArgsChange={setPromptArgsText}
          onPreview={() => void runAction(async () => { if (selectedPrompt) setPromptResult(await mcpClientGetPrompt(session.sessionId, selectedPrompt, parseJsonObject(promptArgsText))); })}
          onNotify={onNotify}
        />
      )}
    </div>
  );
}
