import { Activity, Check, Copy, Mic, Radio, RefreshCw, Send, Square, Trash2, Video, Wifi } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";

export type WebRtcPresetMode = "whip" | "whep" | "custom_ws";
export interface WebRtcIceCandidateRow {
  id: string; side: "local" | "remote"; kind: string; protocol: string; address: string; port: string;
}
export interface WebRtcMetricSample { seq: number; bitrateKbps: number; packetLossPct: number; rttMs: number; }
export interface WebRtcProPanelProps { dict: I18nDict; onNotify?: (msg: string) => void; }

const PRESET_URLS: Record<WebRtcPresetMode, string> = {
  whip: "https://rtc.example.com/whip/stream",
  whep: "https://rtc.example.com/whep/stream",
  custom_ws: "wss://rtc.example.com/signal",
};
const INP = "px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function parseSdpCandidates(sdp: string, side: "local" | "remote"): WebRtcIceCandidateRow[] {
  const rows: WebRtcIceCandidateRow[] = [];
  for (const line of sdp.split(/\r?\n/)) {
    const m = /^a=candidate:(\S+)\s+\d+\s+(\S+)\s+\d+\s+(\S+)\s+(\d+)\s+typ\s+(\S+)/i.exec(line.trim());
    if (m) rows.push({ id: `${side}-${m[1]}-${m[3]}-${m[4]}-${rows.length}`, side, protocol: m[2]!.toUpperCase(), address: m[3]!, port: m[4]!, kind: m[5]!.toLowerCase() });
  }
  return rows;
}

function buildSvgPath(values: number[], width: number, height: number, maxVal: number): string {
  if (values.length === 0) return "";
  const safeMax = Math.max(maxVal, 1);
  const stepX = values.length === 1 ? width : width / (values.length - 1);
  return values.map((v, i) => {
    const x = Number((i * stepX).toFixed(1));
    const y = Number((height - (Math.max(0, Math.min(safeMax, v)) / safeMax) * (height - 10) - 5).toFixed(1));
    return `${i === 0 ? "M" : "L"}${x},${y}`;
  }).join(" ");
}

export function WebRtcProPanel({ dict, onNotify }: WebRtcProPanelProps) {
  const uid = useId();
  const [mode, setMode] = useState<WebRtcPresetMode>("whip");
  const [endpointUrl, setEndpointUrl] = useState<string>(PRESET_URLS.whip);
  const [authToken, setAuthToken] = useState<string>("");
  const [tracks, setTracks] = useState({ dataChannel: true, audio: false, video: false });
  const [connState, setConnState] = useState<string>("idle");
  const [localSdp, setLocalSdp] = useState<string>("");
  const [remoteSdp, setRemoteSdp] = useState<string>("");
  const [iceRows, setIceRows] = useState<WebRtcIceCandidateRow[]>([]);
  const [samples, setSamples] = useState<WebRtcMetricSample[]>([
    { seq: 1, bitrateKbps: 180, packetLossPct: 0.2, rttMs: 24 },
    { seq: 2, bitrateKbps: 240, packetLossPct: 0.1, rttMs: 21 },
    { seq: 3, bitrateKbps: 310, packetLossPct: 0.4, rttMs: 26 },
  ]);
  const [dcMessage, setDcMessage] = useState<string>('{"type":"ping"}');
  const [busy, setBusy] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const prevBytesRef = useRef<{ bytes: number; ts: number }>({ bytes: 0, ts: 0 });
  const seqRef = useRef<number>(4);

  const appendIce = (sdp: string, side: "local" | "remote") => {
    const found = parseSdpCandidates(sdp, side);
    if (found.length > 0) setIceRows((prev) => [...found, ...prev].slice(0, 40));
  };

  const closePeer = () => {
    try { wsRef.current?.close(); } catch { /* ignore */ }
    try { dcRef.current?.close(); } catch { /* ignore */ }
    try { pcRef.current?.close(); } catch { /* ignore */ }
    wsRef.current = null; dcRef.current = null; pcRef.current = null;
    setConnState("closed");
  };

  useEffect(() => () => closePeer(), []);

  useEffect(() => {
    if (connState !== "connecting" && connState !== "connected" && connState !== "open") return;
    const timer = globalThis.setInterval(() => {
      const pc = pcRef.current;
      if (!pc || typeof pc.getStats !== "function") return;
      void pc.getStats().then((report) => {
        let totalBytes = 0, lost = 0, totalPkts = 0, rttMs = 0;
        report.forEach((stat: Record<string, unknown>) => {
          if (stat.type === "outbound-rtp" || stat.type === "inbound-rtp") {
            totalBytes += Number(stat.bytesSent ?? 0) + Number(stat.bytesReceived ?? 0);
            lost += Number(stat.packetsLost ?? 0);
            totalPkts += Number(stat.packetsSent ?? 0) + Number(stat.packetsReceived ?? 0);
          } else if (stat.type === "candidate-pair" && stat.state === "succeeded") {
            rttMs = Math.round(Number(stat.currentRoundTripTime ?? 0) * 1000);
          }
        });
        const now = Date.now();
        const dtSec = prevBytesRef.current.ts > 0 ? Math.max(0.25, (now - prevBytesRef.current.ts) / 1000) : 1;
        const deltaBytes = Math.max(0, totalBytes - prevBytesRef.current.bytes);
        prevBytesRef.current = { bytes: totalBytes, ts: now };
        const bitrateKbps = Math.round((deltaBytes * 8) / 1000 / dtSec);
        const packetLossPct = totalPkts + lost > 0 ? Number(((lost / (totalPkts + lost)) * 100).toFixed(2)) : 0;
        setSamples((prev) => [...prev.slice(-19), { seq: seqRef.current++, bitrateKbps, packetLossPct, rttMs }]);
      }).catch(() => undefined);
    }, 1000);
    return () => globalThis.clearInterval(timer);
  }, [connState]);

  const ensurePeer = (): RTCPeerConnection | null => {
    if (typeof globalThis.RTCPeerConnection !== "function") {
      setConnState("unsupported");
      onNotify?.(tr(dict, "webrtcUnsupported", "WebRTC peer engine unavailable in this runtime"));
      return null;
    }
    if (pcRef.current) return pcRef.current;
    const pc = new globalThis.RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    pc.onconnectionstatechange = () => setConnState(pc.connectionState || "connecting");
    pc.onicecandidate = (ev) => { if (ev.candidate?.candidate) appendIce(`a=${ev.candidate.candidate}`, "local"); };
    pc.ondatachannel = (ev) => { dcRef.current = ev.channel; ev.channel.onopen = () => setConnState("open"); };
    pcRef.current = pc;
    return pc;
  };

  const createOfferInternal = async (): Promise<string> => {
    const pc = ensurePeer();
    if (!pc) return "";
    setConnState("connecting");
    if (tracks.dataChannel && !dcRef.current) {
      const dc = pc.createDataChannel("apiforge-inspect");
      dc.onopen = () => setConnState("open");
      dcRef.current = dc;
    }
    if (tracks.audio && typeof pc.addTransceiver === "function") pc.addTransceiver("audio", { direction: mode === "whep" ? "recvonly" : "sendrecv" });
    if (tracks.video && typeof pc.addTransceiver === "function") pc.addTransceiver("video", { direction: mode === "whep" ? "recvonly" : "sendrecv" });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const sdp = pc.localDescription?.sdp ?? offer.sdp ?? "";
    setLocalSdp(sdp);
    appendIce(sdp, "local");
    return sdp;
  };

  const handleCreateOffer = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const sdp = await createOfferInternal();
      if (sdp) onNotify?.(tr(dict, "webrtcOfferReady", "SDP Offer generated"));
    } catch (err) { setConnState("error"); onNotify?.(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleExchangeSignaling = async () => {
    if (busy || !endpointUrl.trim()) return;
    setBusy(true);
    try {
      const sdpToSend = localSdp.trim() || (await createOfferInternal());
      if (!sdpToSend) return;
      if (mode === "custom_ws") {
        if (typeof globalThis.WebSocket !== "function") { onNotify?.(tr(dict, "webrtcWsSignalHint", "Paste remote SDP answer below.")); return; }
        wsRef.current?.close();
        const ws = new globalThis.WebSocket(endpointUrl.trim());
        wsRef.current = ws;
        ws.onopen = () => { ws.send(JSON.stringify({ type: "offer", sdp: sdpToSend })); onNotify?.(tr(dict, "webrtcWsSent", "SDP offer sent over WebSocket")); };
        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
            if (typeof msg.sdp === "string") {
              setRemoteSdp(msg.sdp);
              appendIce(msg.sdp, "remote");
              if (msg.type === "answer" && pcRef.current) void pcRef.current.setRemoteDescription({ type: "answer", sdp: msg.sdp });
            }
          } catch { /* ignore non-JSON */ }
        };
        ws.onerror = () => onNotify?.(tr(dict, "webrtcWsError", "WebSocket signaling connection failed"));
        return;
      }
      const headers: Record<string, string> = { "Content-Type": "application/sdp" };
      if (authToken.trim()) headers.Authorization = `Bearer ${authToken.trim()}`;
      const res = await fetch(endpointUrl.trim(), { method: "POST", headers, body: sdpToSend });
      const answerText = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${answerText.slice(0, 140)}`);
      setRemoteSdp(answerText);
      appendIce(answerText, "remote");
      if (pcRef.current) await pcRef.current.setRemoteDescription({ type: "answer", sdp: answerText });
      onNotify?.(`${mode.toUpperCase()} SDP answer applied`);
    } catch (err) { onNotify?.(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleApplyRemote = async (kind: "offer" | "answer") => {
    if (busy || !remoteSdp.trim()) return;
    setBusy(true);
    try {
      const pc = ensurePeer();
      if (!pc) return;
      appendIce(remoteSdp, "remote");
      await pc.setRemoteDescription({ type: kind, sdp: remoteSdp.trim() });
      if (kind === "offer") {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        setLocalSdp(pc.localDescription?.sdp ?? answer.sdp ?? "");
        onNotify?.(tr(dict, "webrtcAnswerReady", "SDP Answer created"));
      } else onNotify?.(tr(dict, "webrtcAnswerApplied", "Remote SDP Answer applied"));
    } catch (err) { onNotify?.(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleSampleProbe = () => {
    const last = samples[samples.length - 1] ?? { bitrateKbps: 220, packetLossPct: 0.2, rttMs: 22 };
    const bitrateKbps = Math.max(40, Math.min(2400, last.bitrateKbps + ((seqRef.current * 47) % 140) - 55));
    const packetLossPct = Number(Math.max(0, Math.min(12, ((seqRef.current * 13) % 25) / 10)).toFixed(1));
    const rttMs = Math.max(8, Math.min(180, last.rttMs + ((seqRef.current * 11) % 16) - 7));
    setSamples((prev) => [...prev.slice(-19), { seq: seqRef.current++, bitrateKbps, packetLossPct, rttMs }]);
  };

  const handleSendDc = () => {
    if (!dcRef.current || dcRef.current.readyState !== "open") { onNotify?.(tr(dict, "protoRtcNotOpen", "DataChannel is not open yet.")); return; }
    dcRef.current.send(dcMessage);
    onNotify?.(tr(dict, "webrtcDcSent", "Sent DataChannel payload"));
  };

  const latest = samples[samples.length - 1] ?? { bitrateKbps: 0, packetLossPct: 0, rttMs: 0 };
  const maxBitrate = useMemo(() => Math.max(400, ...samples.map((s) => s.bitrateKbps)), [samples]);
  const bitratePath = useMemo(() => buildSvgPath(samples.map((s) => s.bitrateKbps), 300, 74, maxBitrate), [samples, maxBitrate]);
  const lossPath = useMemo(() => buildSvgPath(samples.map((s) => s.packetLossPct), 300, 74, 15), [samples]);

  return (
    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Radio className="w-4 h-4 text-emerald-400" />
          <span>{tr(dict, "webrtcProTitle", "WebRTC Pro Debugger (WHIP / WHEP / Telemetry)")}</span>
          <span className="px-2 py-0.5 rounded-full border border-indigo-500/40 bg-indigo-950/70 text-indigo-300 font-mono text-[10px]">{connState}</span>
        </div>
        <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
          {([["whip", "WHIP"], ["whep", "WHEP"], ["custom_ws", "Custom WebSocket"]] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={mode === id} onClick={() => { setMode(id); setEndpointUrl(PRESET_URLS[id]); }} className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${mode === id ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>{label}</button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <input id={`${uid}-url`} value={endpointUrl} onChange={(e) => setEndpointUrl(e.target.value)} aria-label={tr(dict, "webrtcEndpointLabel", "Signaling Endpoint URL")} placeholder="https://rtc.example.com/whip" className={`${INP} flex-1 min-w-52`} />
        {mode !== "custom_ws" && <input value={authToken} onChange={(e) => setAuthToken(e.target.value)} aria-label={tr(dict, "webrtcBearerToken", "Bearer Token")} placeholder="Bearer token (optional)" className={`${INP} w-44`} />}
        <button type="button" disabled={busy} onClick={() => void handleCreateOffer()} className="px-2.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">{tr(dict, "protoRtcCreateOffer", "Create Offer")}</button>
        <button type="button" disabled={busy} onClick={() => void handleExchangeSignaling()} className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/70 text-emerald-200 hover:bg-emerald-600 hover:text-white disabled:opacity-40 font-semibold cursor-pointer">{mode === "custom_ws" ? tr(dict, "webrtcSignalWs", "WS Signal") : `${tr(dict, "webrtcPostSdp", "POST SDP")} (${mode.toUpperCase()})`}</button>
        <button type="button" onClick={closePeer} className="px-2 py-1.5 rounded-md border border-rose-500/40 bg-rose-950/60 text-rose-300 hover:bg-rose-600 hover:text-white inline-flex items-center gap-1 cursor-pointer"><Square className="w-3 h-3" /><span>{tr(dict, "close", "Close")}</span></button>
      </div>

      <div className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-950/70">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] text-slate-400 font-medium">{tr(dict, "webrtcTrackFlags", "Media Tracks")}:</span>
          {([["dataChannel", "DataChannel", Wifi], ["audio", "Audio", Mic], ["video", "Video", Video]] as const).map(([key, label, Icon]) => (
            <button key={key} type="button" aria-pressed={tracks[key]} onClick={() => setTracks((prev) => ({ ...prev, [key]: !prev[key] }))} className={`px-2 py-0.5 rounded border inline-flex items-center gap-1 text-[11px] cursor-pointer ${tracks[key] ? "border-emerald-500/50 bg-emerald-950/60 text-emerald-300" : "border-slate-700 bg-slate-900 text-slate-400"}`}><Icon className="w-3 h-3" /><span>{label}</span></button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <input value={dcMessage} onChange={(e) => setDcMessage(e.target.value)} aria-label="DataChannel payload" className={`${INP} w-40 py-1`} />
          <button type="button" onClick={handleSendDc} className="px-2 py-1 rounded bg-slate-800 hover:bg-indigo-600 text-slate-200 hover:text-white inline-flex items-center gap-1 cursor-pointer"><Send className="w-3 h-3" /><span>{tr(dict, "send", "Send")}</span></button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <label htmlFor={`${uid}-local`}>{tr(dict, "protoRtcLocalSdp", "Local SDP Offer / Answer")}</label>
            <button type="button" disabled={!localSdp} onClick={() => { void copyTextToClipboard(localSdp); setCopied(true); setTimeout(() => setCopied(false), 1200); }} className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 disabled:opacity-40 cursor-pointer">{copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{tr(dict, "copy", "Copy")}</span></button>
          </div>
          <textarea id={`${uid}-local`} rows={3} readOnly value={localSdp} placeholder="Generated SDP appears here..." className={`${INP} w-full text-emerald-300 resize-y`} />
        </div>
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <label htmlFor={`${uid}-remote`}>{tr(dict, "protoRtcRemoteSdp", "Remote SDP Offer / Answer")}</label>
            <div className="flex items-center gap-1.5">
              <button type="button" disabled={busy || !remoteSdp.trim()} onClick={() => void handleApplyRemote("offer")} className="text-emerald-300 hover:underline disabled:opacity-40 cursor-pointer">{tr(dict, "protoRtcAcceptOffer", "Accept Offer")}</button>
              <button type="button" disabled={busy || !remoteSdp.trim()} onClick={() => void handleApplyRemote("answer")} className="text-sky-300 hover:underline disabled:opacity-40 cursor-pointer">{tr(dict, "protoRtcApplyAnswer", "Apply Answer")}</button>
            </div>
          </div>
          <textarea id={`${uid}-remote`} rows={3} value={remoteSdp} onChange={(e) => setRemoteSdp(e.target.value)} placeholder="Paste remote SDP..." className={`${INP} w-full resize-y`} />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-6 p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5"><Activity className="w-3.5 h-3.5 text-emerald-400" /><span>{tr(dict, "webrtcTelemetryChart", "Bitrate & Packet Loss")}</span></span>
            <div className="flex items-center gap-1.5 font-mono text-[10px]">
              <span className="px-1.5 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/30 text-emerald-300">{latest.bitrateKbps} kbps</span>
              <span className="px-1.5 py-0.5 rounded bg-rose-950/70 border border-rose-500/30 text-rose-300">{latest.packetLossPct}% loss</span>
              <span className="px-1.5 py-0.5 rounded bg-indigo-950/70 border border-indigo-500/30 text-indigo-300">{latest.rttMs} ms</span>
              <button type="button" onClick={handleSampleProbe} aria-label={tr(dict, "webrtcSampleTick", "Sample telemetry")} className="p-1 rounded border border-slate-700 text-slate-300 hover:text-indigo-300 cursor-pointer"><RefreshCw className="w-3 h-3" /></button>
            </div>
          </div>
          <svg role="img" aria-label={`Bitrate ${latest.bitrateKbps} kbps, packet loss ${latest.packetLossPct}%`} viewBox="0 0 300 74" className="w-full h-20 rounded bg-slate-900/90 border border-slate-800/80">
            <title>Live WebRTC Bitrate and Packet Loss Chart</title>
            <line x1="0" y1="20" x2="300" y2="20" stroke="#1e293b" strokeDasharray="3 3" /><line x1="0" y1="48" x2="300" y2="48" stroke="#1e293b" strokeDasharray="3 3" />
            {bitratePath && <path d={bitratePath} fill="none" stroke="#34d399" strokeWidth="2" strokeLinecap="round" />}
            {lossPath && <path d={lossPath} fill="none" stroke="#fb7185" strokeWidth="1.75" strokeDasharray="4 2" strokeLinecap="round" />}
          </svg>
        </div>

        <div className="lg:col-span-6 p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-200">{tr(dict, "webrtcIceCandidates", "ICE Candidates")} ({iceRows.length})</span>
            {iceRows.length > 0 && <button type="button" onClick={() => setIceRows([])} aria-label={tr(dict, "clear", "Clear candidates")} className="text-slate-400 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>}
          </div>
          <div className="max-h-24 overflow-auto">
            {iceRows.length === 0 ? (
              <div className="py-5 text-center text-slate-500 text-[11px]">{tr(dict, "webrtcNoIce", "Generate an offer or paste SDP to inspect ICE candidates.")}</div>
            ) : (
              <table className="w-full text-left font-mono text-[10px] border-collapse">
                <thead className="text-slate-400 border-b border-slate-800"><tr><th scope="col" className="py-1 pr-2">Side</th><th scope="col" className="py-1 pr-2">Type</th><th scope="col" className="py-1 pr-2">Proto</th><th scope="col" className="py-1">Address:Port</th></tr></thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-200">
                  {iceRows.map((row) => (<tr key={row.id}><td className={`py-1 pr-2 ${row.side === "local" ? "text-indigo-300" : "text-emerald-300"}`}>{row.side}</td><td className="py-1 pr-2">{row.kind}</td><td className="py-1 pr-2">{row.protocol}</td><td className="py-1 truncate max-w-44">{row.address}:{row.port}</td></tr>))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
