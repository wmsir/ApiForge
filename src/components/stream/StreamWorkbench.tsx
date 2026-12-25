import { Plug, Search, Trash2, Unplug } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import {
  extractErrorMessage, sseConnect, sseDisconnect, wsConnect, wsDisconnect, wsSend,
} from "../../services/tauriBridge";
import type { EnvVariable, KeyValueItem, StreamFrame } from "../../types/api";
import { type BatchQueue, createBatchQueue, prependBounded } from "../../utils/batchQueue";
import { interpolateTemplate } from "../../utils/interpolation";
import type { StreamPreset, WsPingIntervalSec } from "../../utils/streamPresets";
import { KeyValueEditor } from "../KeyValueEditor";
import { GrpcWorkbenchView, SocketWorkbenchView } from "./GrpcSocketTabs";
import { SocketIoWorkbenchView } from "./SocketIoWorkbenchView";
import { StreamFrameInspector } from "./StreamFrameInspector";
import { StreamFrameList } from "./StreamFrameList";
import { StreamInputBar } from "./StreamInputBar";
import { StreamPresetsBar } from "./StreamPresetsBar";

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
  if (session.protocol === "ws") void wsDisconnect(session.id).catch(() => undefined);
  else void sseDisconnect(session.id).catch(() => undefined);
}

export function StreamWorkbench({ dict, locale, envVariables, onNotify }: StreamWorkbenchProps) {
  const [protocol, setProtocol] = useState<"ws" | "sse" | "socketio" | "grpc" | "socket">("ws");
  const [url, setUrl] = useState("ws://127.0.0.1:8765/ws");
  const [sseMethod, setSseMethod] = useState("GET");
  const [sseBody, setSseBody] = useState('{\n  "model": "gpt-4o-mini",\n  "stream": true,\n  "messages": [{ "role": "user", "content": "Hello" }]\n}');
  const [headers, setHeaders] = useState<KeyValueItem[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [outgoing, setOutgoing] = useState('{"type":"ping","ts":1}');
  const [frames, setFrames] = useState<StreamFrame[]>([]);
  const [filterText, setFilterText] = useState("");
  const deferredFilter = useDeferredValue(filterText);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [showHeaders, setShowHeaders] = useState(false);
  const [pingSec, setPingSec] = useState<WsPingIntervalSec>(0);

  const frameQueueRef = useRef<BatchQueue<StreamFrame> | null>(null);
  const activeSessionRef = useRef<ActiveStreamSession | null>(null);
  const connectingRef = useRef(false);
  const mountedRef = useRef(true);
  const outgoingRef = useRef(outgoing);
  outgoingRef.current = outgoing;

  useEffect(() => {
    if (protocol !== "ws" || !sessionId || pingSec <= 0) return;
    const id = setInterval(() => {
      const payload = outgoingRef.current.trim() || '{"type":"ping"}';
      void wsSend(sessionId, payload).catch(() => undefined);
    }, pingSec * 1000);
    return () => clearInterval(id);
  }, [protocol, sessionId, pingSec]);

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
      if (active) disconnectSession(active);
    };
  }, []);

  const filteredFrames = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase();
    if (!q) return frames;
    return frames.filter(
      (f) => f.payload.toLowerCase().includes(q) || f.eventType.toLowerCase().includes(q)
    );
  }, [frames, deferredFilter]);

  const selectedFrame = useMemo(
    () => frames.find((f) => f.id === selectedFrameId) ?? null,
    [frames, selectedFrameId]
  );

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
    const currentProto: "ws" | "sse" = protocol === "sse" ? "sse" : "ws";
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
              sseMethod === "POST" && sseBody.trim() ? interpolateTemplate(sseBody, envVariables) : null,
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

  const switchProtocol = (next: "ws" | "sse" | "socketio" | "grpc" | "socket") => {
    if (sessionId || connectingRef.current) return;
    setProtocol(next);
    if (next === "ws") setUrl("ws://127.0.0.1:8765/ws");
    else if (next === "sse") setUrl("http://127.0.0.1:9099/api/events");
  };

  const beautifySseBody = () => {
    try {
      setSseBody(JSON.stringify(JSON.parse(sseBody), null, 2));
    } catch {
      onNotify(dict.jsonInvalid);
    }
  };

  const applyAiPreset = (preset: StreamPreset) => {
    setUrl(preset.url);
    setSseMethod(preset.method);
    setHeaders(preset.headers.map((h) => ({ ...h })));
    setSseBody(preset.body);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
            {([
              { id: "ws", label: dict.wsTab },
              { id: "sse", label: dict.sseTab },
              { id: "socketio", label: "Socket.IO" },
              { id: "grpc", label: dict.grpcTab },
              { id: "socket", label: dict.socketTab },
            ] as const).map((p) => (
              <button
                key={p.id}
                type="button"
                disabled={Boolean(sessionId) || connecting}
                onClick={() => switchProtocol(p.id)}
                className={`px-3 py-1 text-xs font-medium rounded-md disabled:opacity-60 cursor-pointer ${
                  protocol === p.id ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {(protocol === "ws" || protocol === "sse") && (
          <div className="flex items-center gap-2 text-xs flex-wrap">
            <div className="flex items-center gap-1.5 px-2 py-1 rounded border border-slate-700 bg-slate-950">
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <input
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder={dict.streamSearchFrames}
                className="bg-transparent text-xs text-slate-200 outline-none w-36"
              />
            </div>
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
          )}
        </div>

        {(protocol === "ws" || protocol === "sse") && (
        <>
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
            onClick={() => { frameQueueRef.current?.clear(); setFrames([]); setSelectedFrameId(null); }}
            className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-400 flex items-center gap-1 text-xs cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" /><span>{dict.clearFrames}</span>
          </button>
        </div>

        <StreamPresetsBar
          dict={dict}
          protocol={protocol}
          disabled={Boolean(sessionId) || connecting}
          pingSec={pingSec}
          onPingSecChange={setPingSec}
          onApplyPreset={applyAiPreset}
        />

        {showHeaders && (
          <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/60">
            <KeyValueEditor
              items={headers}
              onChange={setHeaders}
              keyPlaceholder={dict.headerNamePlaceholder}
              valuePlaceholder={dict.valueLabel}
              addLabel={dict.addRow}
              removeLabel={dict.removeRow}
            />
          </div>
        )}

        <StreamInputBar
          dict={dict} protocol={protocol} sseMethod={sseMethod} sseBody={sseBody}
          onSseBodyChange={setSseBody} onBeautifySseBody={beautifySseBody}
          outgoing={outgoing} onOutgoingChange={setOutgoing}
          onSendWs={() => void handleSendWs()} connected={Boolean(sessionId)} connecting={connecting}
        />
        </>
        )}
      </div>

      {protocol === "socketio" ? (
        <SocketIoWorkbenchView dict={dict} locale={locale} envVariables={envVariables} onNotify={onNotify} />
      ) : protocol === "grpc" ? (
        <GrpcWorkbenchView dict={dict} envVariables={envVariables} onNotify={onNotify} />
      ) : protocol === "socket" ? (
        <SocketWorkbenchView dict={dict} locale={locale} envVariables={envVariables} onNotify={onNotify} />
      ) : (
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
          <StreamFrameList dict={dict} locale={locale} frames={filteredFrames} selectedFrameId={selectedFrame?.id ?? null} onSelectFrame={setSelectedFrameId} />
          <StreamFrameInspector dict={dict} locale={locale} protocol={protocol} frames={frames} selectedFrame={selectedFrame} />
        </div>
      )}
    </div>
  );
}
