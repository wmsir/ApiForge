import {
  ArrowRightLeft, Cpu, ExternalLink, Loader2, Play, Radio, RefreshCw, Send,
  Server, Shield, Square, Terminal, Trash2, Webhook, Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, sendHttpRequest } from "../../services/tauriBridge";
import {
  amqpExecute, graphqlSubClose, graphqlSubOpen, graphqlSubPoll,
  sshTunnelList, sshTunnelStart, sshTunnelStop, stompExecute,
} from "../../services/v050Bridge";
import type { HttpRequestSpec, KeyValueItem } from "../../types/api";
import type {
  AmqpActionResponse, GraphqlSubEvent, GraphqlSubStatus,
  SshTunnelStatus, StompActionResponse,
} from "../../types/v050";
import { buildTrpcRequest, unwrapTrpcResponse } from "../../utils/trpcClient";
import { ExtraProtocolsV060Tab, type ProtoV060Tab } from "./ExtraProtocolsV060Tab";

export interface ExtraProtocolsV050PanelProps {
  dict: I18nDict;
  onSendHttp?: (req: HttpRequestSpec) => void;
}

type ProtoTab = "amqp" | "stomp" | "gqlsub" | "trpc" | "ssh" | ProtoV060Tab;
interface TrpcRunOutput { status: number; durationMs: number; ok: boolean; data: unknown; error?: string; }

const INP = "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function parseHeaderLines(raw: string): KeyValueItem[] {
  return raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).flatMap((line) => {
    const idx = line.indexOf(":");
    return idx > 0 ? [{ key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim(), enabled: true }] : [];
  });
}

export function ExtraProtocolsV050Panel({ dict, onSendHttp }: ExtraProtocolsV050PanelProps) {
  const [tab, setTab] = useState<ProtoTab>("amqp");
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const [amqp, setAmqp] = useState({ host: "127.0.0.1", port: 5672, vhost: "/", user: "guest", pass: "guest", tls: false, queue: "apiforge.demo", action: "declare" as "declare" | "publish" | "get", payload: '{"event":"ping"}' });
  const [amqpRes, setAmqpRes] = useState<AmqpActionResponse | null>(null);

  const [stomp, setStomp] = useState({ host: "127.0.0.1", port: 61613, login: "guest", pass: "guest", tls: false, dest: "/queue/demo", action: "send" as "send" | "subscribe", payload: '{"hello":"stomp"}' });
  const [stompRes, setStompRes] = useState<StompActionResponse | null>(null);

  const [gql, setGql] = useState({ url: "ws://127.0.0.1:4000/graphql", proto: "graphql-transport-ws" as "graphql-transport-ws" | "graphql-ws", query: "subscription {\n  messageAdded { id text }\n}", vars: "{}", headers: "" });
  const [gqlStatus, setGqlStatus] = useState<GraphqlSubStatus | null>(null);
  const [gqlEvents, setGqlEvents] = useState<GraphqlSubEvent[]>([]);
  const gqlSessionRef = useRef<string | null>(null);

  const [trpc, setTrpc] = useState({ baseUrl: "http://127.0.0.1:3000/trpc", proc: "user.getById", type: "query" as "query" | "mutation", batch: false, input: '{"id": 1}' });
  const [trpcRes, setTrpcRes] = useState<TrpcRunOutput | null>(null);

  const [tunnels, setTunnels] = useState<SshTunnelStatus[]>([]);
  const [ssh, setSsh] = useState({ name: "DB Tunnel", host: "bastion.internal", port: 22, user: "ops", key: "", rHost: "127.0.0.1", rPort: 5432, lPort: 15432 });

  const refreshTunnels = useCallback(async () => {
    try { setTunnels(await sshTunnelList()); } catch (err) { setErrMsg(extractErrorMessage(err)); }
  }, []);

  useEffect(() => { if (tab === "ssh") void refreshTunnels(); }, [tab, refreshTunnels]);

  useEffect(() => {
    const sid = gqlStatus?.connected ? gqlStatus.sessionId : null;
    gqlSessionRef.current = sid;
    if (!sid) return;
    const poll = () => {
      void graphqlSubPoll(sid).then((batch) => {
        if (batch.length === 0) return;
        setGqlEvents((prev) => {
          const seen = new Set(prev.map((e) => e.id));
          const fresh = batch.filter((e) => !seen.has(e.id));
          return fresh.length ? [...fresh.reverse(), ...prev].slice(0, 200) : prev;
        });
      }).catch(() => undefined);
    };
    poll();
    const id = setInterval(poll, 1200);
    return () => clearInterval(id);
  }, [gqlStatus?.connected, gqlStatus?.sessionId]);

  useEffect(() => () => { if (gqlSessionRef.current) void graphqlSubClose(gqlSessionRef.current).catch(() => undefined); }, []);

  const runAmqp = async () => {
    if (busy || !amqp.host.trim() || !amqp.queue.trim()) return;
    setBusy(true); setErrMsg(null);
    try {
      const res = await amqpExecute({
        host: amqp.host.trim(), port: amqp.port || (amqp.tls ? 5671 : 5672), vhost: amqp.vhost.trim() || "/",
        username: amqp.user, password: amqp.pass, useTls: amqp.tls, queue: amqp.queue.trim(),
        action: amqp.action, payload: amqp.action === "publish" ? amqp.payload : undefined,
      });
      setAmqpRes(res);
      if (!res.ok && res.error) setErrMsg(res.error);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const runStomp = async () => {
    if (busy || !stomp.host.trim() || !stomp.dest.trim()) return;
    setBusy(true); setErrMsg(null);
    try {
      const res = await stompExecute({
        host: stomp.host.trim(), port: stomp.port || (stomp.tls ? 61614 : 61613),
        login: stomp.login, passcode: stomp.pass, useTls: stomp.tls, destination: stomp.dest.trim(),
        action: stomp.action, payload: stomp.action === "send" ? stomp.payload : undefined, maxFrames: 20,
      });
      setStompRes(res);
      if (!res.ok && res.error) setErrMsg(res.error);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const toggleGqlSub = async () => {
    if (busy) return;
    setBusy(true); setErrMsg(null);
    try {
      if (gqlStatus?.connected) {
        await graphqlSubClose(gqlStatus.sessionId);
        setGqlStatus({ ...gqlStatus, connected: false });
      } else {
        const st = await graphqlSubOpen({
          url: gql.url.trim(), query: gql.query, variablesJson: gql.vars.trim() || "{}",
          headers: parseHeaderLines(gql.headers), protocol: gql.proto, verifyTls: true,
        });
        setGqlStatus(st);
        if (st.error) setErrMsg(st.error);
      }
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const runTrpc = async (openOnly: boolean) => {
    if (busy || !trpc.baseUrl.trim() || !trpc.proc.trim()) return;
    setErrMsg(null);
    try {
      const req = buildTrpcRequest({
        baseUrl: trpc.baseUrl.trim(), procedure: trpc.proc.trim(),
        type: trpc.type, inputJson: trpc.input, batch: trpc.batch,
      });
      if (openOnly && onSendHttp) { onSendHttp(req); return; }
      setBusy(true);
      const resp = await sendHttpRequest(req, []);
      const unwrapped = unwrapTrpcResponse(resp.body, trpc.batch);
      setTrpcRes({ status: resp.status, durationMs: resp.durationMs, ...unwrapped });
      if (!unwrapped.ok && unwrapped.error) setErrMsg(unwrapped.error);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleStartTunnel = async () => {
    if (busy || !ssh.host.trim() || !ssh.user.trim() || !ssh.rHost.trim()) return;
    setBusy(true); setErrMsg(null);
    try {
      const st = await sshTunnelStart({
        id: `ssh-${Date.now().toString(36)}`, name: ssh.name.trim() || `${ssh.rHost}:${ssh.rPort}`,
        sshHost: ssh.host.trim(), sshPort: ssh.port || 22, sshUser: ssh.user.trim(),
        identityFile: ssh.key.trim() || undefined, remoteHost: ssh.rHost.trim(),
        remotePort: ssh.rPort || 5432, localPort: ssh.lPort || 15432,
      });
      if (st.error) setErrMsg(st.error);
      await refreshTunnels();
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const handleStopTunnel = async (id: string) => {
    setBusy(true);
    try { await sshTunnelStop(id); await refreshTunnels(); }
    catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(false); }
  };

  const tabs: { id: ProtoTab; label: string; icon: typeof Zap }[] = [
    { id: "amqp", label: tr(dict, "protoAmqpTab", "RabbitMQ (AMQP)"), icon: Zap },
    { id: "stomp", label: tr(dict, "protoStompTab", "STOMP"), icon: Webhook },
    { id: "gqlsub", label: tr(dict, "protoGqlSubTab", "GraphQL Sub"), icon: Radio },
    { id: "trpc", label: tr(dict, "protoTrpcTab", "tRPC"), icon: ArrowRightLeft },
    { id: "ssh", label: tr(dict, "protoSshTab", "SSH Tunnel"), icon: Terminal },
    { id: "thrift", label: tr(dict, "protoThriftTab", "Apache Thrift"), icon: Server },
    { id: "openwire", label: tr(dict, "protoOpenWireTab", "ActiveMQ OpenWire"), icon: Zap },
    { id: "webrtc", label: tr(dict, "protoWebRtcTab", "WebRTC DataChannel"), icon: Radio },
    { id: "extprog", label: tr(dict, "protoExtProgTab", "External Program"), icon: Cpu },
  ];

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-1 flex-wrap border-b border-slate-800 pb-2">
        {tabs.map((t) => {
          const Icon = t.icon;
          return <button key={t.id} type="button" onClick={() => { setTab(t.id); setErrMsg(null); }} className={`px-2.5 py-1.5 rounded-md font-medium inline-flex items-center gap-1.5 border cursor-pointer ${tab === t.id ? "bg-indigo-500 text-white border-indigo-500" : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/50"}`}><Icon className="w-3.5 h-3.5" /><span>{t.label}</span></button>;
        })}
      </div>

      {errMsg && <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}

      {tab === "amqp" && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-4 space-y-1"><span className="text-[11px] text-slate-400">Host</span><input value={amqp.host} onChange={(e) => setAmqp({ ...amqp, host: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">Port</span><input type="number" value={amqp.port} onChange={(e) => setAmqp({ ...amqp, port: Number(e.target.value) || 5672 })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">VHost</span><input value={amqp.vhost} onChange={(e) => setAmqp({ ...amqp, vhost: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">User</span><input value={amqp.user} onChange={(e) => setAmqp({ ...amqp, user: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">Pass</span><input type="password" value={amqp.pass} onChange={(e) => setAmqp({ ...amqp, pass: e.target.value })} className={INP} /></label>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <input value={amqp.queue} onChange={(e) => setAmqp({ ...amqp, queue: e.target.value })} placeholder="Queue name" className={`${INP} flex-1 min-w-40`} />
            <select value={amqp.action} onChange={(e) => setAmqp({ ...amqp, action: e.target.value as "declare" | "publish" | "get" })} className={`${INP} w-28`}><option value="declare" className="bg-slate-900">declare</option><option value="publish" className="bg-slate-900">publish</option><option value="get" className="bg-slate-900">get</option></select>
            <label className="inline-flex items-center gap-1 text-slate-300 cursor-pointer"><input type="checkbox" checked={amqp.tls} onChange={(e) => setAmqp({ ...amqp, tls: e.target.checked })} className="accent-indigo-500" /><Shield className="w-3.5 h-3.5 text-emerald-400" /><span>TLS</span></label>
            <button type="button" disabled={busy} onClick={() => void runAmqp()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "dbExecuteBtn", "Execute")}</span></button>
          </div>
          {amqp.action === "publish" && <textarea rows={3} value={amqp.payload} onChange={(e) => setAmqp({ ...amqp, payload: e.target.value })} className={`${INP} resize-y`} />}
          {amqpRes && <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1"><div className="flex items-center gap-2 flex-wrap"><span className={amqpRes.ok ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>{amqpRes.summary}</span><span className="text-slate-500">{amqpRes.durationMs} ms · {amqpRes.serverBanner}</span>{amqpRes.messageCount != null && <span className="text-indigo-300">msgs: {amqpRes.messageCount}</span>}</div>{amqpRes.payload && <pre className="p-2 rounded bg-slate-900 text-emerald-300 whitespace-pre-wrap break-all max-h-40 overflow-auto">{amqpRes.payload}</pre>}</div>}
        </div>
      )}

      {tab === "stomp" && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-4 space-y-1"><span className="text-[11px] text-slate-400">Host</span><input value={stomp.host} onChange={(e) => setStomp({ ...stomp, host: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">Port</span><input type="number" value={stomp.port} onChange={(e) => setStomp({ ...stomp, port: Number(e.target.value) || 61613 })} className={INP} /></label>
            <label className="sm:col-span-3 space-y-1"><span className="text-[11px] text-slate-400">Login</span><input value={stomp.login} onChange={(e) => setStomp({ ...stomp, login: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-3 space-y-1"><span className="text-[11px] text-slate-400">Passcode</span><input type="password" value={stomp.pass} onChange={(e) => setStomp({ ...stomp, pass: e.target.value })} className={INP} /></label>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <input value={stomp.dest} onChange={(e) => setStomp({ ...stomp, dest: e.target.value })} placeholder="/queue/demo" className={`${INP} flex-1 min-w-40`} />
            <select value={stomp.action} onChange={(e) => setStomp({ ...stomp, action: e.target.value as "send" | "subscribe" })} className={`${INP} w-28`}><option value="send" className="bg-slate-900">send</option><option value="subscribe" className="bg-slate-900">subscribe</option></select>
            <label className="inline-flex items-center gap-1 text-slate-300 cursor-pointer"><input type="checkbox" checked={stomp.tls} onChange={(e) => setStomp({ ...stomp, tls: e.target.checked })} className="accent-indigo-500" /><Shield className="w-3.5 h-3.5 text-emerald-400" /><span>TLS</span></label>
            <button type="button" disabled={busy} onClick={() => void runStomp()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "dbExecuteBtn", "Execute")}</span></button>
          </div>
          {stomp.action === "send" && <textarea rows={3} value={stomp.payload} onChange={(e) => setStomp({ ...stomp, payload: e.target.value })} className={`${INP} resize-y`} />}
          {stompRes && <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1.5"><div className="flex items-center gap-2 flex-wrap"><span className={stompRes.ok ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>{stompRes.summary}</span><span className="text-slate-500">v{stompRes.serverVersion} · {stompRes.durationMs} ms</span></div>{stompRes.frames.map((f, i) => <div key={i} className="p-2 rounded bg-slate-900 border border-slate-800 space-y-0.5"><div className="text-indigo-300 font-semibold">{f.command}</div><pre className="text-emerald-300 whitespace-pre-wrap break-all">{f.body}</pre></div>)}</div>}
        </div>
      )}

      {tab === "gqlsub" && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2 flex-wrap">
            <input value={gql.url} disabled={Boolean(gqlStatus?.connected)} onChange={(e) => setGql({ ...gql, url: e.target.value })} placeholder="ws://127.0.0.1:4000/graphql" className={`${INP} flex-1 min-w-44`} />
            <select value={gql.proto} disabled={Boolean(gqlStatus?.connected)} onChange={(e) => setGql({ ...gql, proto: e.target.value as "graphql-transport-ws" | "graphql-ws" })} className={`${INP} w-44`}><option value="graphql-transport-ws" className="bg-slate-900">graphql-transport-ws</option><option value="graphql-ws" className="bg-slate-900">graphql-ws</option></select>
            <button type="button" disabled={busy || !gql.url.trim()} onClick={() => void toggleGqlSub()} className={`px-3 py-1.5 rounded-md font-semibold text-white inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer ${gqlStatus?.connected ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"}`}>{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : gqlStatus?.connected ? <Square className="w-3.5 h-3.5" /> : <Radio className="w-3.5 h-3.5" />}<span>{gqlStatus?.connected ? tr(dict, "gqlSubDisconnect", "Disconnect") : tr(dict, "gqlSubConnect", "Connect")}</span></button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="space-y-1"><span className="text-[11px] text-slate-400">Subscription Query</span><textarea rows={3} value={gql.query} onChange={(e) => setGql({ ...gql, query: e.target.value })} className={`${INP} resize-y`} /></label>
            <div className="space-y-2">
              <label className="block space-y-1"><span className="text-[11px] text-slate-400">Variables JSON</span><input value={gql.vars} onChange={(e) => setGql({ ...gql, vars: e.target.value })} className={INP} /></label>
              <label className="block space-y-1"><span className="text-[11px] text-slate-400">Headers (Key: Value per line)</span><textarea rows={2} value={gql.headers} onChange={(e) => setGql({ ...gql, headers: e.target.value })} placeholder="Authorization: Bearer ..." className={`${INP} resize-y`} /></label>
            </div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
            <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-[11px]">
              <div className="flex items-center gap-2"><span className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${gqlStatus?.connected ? "bg-emerald-950 text-emerald-300 border border-emerald-500/40" : "bg-slate-800 text-slate-400"}`}>{gqlStatus?.connected ? "LIVE" : "IDLE"}</span><span className="text-slate-300 font-semibold">{tr(dict, "gqlSubEvents", "Live Events")} ({gqlEvents.length})</span></div>
              <button type="button" onClick={() => setGqlEvents([])} className="text-slate-400 hover:text-rose-400 inline-flex items-center gap-1 cursor-pointer"><Trash2 className="w-3 h-3" /><span>{dict.proxyClear}</span></button>
            </div>
            <div className="max-h-44 overflow-y-auto p-2 space-y-1 font-mono text-[11px]">
              {gqlEvents.length === 0 ? <div className="py-4 text-center text-slate-500">{tr(dict, "gqlSubNoEvents", "No subscription events yet.")}</div> : gqlEvents.map((ev) => (
                <div key={ev.id} className="p-2 rounded bg-slate-900 border border-slate-800 space-y-0.5"><div className="flex items-center justify-between text-[10px]"><span className="text-indigo-300 uppercase font-semibold">{ev.eventType}</span><span className="text-slate-500">{new Date(ev.timestampMs).toLocaleTimeString()}</span></div><pre className="text-emerald-300 whitespace-pre-wrap break-all">{ev.payloadJson}</pre></div>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === "trpc" && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <label className="sm:col-span-6 space-y-1"><span className="text-[11px] text-slate-400">Base URL</span><input value={trpc.baseUrl} onChange={(e) => setTrpc({ ...trpc, baseUrl: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-6 space-y-1"><span className="text-[11px] text-slate-400">Procedure Path</span><input value={trpc.proc} onChange={(e) => setTrpc({ ...trpc, proc: e.target.value })} placeholder="user.getById" className={INP} /></label>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-0.5 bg-slate-950 p-0.5 rounded border border-slate-800">
              {(["query", "mutation"] as const).map((k) => <button key={k} type="button" onClick={() => setTrpc({ ...trpc, type: k })} className={`px-2.5 py-1 rounded font-mono cursor-pointer ${trpc.type === k ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>{k}</button>)}
            </div>
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer"><input type="checkbox" checked={trpc.batch} onChange={(e) => setTrpc({ ...trpc, batch: e.target.checked })} className="accent-indigo-500" /><span>Batch (?batch=1)</span></label>
            <button type="button" disabled={busy || !trpc.baseUrl.trim() || !trpc.proc.trim()} onClick={() => void runTrpc(false)} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}<span>{tr(dict, "trpcBuildSend", "Build & Send")}</span></button>
            {onSendHttp && <button type="button" onClick={() => void runTrpc(true)} className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"><ExternalLink className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "trpcOpenHttp", "Open in HTTP")}</span></button>}
          </div>
          <label className="block space-y-1"><span className="text-[11px] text-slate-400">Input JSON</span><textarea rows={3} value={trpc.input} onChange={(e) => setTrpc({ ...trpc, input: e.target.value })} className={`${INP} resize-y`} /></label>
          {trpcRes && <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1"><div className="flex items-center gap-2"><span className={trpcRes.ok ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>HTTP {trpcRes.status} · {trpcRes.ok ? "OK" : "ERR"}</span><span className="text-slate-500">{trpcRes.durationMs} ms</span></div><pre className="p-2 rounded bg-slate-900 text-emerald-300 max-h-44 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(trpcRes.data ?? trpcRes.error, null, 2)}</pre></div>}
        </div>
      )}

      {tab === "ssh" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-12 gap-2">
            <label className="sm:col-span-3 space-y-1"><span className="text-[11px] text-slate-400">Name</span><input value={ssh.name} onChange={(e) => setSsh({ ...ssh, name: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-4 space-y-1"><span className="text-[11px] text-slate-400">Jump Host</span><input value={ssh.host} onChange={(e) => setSsh({ ...ssh, host: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">SSH Port</span><input type="number" value={ssh.port} onChange={(e) => setSsh({ ...ssh, port: Number(e.target.value) || 22 })} className={INP} /></label>
            <label className="sm:col-span-3 space-y-1"><span className="text-[11px] text-slate-400">SSH User</span><input value={ssh.user} onChange={(e) => setSsh({ ...ssh, user: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-4 space-y-1"><span className="text-[11px] text-slate-400">Remote DB Host</span><input value={ssh.rHost} onChange={(e) => setSsh({ ...ssh, rHost: e.target.value })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">Remote Port</span><input type="number" value={ssh.rPort} onChange={(e) => setSsh({ ...ssh, rPort: Number(e.target.value) || 5432 })} className={INP} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="text-[11px] text-slate-400">Local Port</span><input type="number" value={ssh.lPort} onChange={(e) => setSsh({ ...ssh, lPort: Number(e.target.value) || 15432 })} className={INP} /></label>
            <label className="sm:col-span-4 space-y-1"><span className="text-[11px] text-slate-400">Identity Key (opt)</span><input value={ssh.key} onChange={(e) => setSsh({ ...ssh, key: e.target.value })} placeholder="~/.ssh/id_ed25519" className={INP} /></label>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy} onClick={() => void handleStartTunnel()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">{busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "sshStartTunnel", "Start Tunnel")}</span></button>
            <button type="button" onClick={() => void refreshTunnels()} className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"><RefreshCw className="w-3.5 h-3.5" /><span>{tr(dict, "gitRefresh", "Refresh")}</span></button>
          </div>
          <div className="space-y-1.5">
            {tunnels.length === 0 ? <div className="p-4 rounded-lg border border-dashed border-slate-800 text-center text-slate-500">{tr(dict, "sshNoTunnels", "No active SSH port-forwarding tunnels.")}</div> : tunnels.map((t) => (
              <div key={t.id} className="px-3 py-2 rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-between gap-2 font-mono text-[11px]">
                <div className="min-w-0"><div className="text-slate-100 font-semibold truncate">{t.name} <span className="text-emerald-400">127.0.0.1:{t.localPort} → {t.remoteTarget}</span></div><div className="text-[10px] text-slate-500 truncate">{t.sshBanner}{t.pid ? ` · PID ${t.pid}` : ""}{t.error ? ` · ${t.error}` : ""}</div></div>
                <button type="button" disabled={busy} onClick={() => void handleStopTunnel(t.id)} className="px-2 py-1 rounded bg-rose-950 border border-rose-500/40 text-rose-300 hover:bg-rose-600 hover:text-white inline-flex items-center gap-1 shrink-0 cursor-pointer"><Square className="w-3 h-3" /><span>{tr(dict, "sshStopBtn", "Stop")}</span></button>
              </div>
            ))}
          </div>
        </div>
      )}

      {(tab === "thrift" || tab === "openwire" || tab === "webrtc" || tab === "extprog") && (
        <ExtraProtocolsV060Tab dict={dict} activeTab={tab} />
      )}
    </div>
  );
}
