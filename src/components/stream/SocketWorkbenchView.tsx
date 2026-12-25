import { Plug, Save, Send, Trash2, Unplug } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import { socketConnect, socketDisconnect, socketSend } from "../../services/protocolBridge";
import { extractErrorMessage } from "../../services/tauriBridge";
import {
  deleteWorkspaceAsset, listWorkspaceAssets, saveWorkspaceAsset,
} from "../../services/v028Bridge";
import type { EnvVariable } from "../../types/api";
import type { SocketEncoding, SocketFrame, SocketProtocol } from "../../types/protocols";
import type { SavedSocketSpec } from "../../types/v028";
import { interpolateTemplate } from "../../utils/interpolation";

function tr(dict: I18nDict, key: string, fallback: string): string {
  const val = (dict as Record<string, string>)[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

export interface SocketWorkbenchViewProps {
  dict: I18nDict;
  locale: Locale;
  envVariables: EnvVariable[];
  onNotify: (msg: string) => void;
}

export function SocketWorkbenchView({ dict, locale, envVariables, onNotify }: SocketWorkbenchViewProps) {
  const [protocol, setProtocol] = useState<SocketProtocol>("tcp");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState("9000");
  const [tlsServerName, setTlsServerName] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [encoding, setEncoding] = useState<SocketEncoding>("utf8");
  const [payload, setPayload] = useState("PING\n");
  const [viewMode, setViewMode] = useState<"text" | "hex">("text");
  const [frames, setFrames] = useState<SocketFrame[]>([]);
  const [savedList, setSavedList] = useState<SavedSocketSpec[]>([]);
  const [activeSavedId, setActiveSavedId] = useState("");
  const activeIdRef = useRef<string | null>(null);

  useEffect(() => {
    void listWorkspaceAssets<SavedSocketSpec>("sockets").then(setSavedList).catch(() => undefined);
    return () => { if (activeIdRef.current) void socketDisconnect(activeIdRef.current).catch(() => undefined); };
  }, []);

  const handleToggleConnect = async () => {
    if (activeIdRef.current) {
      const id = activeIdRef.current;
      activeIdRef.current = null;
      setSessionId(null);
      try { await socketDisconnect(id); } catch (err) { onNotify(extractErrorMessage(err)); }
      return;
    }
    const parsedPort = Number(port);
    if (!host.trim() || !Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) return;
    setConnecting(true);
    try {
      const sid = await socketConnect(
        { protocol, host: interpolateTemplate(host.trim(), envVariables), port: parsedPort, tlsServerName: protocol === "tls" && tlsServerName.trim() ? tlsServerName.trim() : null },
        (frame) => setFrames((prev) => [frame, ...prev].slice(0, 500))
      );
      activeIdRef.current = sid;
      setSessionId(sid);
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setConnecting(false); }
  };

  const handleSend = async () => {
    if (!sessionId || !payload) return;
    try { await socketSend({ sessionId, payload: interpolateTemplate(payload, envVariables), encoding }); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleSavePreset = async () => {
    const id = activeSavedId || `sock-${Date.now().toString(36)}`;
    const spec: SavedSocketSpec = {
      id, name: `${protocol.toUpperCase()} ${host}:${port}`, protocol, host,
      port: Number(port) || 9000, tlsServerName: tlsServerName || undefined, encoding, payload, updatedAt: Date.now(),
    };
    try {
      await saveWorkspaceAsset("sockets", id, spec);
      setActiveSavedId(id);
      setSavedList((prev) => [spec, ...prev.filter((x) => x.id !== id)]);
      onNotify(tr(dict, "socketPresetSaved", "Saved Socket spec to workspace YAML"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleLoadPreset = (id: string) => {
    setActiveSavedId(id);
    const found = savedList.find((x) => x.id === id);
    if (!found) return;
    setProtocol(found.protocol); setHost(found.host); setPort(String(found.port));
    setTlsServerName(found.tlsServerName ?? ""); setEncoding(found.encoding); setPayload(found.payload);
  };

  const handleDeletePreset = async () => {
    if (!activeSavedId) return;
    try {
      await deleteWorkspaceAsset("sockets", activeSavedId);
      setSavedList((prev) => prev.filter((x) => x.id !== activeSavedId));
      setActiveSavedId("");
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <select aria-label={tr(dict, "socketSavedPresets", "Saved Sockets")} value={activeSavedId} onChange={(e) => handleLoadPreset(e.target.value)} className="h-9 max-w-44 px-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-slate-200">
            <option value="">{tr(dict, "socketSavedPresets", "Saved Sockets")} ({savedList.length})</option>
            {savedList.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
            {(["tcp", "tls", "udp"] as const).map((p) => (
              <button key={p} type="button" disabled={Boolean(sessionId) || connecting} onClick={() => setProtocol(p)} className={`px-2.5 py-1 text-xs font-mono uppercase rounded-md disabled:opacity-60 cursor-pointer ${protocol === p ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>{p}</button>
            ))}
          </div>
          <input value={host} onChange={(e) => setHost(e.target.value)} disabled={Boolean(sessionId) || connecting} placeholder={tr(dict, "socketHostPlaceholder", "Host (e.g. 127.0.0.1)")} className="h-9 flex-1 min-w-40 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60" />
          <input value={port} onChange={(e) => setPort(e.target.value)} disabled={Boolean(sessionId) || connecting} placeholder={tr(dict, "socketPortPlaceholder", "Port")} className="h-9 w-24 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60" />
          {protocol === "tls" && <input value={tlsServerName} onChange={(e) => setTlsServerName(e.target.value)} disabled={Boolean(sessionId) || connecting} placeholder={tr(dict, "socketSniPlaceholder", "TLS Server Name (optional)")} className="h-9 w-48 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-200 outline-none focus:border-indigo-500 disabled:opacity-60" />}
          <button type="button" onClick={() => void handleSavePreset()} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 cursor-pointer" title={dict.saveChanges}><Save className="w-3.5 h-3.5 text-indigo-400" /></button>
          {activeSavedId && <button type="button" onClick={() => void handleDeletePreset()} className="h-9 px-2 rounded-lg border border-slate-700 bg-slate-950 text-slate-400 hover:text-rose-400 cursor-pointer" aria-label={dict.deleteRequest}><Trash2 className="w-3.5 h-3.5" /></button>}
          <button type="button" disabled={connecting} onClick={() => void handleToggleConnect()} className={`h-9 px-4 rounded-lg text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${sessionId ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"}`}>
            {sessionId ? <Unplug className="w-3.5 h-3.5" /> : <Plug className="w-3.5 h-3.5" />}<span>{sessionId ? dict.disconnect : connecting ? dict.connecting : dict.connect}</span>
          </button>
          <button type="button" onClick={() => setFrames([])} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-400 inline-flex items-center gap-1 text-xs cursor-pointer"><Trash2 className="w-3.5 h-3.5" /><span>{dict.clearFrames}</span></button>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded border border-slate-800 text-[11px]">
            {(["utf8", "hex"] as const).map((enc) => (
              <button key={enc} type="button" onClick={() => setEncoding(enc)} className={`px-2 py-1 rounded font-mono uppercase cursor-pointer ${encoding === enc ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>{enc}</button>
            ))}
          </div>
          <input value={payload} onChange={(e) => setPayload(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void handleSend()} placeholder={tr(dict, "socketPayloadPlaceholder", "Enter UTF-8 text or hex bytes...")} className="h-9 flex-1 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500" />
          <button type="button" disabled={!sessionId || !payload} onClick={() => void handleSend()} className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"><Send className="w-3.5 h-3.5" /><span>{dict.sendMessage}</span></button>
        </div>
      </div>

      <div className="px-3 py-1.5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between text-[11px]">
        <span className="text-slate-400 font-mono">{frames.length} {dict.streamEmptyFrames.replace(/^0\s*/, "")}</span>
        <div className="flex items-center gap-1 bg-slate-900 p-0.5 rounded border border-slate-800">
          {(["text", "hex"] as const).map((mode) => (
            <button key={mode} type="button" onClick={() => setViewMode(mode)} className={`px-2 py-0.5 rounded cursor-pointer ${viewMode === mode ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>
              {mode === "text" ? tr(dict, "socketTextView", "Text") : dict.proxyHexView}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-1.5 bg-slate-950/40 font-mono text-xs">
        {frames.length === 0 ? (
          <div className="text-center text-slate-500 py-10 font-sans">{dict.streamEmptyFrames}</div>
        ) : frames.map((f) => (
          <div key={f.id} className="p-2 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <div className="flex items-center gap-2">
                <span className={`px-1.5 py-0.5 rounded font-semibold uppercase ${f.direction === "out" ? "bg-indigo-950 text-indigo-300" : f.direction === "in" ? "bg-emerald-950 text-emerald-300" : "bg-slate-800 text-slate-300"}`}>{f.direction}</span>
                <span>{f.sizeBytes} B</span>
              </div>
              <span>{formatTimeLocale(f.timestampMs, locale)}</span>
            </div>
            <pre className="text-slate-200 whitespace-pre-wrap break-all">{viewMode === "hex" ? f.hex : f.payload}</pre>
          </div>
        ))}
      </div>
    </div>
  );
}
