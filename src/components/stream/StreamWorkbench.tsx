import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownLeft, ArrowUpRight, Info, Plug, Send, Trash2, Unplug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import {
  extractErrorMessage,
  sseConnect,
  sseDisconnect,
  wsConnect,
  wsDisconnect,
  wsSend,
} from "../../services/tauriBridge";
import type { EnvVariable, KeyValueItem, StreamFrame } from "../../types/api";
import { type BatchQueue, createBatchQueue, prependBounded } from "../../utils/batchQueue";
import { interpolateTemplate } from "../../utils/interpolation";
import { KeyValueEditor } from "../KeyValueEditor";

const MAX_STREAM_FRAMES = 2000;

interface StreamWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  envVariables: EnvVariable[];
  onNotify: (msg: string) => void;
}

interface ActiveStreamSession {
  protocol: "ws" | "sse";
  id: string;
}

function disconnectSession(session: ActiveStreamSession): void {
  if (session.protocol === "ws") {
    void wsDisconnect(session.id).catch(() => undefined);
  } else {
    void sseDisconnect(session.id).catch(() => undefined);
  }
}

export function StreamWorkbench({ dict, locale, envVariables, onNotify }: StreamWorkbenchProps) {
  const [protocol, setProtocol] = useState<"ws" | "sse">("ws");
  const [url, setUrl] = useState("ws://127.0.0.1:8765/ws");
  const [sseMethod, setSseMethod] = useState("GET");
  const [sseBody, setSseBody] = useState("");
  const [headers, setHeaders] = useState<KeyValueItem[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [outgoing, setOutgoing] = useState('{"type":"ping","ts":1}');
  const [frames, setFrames] = useState<StreamFrame[]>([]);
  const [showHeaders, setShowHeaders] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const frameQueueRef = useRef<BatchQueue<StreamFrame> | null>(null);
  const activeSessionRef = useRef<ActiveStreamSession | null>(null);
  const connectingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const queue = createBatchQueue<StreamFrame>((batch) => {
      if (!mountedRef.current) return;
      setFrames((prev) => prependBounded(prev, batch, MAX_STREAM_FRAMES));
    });
    frameQueueRef.current = queue;
    return () => {
      mountedRef.current = false;
      queue.dispose();
      frameQueueRef.current = null;
      const active = activeSessionRef.current;
      activeSessionRef.current = null;
      if (active) {
        disconnectSession(active);
      }
    };
  }, []);

  const virtualizer = useVirtualizer({
    count: frames.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 52,
    overscan: 10,
  });

  const handleToggleConnect = async () => {
    if (connectingRef.current) return;
    const active = activeSessionRef.current;
    if (active) {
      activeSessionRef.current = null;
      setSessionId(null);
      try {
        if (active.protocol === "ws") await wsDisconnect(active.id);
        else await sseDisconnect(active.id);
      } catch (err) {
        if (mountedRef.current) onNotify(extractErrorMessage(err));
      }
      return;
    }

    connectingRef.current = true;
    setConnecting(true);
    const currentProto = protocol;
    const resolvedUrl = interpolateTemplate(url, envVariables);
    const resolvedHeaders = headers.map((h) => ({
      ...h,
      key: interpolateTemplate(h.key, envVariables),
      value: interpolateTemplate(h.value, envVariables),
    }));
    const onFrame = (frame: StreamFrame) => {
      if (!mountedRef.current) return;
      frameQueueRef.current?.push(frame);
      if (frame.eventType === "disconnected") {
        if (activeSessionRef.current?.id === frame.sessionId) activeSessionRef.current = null;
        setSessionId((cur) => (cur === frame.sessionId ? null : cur));
      }
    };
    try {
      const sid =
        currentProto === "ws"
          ? await wsConnect(resolvedUrl, resolvedHeaders, onFrame)
          : await sseConnect(
              resolvedUrl,
              sseMethod,
              resolvedHeaders,
              sseBody.trim() ? interpolateTemplate(sseBody, envVariables) : null,
              onFrame
            );
      if (!mountedRef.current) {
        disconnectSession({ protocol: currentProto, id: sid });
        return;
      }
      const prev = activeSessionRef.current as ActiveStreamSession | null;
      if (prev && prev.id !== sid) disconnectSession(prev);
      activeSessionRef.current = { protocol: currentProto, id: sid };
      setSessionId(sid);
    } catch (err) {
      if (mountedRef.current) onNotify(extractErrorMessage(err));
    } finally {
      connectingRef.current = false;
      if (mountedRef.current) setConnecting(false);
    }
  };

  const handleSendWs = async () => {
    if (!sessionId || !outgoing.trim()) return;
    try {
      await wsSend(sessionId, outgoing);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const switchProtocol = (next: "ws" | "sse") => {
    if (sessionId || connectingRef.current) return;
    setProtocol(next);
    setUrl(next === "ws" ? "ws://127.0.0.1:8765/ws" : "http://127.0.0.1:9099/api/events");
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
            <button
              type="button"
              disabled={Boolean(sessionId) || connecting}
              onClick={() => switchProtocol("ws")}
              className={`px-3 py-1 text-xs font-medium rounded-md disabled:opacity-60 cursor-pointer ${
                protocol === "ws" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"
              }`}
            >
              {dict.wsTab}
            </button>
            <button
              type="button"
              disabled={Boolean(sessionId) || connecting}
              onClick={() => switchProtocol("sse")}
              className={`px-3 py-1 text-xs font-medium rounded-md disabled:opacity-60 cursor-pointer ${
                protocol === "sse" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"
              }`}
            >
              {dict.sseTab}
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setShowHeaders((v) => !v)}
              className="px-2.5 py-1 rounded border border-slate-700 bg-slate-950 text-slate-300 cursor-pointer"
            >
              {dict.tabHeaders} ({headers.length})
            </button>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                sessionId
                  ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
                  : connecting
                    ? "bg-amber-950 text-amber-400 border-amber-500/40"
                    : "bg-slate-800 text-slate-400 border-slate-700"
              }`}
            >
              {sessionId ? dict.connected : connecting ? dict.connecting : dict.disconnected}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {protocol === "sse" && (
            <select
              aria-label={dict.httpMethodLabel}
              value={sseMethod}
              onChange={(e) => setSseMethod(e.target.value)}
              disabled={Boolean(sessionId) || connecting}
              className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono font-bold text-indigo-400"
            >
              <option value="GET">GET</option>
              <option value="POST">POST</option>
            </select>
          )}
          <input
            aria-label={dict.requestUrlLabel}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            disabled={Boolean(sessionId) || connecting}
            className="h-9 flex-1 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60"
          />
          <button
            type="button"
            disabled={connecting}
            onClick={() => void handleToggleConnect()}
            className={`h-9 px-4 rounded-lg text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer ${
              sessionId ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"
            }`}
          >
            {sessionId ? <Unplug className="w-3.5 h-3.5" /> : <Plug className="w-3.5 h-3.5" />}
            <span>{sessionId ? dict.disconnect : connecting ? dict.connecting : dict.connect}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              frameQueueRef.current?.clear();
              setFrames([]);
            }}
            className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-400 flex items-center gap-1 text-xs cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{dict.clearFrames}</span>
          </button>
        </div>

        {showHeaders && (
          <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/60 space-y-2">
            <KeyValueEditor
              items={headers}
              onChange={setHeaders}
              keyPlaceholder={dict.headerNamePlaceholder}
              valuePlaceholder={dict.valueLabel}
              addLabel={dict.addRow}
              removeLabel={dict.removeRow}
            />
            {protocol === "sse" && sseMethod === "POST" && (
              <textarea
                value={sseBody}
                onChange={(e) => setSseBody(e.target.value)}
                rows={3}
                placeholder='{"model":"gpt","stream":true}'
                className="w-full p-2 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
              />
            )}
          </div>
        )}

        {protocol === "ws" && (
          <div className="flex items-center gap-2">
            <input
              value={outgoing}
              onChange={(e) => setOutgoing(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void handleSendWs()}
              placeholder={dict.framePlaceholder}
              className="h-8 flex-1 px-3 rounded-md border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500"
            />
            <button
              type="button"
              disabled={!sessionId}
              onClick={() => void handleSendWs()}
              className="h-8 px-3 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white text-xs font-medium flex items-center gap-1 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{dict.sendMessage}</span>
            </button>
          </div>
        )}
      </div>

      <div ref={listRef} className="flex-1 overflow-y-auto p-3 bg-slate-950/40">
        {frames.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-500">
            {dict.streamEmptyFrames}
          </div>
        ) : (
          <div style={{ height: `${virtualizer.getTotalSize()}px`, width: "100%", position: "relative" }}>
            {virtualizer.getVirtualItems().map((row) => {
              const frame = frames[row.index];
              if (!frame) return null;
              const isOut = frame.direction === "out";
              const isSys = frame.direction === "sys";
              return (
                <div
                  key={frame.id}
                  style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${row.start}px)` }}
                  className="pb-1.5"
                >
                  <div className="p-2 rounded-lg border border-slate-800 bg-slate-900 flex items-center gap-2.5 text-xs">
                    <span
                      className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold flex items-center gap-1 shrink-0 ${
                        isSys ? "bg-slate-800 text-slate-400" : isOut ? "bg-indigo-950 text-indigo-400" : "bg-emerald-950 text-emerald-400"
                      }`}
                    >
                      {isSys ? <Info className="w-3 h-3" /> : isOut ? <ArrowUpRight className="w-3 h-3" /> : <ArrowDownLeft className="w-3 h-3" />}
                      {frame.eventType}
                    </span>
                    <span className="font-mono text-slate-200 truncate flex-1">{frame.payload}</span>
                    <span className="font-mono text-[10px] text-slate-500 shrink-0">
                      {formatTimeLocale(frame.timestampMs, locale)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
