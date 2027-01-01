import { Cpu, Loader2, Play, Radio, Send, Shield, Square, Terminal, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { extProgramRun, openwireExecute, thriftInvoke } from "../../services/v060Bridge";
import type {
  ExternalProgramResponse, OpenWireActionResponse, ThriftCallResponse, WebRtcChannelMessage,
} from "../../types/v060";
import { WebRtcDebugSession } from "../../utils/webrtcClient";
import { WebRtcProPanel } from "../stream/WebRtcProPanel";

export type ProtoV060Tab = "thrift" | "openwire" | "webrtc" | "extprog";

export interface ExtraProtocolsV060TabProps {
  dict: I18nDict;
  activeTab: ProtoV060Tab;
}

const INP = "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function ExtraProtocolsV060Tab({ dict, activeTab }: ExtraProtocolsV060TabProps) {
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const [thrift, setThrift] = useState({
    host: "127.0.0.1", port: 9090, method: "ping", framed: true, tls: false, args: '{"id": 1, "name": "demo"}',
  });
  const [thriftRes, setThriftRes] = useState<ThriftCallResponse | null>(null);

  const [ow, setOw] = useState({
    host: "127.0.0.1", port: 61616, user: "admin", pass: "admin", dest: "queue://apiforge.demo",
    action: "probe" as "probe" | "send", tls: false, payload: '{"event":"openwire.ping"}',
  });
  const [owRes, setOwRes] = useState<OpenWireActionResponse | null>(null);

  const rtcRef = useRef<WebRtcDebugSession | null>(null);
  const [rtcState, setRtcState] = useState("idle");
  const [localSdp, setLocalSdp] = useState("");
  const [remoteSdp, setRemoteSdp] = useState("");
  const [rtcInput, setRtcInput] = useState('{"ping": 1}');
  const [rtcMsgs, setRtcMsgs] = useState<WebRtcChannelMessage[]>([]);

  const [ext, setExt] = useState({
    runtime: "python" as "python" | "node" | "java_jar" | "shell",
    scriptPath: "scripts/sign.py",
    args: "",
    stdinJson: '{"payload":"hello"}',
  });
  const [extRes, setExtRes] = useState<ExternalProgramResponse | null>(null);

  useEffect(() => { setErrMsg(null); }, [activeTab]);
  useEffect(() => () => { rtcRef.current?.close(); rtcRef.current = null; }, []);

  const ensureRtc = (): WebRtcDebugSession => {
    if (!rtcRef.current) {
      rtcRef.current = new WebRtcDebugSession({
        onMessage: (msg) => setRtcMsgs((prev) => [msg, ...prev].slice(0, 120)),
        onStateChange: (st) => setRtcState(st),
      });
    }
    return rtcRef.current;
  };

  const runThrift = async () => {
    if (busy || !thrift.host.trim() || !thrift.method.trim()) return;
    setBusy(true); setErrMsg(null);
    try {
      const res = await thriftInvoke({
        host: thrift.host.trim(), port: thrift.port || 9090, methodName: thrift.method.trim(),
        framed: thrift.framed, useTls: thrift.tls, verifyTls: true, argsJson: thrift.args,
      });
      setThriftRes(res);
      if (!res.ok && res.error) setErrMsg(res.error);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const runOpenWire = async () => {
    if (busy || !ow.host.trim()) return;
    setBusy(true); setErrMsg(null);
    try {
      const res = await openwireExecute({
        host: ow.host.trim(), port: ow.port || 61616, username: ow.user, password: ow.pass,
        action: ow.action, destination: ow.dest.trim(), payload: ow.action === "send" ? ow.payload : undefined,
        useTls: ow.tls, verifyTls: true,
      });
      setOwRes(res);
      if (!res.ok && res.error) setErrMsg(res.error);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleRtcOffer = async () => {
    setBusy(true); setErrMsg(null);
    try { setLocalSdp(await ensureRtc().createOffer()); }
    catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleRtcAccept = async () => {
    if (!remoteSdp.trim()) return;
    setBusy(true); setErrMsg(null);
    try { setLocalSdp(await ensureRtc().acceptOfferAndCreateAnswer(remoteSdp.trim())); }
    catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleRtcApplyAnswer = async () => {
    if (!remoteSdp.trim()) return;
    setBusy(true); setErrMsg(null);
    try { await ensureRtc().applyRemoteAnswer(remoteSdp.trim()); }
    catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleRtcSend = () => {
    if (!rtcInput.trim()) return;
    setErrMsg(null);
    const sent = ensureRtc().send(rtcInput);
    if (!sent) setErrMsg(tr(dict, "protoRtcNotOpen", "DataChannel is not open yet. Complete SDP offer/answer exchange first."));
  };

  const handleRtcClose = () => {
    rtcRef.current?.close();
    rtcRef.current = null;
    setRtcState("closed");
  };

  const runExtProgram = async () => {
    if (busy || !ext.scriptPath.trim()) return;
    setBusy(true); setErrMsg(null);
    try {
      const argsList = ext.args.trim() ? ext.args.trim().split(/\s+/) : [];
      const res = await extProgramRun({
        runtime: ext.runtime,
        scriptPath: ext.scriptPath.trim(),
        args: argsList,
        stdinJson: ext.stdinJson,
      });
      setExtRes(res);
      if (!res.ok && res.error) setErrMsg(res.error);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-2.5 text-xs">
      {errMsg && <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}

      {activeTab === "thrift" && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-5 space-y-1"><span className="text-[11px] text-slate-400">Host</span><input value={thrift.host} onChange={(e) => setThrift({ ...thrift, host: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">Port</span><input type="number" value={thrift.port} onChange={(e) => setThrift({ ...thrift, port: Number(e.target.value) || 9090 })} className={INP} /></label>
            <label className="sm:col-span-5 space-y-1"><span className="text-[11px] text-slate-400">{tr(dict, "protoThriftMethod", "Method Name")}</span><input value={thrift.method} onChange={(e) => setThrift({ ...thrift, method: e.target.value })} className={INP} /></label>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer"><input type="checkbox" checked={thrift.framed} onChange={(e) => setThrift({ ...thrift, framed: e.target.checked })} className="accent-indigo-500" /><span>TFramedTransport</span></label>
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer"><input type="checkbox" checked={thrift.tls} onChange={(e) => setThrift({ ...thrift, tls: e.target.checked })} className="accent-indigo-500" /><Shield className="w-3.5 h-3.5 text-emerald-400" /><span>TLS</span></label>
            <button type="button" disabled={busy} onClick={() => void runThrift()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "protoThriftInvokeBtn", "Invoke Thrift")}</span>
            </button>
          </div>
          <label className="block space-y-1"><span className="text-[11px] text-slate-400">{tr(dict, "protoArgsJson", "Arguments JSON")}</span><textarea rows={3} value={thrift.args} onChange={(e) => setThrift({ ...thrift, args: e.target.value })} className={`${INP} resize-y`} /></label>
          {thriftRes && (
            <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={thriftRes.ok ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>{thriftRes.summary}</span>
                <span className="text-indigo-300">{thriftRes.replyType}</span>
                <span className="text-slate-500">{thriftRes.durationMs} ms</span>
              </div>
              <pre className="p-2 rounded bg-slate-900 text-emerald-300 max-h-36 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(thriftRes.payload, null, 2)}</pre>
              {thriftRes.rawHex && <div className="text-[10px] text-slate-500 truncate">HEX: {thriftRes.rawHex}</div>}
            </div>
          )}
        </div>
      )}

      {activeTab === "openwire" && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-4 space-y-1"><span className="text-[11px] text-slate-400">Host</span><input value={ow.host} onChange={(e) => setOw({ ...ow, host: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">Port</span><input type="number" value={ow.port} onChange={(e) => setOw({ ...ow, port: Number(e.target.value) || 61616 })} className={INP} /></label>
            <label className="sm:col-span-3 space-y-1"><span className="text-[11px] text-slate-400">User</span><input value={ow.user} onChange={(e) => setOw({ ...ow, user: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-3 space-y-1"><span className="text-[11px] text-slate-400">Pass</span><input type="password" value={ow.pass} onChange={(e) => setOw({ ...ow, pass: e.target.value })} className={INP} /></label>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <input value={ow.dest} onChange={(e) => setOw({ ...ow, dest: e.target.value })} placeholder="queue://demo" className={`${INP} flex-1 min-w-40`} />
            <select value={ow.action} onChange={(e) => setOw({ ...ow, action: e.target.value as "probe" | "send" })} className={`${INP} w-28`}><option value="probe" className="bg-slate-900">probe</option><option value="send" className="bg-slate-900">send</option></select>
            <label className="inline-flex items-center gap-1 text-slate-300 cursor-pointer"><input type="checkbox" checked={ow.tls} onChange={(e) => setOw({ ...ow, tls: e.target.checked })} className="accent-indigo-500" /><Shield className="w-3.5 h-3.5 text-emerald-400" /><span>TLS</span></label>
            <button type="button" disabled={busy} onClick={() => void runOpenWire()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "dbExecuteBtn", "Execute")}</span>
            </button>
          </div>
          {ow.action === "send" && <textarea rows={3} value={ow.payload} onChange={(e) => setOw({ ...ow, payload: e.target.value })} className={`${INP} resize-y`} />}
          {owRes && (
            <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] flex items-center gap-2 flex-wrap">
              <span className={owRes.ok ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>{owRes.summary}</span>
              <span className="text-indigo-300">v{owRes.wireFormatVersion} ({owRes.brokerVersion})</span>
              <span className="text-slate-500">{owRes.durationMs} ms</span>
            </div>
          )}
        </div>
      )}

      {activeTab === "webrtc" && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 font-mono text-[10px] inline-flex items-center gap-1"><Radio className="w-3 h-3" />{rtcState}</span>
            <button type="button" disabled={busy} onClick={() => void handleRtcOffer()} className="px-2.5 py-1 rounded bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">{tr(dict, "protoRtcCreateOffer", "Create Offer")}</button>
            <button type="button" disabled={busy || !remoteSdp.trim()} onClick={() => void handleRtcAccept()} className="px-2.5 py-1 rounded border border-emerald-500/40 bg-emerald-950/70 text-emerald-200 hover:bg-emerald-600 hover:text-white disabled:opacity-40 font-semibold cursor-pointer">{tr(dict, "protoRtcAcceptOffer", "Accept Offer")}</button>
            <button type="button" disabled={busy || !remoteSdp.trim()} onClick={() => void handleRtcApplyAnswer()} className="px-2.5 py-1 rounded border border-sky-500/40 bg-sky-950/70 text-sky-200 hover:bg-sky-600 hover:text-white disabled:opacity-40 font-semibold cursor-pointer">{tr(dict, "protoRtcApplyAnswer", "Apply Answer")}</button>
            <button type="button" onClick={handleRtcClose} className="px-2.5 py-1 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 hover:bg-rose-600 hover:text-white inline-flex items-center gap-1 cursor-pointer"><Square className="w-3 h-3" /><span>{tr(dict, "sshStopBtn", "Close")}</span></button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="space-y-1"><span className="text-[11px] text-slate-400">{tr(dict, "protoRtcLocalSdp", "Local SDP (Offer / Answer)")}</span><textarea rows={3} readOnly value={localSdp} placeholder="Generated SDP..." className={`${INP} resize-y text-emerald-300`} /></label>
            <label className="space-y-1"><span className="text-[11px] text-slate-400">{tr(dict, "protoRtcRemoteSdp", "Remote SDP (Paste peer Offer/Answer)")}</span><textarea rows={3} value={remoteSdp} onChange={(e) => setRemoteSdp(e.target.value)} placeholder="Paste remote SDP..." className={`${INP} resize-y`} /></label>
          </div>
          <div className="flex items-center gap-2">
            <input value={rtcInput} onChange={(e) => setRtcInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleRtcSend(); } }} placeholder="DataChannel message..." className={`${INP} flex-1`} />
            <button type="button" onClick={handleRtcSend} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"><Send className="w-3.5 h-3.5" /><span>{dict.send}</span></button>
            <button type="button" onClick={() => setRtcMsgs([])} className="p-1.5 rounded border border-slate-700 bg-slate-950 text-slate-400 hover:text-rose-400 cursor-pointer" aria-label={dict.proxyClear}><Trash2 className="w-3.5 h-3.5" /></button>
          </div>
          <div className="max-h-32 overflow-y-auto p-2 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1">
            {rtcMsgs.length === 0 ? <div className="py-3 text-center text-slate-500 font-sans">{tr(dict, "protoRtcNoMsgs", "No DataChannel messages yet.")}</div> : rtcMsgs.map((m) => (
              <div key={m.id} className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-900 border border-slate-800">
                <span className={m.direction === "local" ? "text-indigo-300" : m.direction === "remote" ? "text-emerald-300" : "text-amber-300"}>[{m.direction}] {m.text}</span>
                <span className="text-[10px] text-slate-500 shrink-0">{new Date(m.timestampMs).toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
          <WebRtcProPanel dict={dict} />
        </div>
      )}

      {activeTab === "extprog" && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-3 space-y-1">
              <span className="text-[11px] text-slate-400">{tr(dict, "protoExtRuntime", "Runtime")}</span>
              <select value={ext.runtime} onChange={(e) => setExt({ ...ext, runtime: e.target.value as "python" | "node" | "java_jar" | "shell" })} className={INP}>
                <option value="python" className="bg-slate-900">python</option>
                <option value="node" className="bg-slate-900">node</option>
                <option value="java_jar" className="bg-slate-900">java_jar</option>
                <option value="shell" className="bg-slate-900">shell</option>
              </select>
            </label>
            <label className="sm:col-span-5 space-y-1"><span className="text-[11px] text-slate-400">{tr(dict, "protoExtScriptPath", "Workspace Script (scripts/...)")}</span><input value={ext.scriptPath} onChange={(e) => setExt({ ...ext, scriptPath: e.target.value })} placeholder="scripts/sign.py" className={INP} /></label>
            <label className="sm:col-span-4 space-y-1"><span className="text-[11px] text-slate-400">{tr(dict, "protoExtArgs", "CLI Args")}</span><input value={ext.args} onChange={(e) => setExt({ ...ext, args: e.target.value })} placeholder="--mode hmac" className={INP} /></label>
          </div>
          <label className="block space-y-1"><span className="text-[11px] text-slate-400">{tr(dict, "protoExtStdin", "JSON Stdin")}</span><textarea rows={3} value={ext.stdinJson} onChange={(e) => setExt({ ...ext, stdinJson: e.target.value })} className={`${INP} resize-y`} /></label>
          <button type="button" disabled={busy || !ext.scriptPath.trim()} onClick={() => void runExtProgram()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Terminal className="w-3.5 h-3.5" />}<span>{tr(dict, "protoExtRunBtn", "Run External Program")}</span>
          </button>
          {extRes && (
            <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <Cpu className="w-3.5 h-3.5 text-indigo-400" />
                <span className={extRes.ok ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>exit {extRes.exitCode}</span>
                <span className="text-slate-500">{extRes.durationMs} ms</span>
              </div>
              {extRes.parsedJson != null && <pre className="p-2 rounded bg-slate-900 text-indigo-300 max-h-28 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(extRes.parsedJson, null, 2)}</pre>}
              {extRes.stdout && <pre className="p-2 rounded bg-slate-900 text-emerald-300 max-h-24 overflow-auto whitespace-pre-wrap break-all">{extRes.stdout}</pre>}
              {extRes.stderr && <pre className="p-2 rounded bg-rose-950/40 text-rose-300 max-h-24 overflow-auto whitespace-pre-wrap break-all">{extRes.stderr}</pre>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
