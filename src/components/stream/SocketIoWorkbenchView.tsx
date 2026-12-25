import {
  ArrowDownLeft, ArrowUpRight, Check, Copy, Info, KeyRound, Plug, Search, Send, Trash2, Unplug,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { socketIoConnect, socketIoDisconnect, socketIoEmit } from "../../services/v030Bridge";
import type { EnvVariable } from "../../types/api";
import type { SocketIoFrame } from "../../types/v030";
import { formatBytes, parseAndFormatJson } from "../../utils/format";
import { interpolateTemplate } from "../../utils/interpolation";

const MAX_FRAMES = 500;
const QUICK_EVENTS = [
  { name: "ping", payload: '{"ts":1}' },
  { name: "join", payload: '{"room":"general"}' },
  { name: "chat", payload: '{"text":"hello"}' },
] as const;

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

export interface SocketIoWorkbenchViewProps {
  dict: I18nDict;
  locale: Locale;
  envVariables: EnvVariable[];
  onNotify: (msg: string) => void;
}

function directionBadge(direction: string): { cls: string; icon: "in" | "out" | "sys" } {
  if (direction === "in") return { cls: "bg-emerald-950 text-emerald-400 border-emerald-500/30", icon: "in" };
  if (direction === "out") return { cls: "bg-indigo-950 text-indigo-400 border-indigo-500/30", icon: "out" };
  return { cls: "bg-amber-950 text-amber-300 border-amber-500/30", icon: "sys" };
}

export function SocketIoWorkbenchView({ dict, locale, envVariables, onNotify }: SocketIoWorkbenchViewProps) {
  const [url, setUrl] = useState("http://127.0.0.1:3000/socket.io/");
  const [namespace, setNamespace] = useState("/");
  const [showAuth, setShowAuth] = useState(false);
  const [authJson, setAuthJson] = useState('{"token":"{{apiToken}}"}');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [eventName, setEventName] = useState("message");
  const [payloadJson, setPayloadJson] = useState('{"hello":"world"}');
  const [frames, setFrames] = useState<SocketIoFrame[]>([]);
  const [filterText, setFilterText] = useState("");
  const deferredFilter = useDeferredValue(filterText);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const activeIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      const active = activeIdRef.current;
      activeIdRef.current = null;
      if (active) void socketIoDisconnect(active).catch(() => undefined);
    };
  }, []);

  const filteredFrames = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase();
    if (!q) return frames;
    return frames.filter(
      (f) => f.event.toLowerCase().includes(q) || f.payload.toLowerCase().includes(q) || f.packetType.toLowerCase().includes(q)
    );
  }, [frames, deferredFilter]);

  const selectedFrame = useMemo(() => frames.find((f) => f.id === selectedId) ?? null, [frames, selectedId]);
  const formattedPayload = useMemo(
    () => (selectedFrame ? parseAndFormatJson(selectedFrame.payload).formatted : ""),
    [selectedFrame]
  );

  const handleToggleConnect = async () => {
    if (connecting) return;
    if (activeIdRef.current) {
      const id = activeIdRef.current;
      activeIdRef.current = null;
      setSessionId(null);
      try { await socketIoDisconnect(id); } catch (err) { if (mountedRef.current) onNotify(extractErrorMessage(err)); }
      return;
    }
    const cleanUrl = interpolateTemplate(url.trim(), envVariables);
    if (!cleanUrl) return;
    setConnecting(true);
    try {
      const ns = interpolateTemplate(namespace.trim() || "/", envVariables);
      const resolvedAuth = showAuth && authJson.trim() ? interpolateTemplate(authJson.trim(), envVariables) : undefined;
      const sid = await socketIoConnect(
        { url: cleanUrl, namespace: ns, authJson: resolvedAuth },
        (frame) => {
          if (!mountedRef.current) return;
          setFrames((prev) => [frame, ...prev].slice(0, MAX_FRAMES));
          if (frame.direction === "system" && frame.event === "disconnect") {
            if (activeIdRef.current === frame.sessionId) activeIdRef.current = null;
            setSessionId((cur) => (cur === frame.sessionId ? null : cur));
          }
        }
      );
      if (!mountedRef.current) { void socketIoDisconnect(sid).catch(() => undefined); return; }
      activeIdRef.current = sid;
      setSessionId(sid);
    } catch (err) {
      if (mountedRef.current) onNotify(extractErrorMessage(err));
    } finally {
      if (mountedRef.current) setConnecting(false);
    }
  };

  const handleEmit = async () => {
    const ev = eventName.trim();
    if (!sessionId || !ev) return;
    try {
      await socketIoEmit({ sessionId, event: ev, payloadJson: interpolateTemplate(payloadJson, envVariables) });
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleCopyInspector = () => {
    if (!formattedPayload) return;
    void copyTextToClipboard(formattedPayload)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
        onNotify(dict.copied);
      })
      .catch((err) => onNotify(extractErrorMessage(err)));
  };

  const connected = Boolean(sessionId);

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0 text-xs">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-100">{tr(dict, "socketIoTitle", "Socket.IO v4 Debugger")}</span>
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${connected ? "bg-emerald-950 text-emerald-400 border-emerald-500/40" : connecting ? "bg-amber-950 text-amber-400 border-amber-500/40" : "bg-slate-800 text-slate-400 border-slate-700"}`}>
              {connected ? dict.connected : connecting ? dict.connecting : dict.disconnected}
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 px-2 py-1 rounded border border-slate-700 bg-slate-950">
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <input value={filterText} onChange={(e) => setFilterText(e.target.value)} placeholder={dict.streamSearchFrames} aria-label={dict.streamSearchFrames} className="bg-transparent text-xs text-slate-200 outline-none w-36" />
            </div>
            <button type="button" aria-expanded={showAuth} onClick={() => setShowAuth((v) => !v)} className={`px-2.5 py-1 rounded border inline-flex items-center gap-1 cursor-pointer ${showAuth ? "border-indigo-500/60 bg-indigo-950/60 text-indigo-300" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/50"}`}>
              <KeyRound className="w-3 h-3" /><span>{tr(dict, "socketIoAuthJson", "Auth JSON")}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <input value={url} onChange={(e) => setUrl(e.target.value)} disabled={connected || connecting} placeholder="http://127.0.0.1:3000/socket.io/" aria-label={dict.requestUrlLabel} className="h-9 flex-1 min-w-52 px-3 rounded-lg border border-slate-700 bg-slate-950 font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60" />
          <input value={namespace} onChange={(e) => setNamespace(e.target.value)} disabled={connected || connecting} placeholder="/" aria-label={tr(dict, "socketIoNamespace", "Namespace")} className="h-9 w-28 px-2.5 rounded-lg border border-slate-700 bg-slate-950 font-mono text-indigo-300 outline-none focus:border-indigo-500 disabled:opacity-60" />
          <button type="button" disabled={connecting || (!connected && !url.trim())} onClick={() => void handleToggleConnect()} className={`h-9 px-4 rounded-lg text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer ${connected ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"}`}>
            {connected ? <Unplug className="w-3.5 h-3.5" /> : <Plug className="w-3.5 h-3.5" />}
            <span>{connected ? dict.disconnect : connecting ? dict.connecting : dict.connect}</span>
          </button>
          <button type="button" onClick={() => { setFrames([]); setSelectedId(null); }} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-400 inline-flex items-center gap-1 cursor-pointer">
            <Trash2 className="w-3.5 h-3.5" /><span>{dict.clearFrames}</span>
          </button>
        </div>

        {showAuth && (
          <textarea rows={2} value={authJson} onChange={(e) => setAuthJson(e.target.value)} disabled={connected || connecting} spellCheck={false} placeholder='{"token":"{{apiToken}}"}' aria-label={tr(dict, "socketIoAuthJson", "Auth JSON")} className="w-full p-2 rounded-lg border border-slate-700 bg-slate-950 font-mono text-[11px] text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60" />
        )}

        <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
          <div className="flex items-center gap-2 flex-wrap">
            <input value={eventName} onChange={(e) => setEventName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleEmit(); } }} disabled={!connected} placeholder={tr(dict, "socketIoEventName", "Event name")} aria-label={tr(dict, "socketIoEventName", "Event name")} className="h-9 w-36 px-2.5 rounded-lg border border-slate-700 bg-slate-950 font-mono text-indigo-300 outline-none focus:border-indigo-500 disabled:opacity-50" />
            <input value={payloadJson} onChange={(e) => setPayloadJson(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleEmit(); } }} disabled={!connected} placeholder='{"hello":"world"}' aria-label={tr(dict, "socketIoPayload", "JSON payload")} className="h-9 flex-1 min-w-44 px-3 rounded-lg border border-slate-700 bg-slate-950 font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-50" />
            <button type="button" disabled={!connected || !eventName.trim()} onClick={() => void handleEmit()} className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              <Send className="w-3.5 h-3.5" /><span>{tr(dict, "socketIoEmit", "Emit")}</span>
            </button>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
            <span className="text-slate-500">{tr(dict, "socketIoQuickEvents", "Quick events")}:</span>
            {QUICK_EVENTS.map((chip) => (
              <button key={chip.name} type="button" onClick={() => { setEventName(chip.name); setPayloadJson(chip.payload); }} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 font-mono text-indigo-300 hover:border-indigo-500/60 hover:bg-indigo-950/40 cursor-pointer">
                {chip.name}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="overflow-y-auto p-3 space-y-1.5 bg-slate-950/40">
          {filteredFrames.length === 0 ? (
            <div className="h-full flex items-center justify-center text-slate-500 py-10">{dict.streamEmptyFrames}</div>
          ) : filteredFrames.map((frame) => {
            const badge = directionBadge(frame.direction);
            return (
              <button
                key={frame.id}
                type="button"
                onClick={() => setSelectedId(frame.id)}
                className={`w-full p-2 rounded-lg border flex items-center gap-2 text-start cursor-pointer ${frame.id === selectedFrame?.id ? "border-indigo-500/60 bg-indigo-950/60" : "border-slate-800 bg-slate-900 hover:border-slate-700"}`}
              >
                <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-semibold inline-flex items-center gap-1 shrink-0 ${badge.cls}`}>
                  {badge.icon === "in" ? <ArrowDownLeft className="w-3 h-3" /> : badge.icon === "out" ? <ArrowUpRight className="w-3 h-3" /> : <Info className="w-3 h-3" />}
                  <span>{frame.event || frame.packetType}</span>
                </span>
                <span className="font-mono text-slate-200 truncate flex-1">{frame.payload || dict.emptyValue}</span>
                <span className="font-mono text-[10px] text-slate-500 shrink-0">
                  {formatBytes(frame.sizeBytes, locale)} · {formatTimeLocale(frame.timestampMs, locale)}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col min-h-0 bg-slate-900/40">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-200">{dict.streamFrameDetailTab}</span>
            <button type="button" disabled={!formattedPayload} onClick={handleCopyInspector} className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 text-[11px] inline-flex items-center gap-1 cursor-pointer">
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
              <span>{copied ? dict.copied : dict.copyCode}</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {selectedFrame ? (
              <>
                <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono text-slate-400">
                  <span>{selectedFrame.direction.toUpperCase()} · {selectedFrame.namespace} · {selectedFrame.event || selectedFrame.packetType}</span>
                  <span>{formatBytes(selectedFrame.sizeBytes, locale)} · {formatTimeLocale(selectedFrame.timestampMs, locale)}</span>
                </div>
                <pre className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-slate-200 whitespace-pre-wrap break-all leading-relaxed">
                  {formattedPayload || dict.emptyValue}
                </pre>
              </>
            ) : (
              <div className="h-40 flex items-center justify-center text-slate-500 text-center px-4">{dict.streamSelectFrameHint}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
