import { FileCode2, Play, Plug, Send, Trash2, Unplug, Upload } from "lucide-react";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import {
  grpcInvokeUnary, grpcParseProto, socketConnect, socketDisconnect, socketSend,
} from "../../services/protocolBridge";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { EnvVariable, KeyValueItem } from "../../types/api";
import type {
  GrpcInvokeResponse, ProtoSchema, SocketEncoding, SocketFrame, SocketProtocol,
} from "../../types/protocols";
import { interpolateTemplate } from "../../utils/interpolation";
import { KeyValueEditor } from "../KeyValueEditor";

const STARTER_PROTO = `syntax = "proto3";\npackage demo;\nservice Greeter {\n  rpc SayHello (HelloRequest) returns (HelloReply);\n}\nmessage HelloRequest { string name = 1; int32 count = 2; }\nmessage HelloReply { string message = 1; }`;

function tr(dict: I18nDict, key: string, fallback: string): string {
  const val = (dict as Record<string, string>)[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

function buildInputStub(schema: ProtoSchema, inputType: string): string {
  const shortName = inputType.split(".").pop() ?? inputType;
  const msg = schema.messages.find((m) => m.name === shortName || m.name === inputType);
  if (!msg) return "{\n  \n}";
  const obj: Record<string, unknown> = {};
  for (const f of msg.fields) {
    let sample: unknown = {};
    if (/^(int|uint|sint|fixed|sfixed)(32|64)$/.test(f.fieldType)) sample = 1;
    else if (f.fieldType === "float" || f.fieldType === "double") sample = 1.5;
    else if (f.fieldType === "bool") sample = true;
    else if (f.fieldType === "string") sample = f.name === "name" ? "ApiForge" : `sample_${f.name}`;
    obj[f.name] = f.repeated ? [sample] : sample;
  }
  return JSON.stringify(obj, null, 2);
}

export interface GrpcWorkbenchViewProps {
  dict: I18nDict;
  envVariables: EnvVariable[];
  onNotify: (msg: string) => void;
}

export function GrpcWorkbenchView({ dict, envVariables, onNotify }: GrpcWorkbenchViewProps) {
  const [endpoint, setEndpoint] = useState("http://127.0.0.1:50051");
  const [protoSource, setProtoSource] = useState(STARTER_PROTO);
  const [schema, setSchema] = useState<ProtoSchema | null>(null);
  const [serviceName, setServiceName] = useState("");
  const [methodName, setMethodName] = useState("");
  const [metadata, setMetadata] = useState<KeyValueItem[]>([]);
  const [showMeta, setShowMeta] = useState(false);
  const [requestJson, setRequestJson] = useState('{\n  "name": "ApiForge",\n  "count": 1\n}');
  const [invoking, setInvoking] = useState(false);
  const [response, setResponse] = useState<GrpcInvokeResponse | null>(null);
  const [respTab, setRespTab] = useState<"json" | "trailers" | "hex">("json");

  const activeService = schema?.services.find((s) => s.name === serviceName) ?? null;

  const handleParse = async (src: string = protoSource) => {
    try {
      const parsed = await grpcParseProto(src);
      setSchema(parsed);
      const firstSvc = parsed.services[0];
      const firstMethod = firstSvc?.methods[0];
      setServiceName(firstSvc?.name ?? "");
      setMethodName(firstMethod?.name ?? "");
      if (firstMethod) setRequestJson(buildInputStub(parsed, firstMethod.inputType));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    void file.text().then((txt) => { setProtoSource(txt); void handleParse(txt); });
    e.target.value = "";
  };

  const handleInvoke = async () => {
    if (!endpoint.trim() || !serviceName || !methodName) return;
    setInvoking(true);
    try {
      const fullService = schema?.package ? `${schema.package}.${serviceName}` : serviceName;
      const res = await grpcInvokeUnary({
        endpoint: interpolateTemplate(endpoint.trim(), envVariables),
        protoSource, serviceName: fullService, methodName,
        requestJson: interpolateTemplate(requestJson, envVariables),
        metadata: metadata.map((m) => ({
          ...m, key: interpolateTemplate(m.key, envVariables), value: interpolateTemplate(m.value, envVariables),
        })),
        timeoutMs: 15000, verifyTls: true,
      });
      setResponse(res);
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setInvoking(false); }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder={tr(dict, "grpcEndpointPlaceholder", "https://127.0.0.1:50051")} className="h-9 flex-1 min-w-52 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500" />
          <select aria-label={tr(dict, "grpcServiceLabel", "Service")} value={serviceName} onChange={(e) => {
            const svc = schema?.services.find((s) => s.name === e.target.value);
            setServiceName(e.target.value);
            const m = svc?.methods[0];
            setMethodName(m?.name ?? "");
            if (schema && m) setRequestJson(buildInputStub(schema, m.inputType));
          }} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-200">
            <option value="">{tr(dict, "grpcServiceLabel", "Service")}</option>
            {(schema?.services ?? []).map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
          </select>
          <select aria-label={tr(dict, "grpcMethodLabel", "RPC Method")} value={methodName} onChange={(e) => {
            setMethodName(e.target.value);
            const m = activeService?.methods.find((item) => item.name === e.target.value);
            if (schema && m) setRequestJson(buildInputStub(schema, m.inputType));
          }} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-indigo-300">
            <option value="">{tr(dict, "grpcMethodLabel", "RPC Method")}</option>
            {(activeService?.methods ?? []).map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
          </select>
          <button type="button" onClick={() => setShowMeta((v) => !v)} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs text-slate-300 cursor-pointer">
            {tr(dict, "grpcMetadataLabel", "Metadata")} ({metadata.length})
          </button>
          <button type="button" disabled={invoking || !serviceName || !methodName} onClick={() => void handleInvoke()} className="h-9 px-4 rounded-lg bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            <Play className="w-3.5 h-3.5" /><span>{invoking ? tr(dict, "grpcInvoking", "Invoking...") : tr(dict, "grpcInvoke", "Invoke")}</span>
          </button>
        </div>
        {showMeta && (
          <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/60">
            <KeyValueEditor items={metadata} onChange={setMetadata} keyPlaceholder={dict.headerNamePlaceholder} valuePlaceholder={dict.valueLabel} addLabel={dict.addRow} removeLabel={dict.removeRow} />
          </div>
        )}
      </div>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="flex flex-col min-h-0 p-3 gap-2 overflow-y-auto">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300 inline-flex items-center gap-1.5"><FileCode2 className="w-3.5 h-3.5 text-indigo-400" />{tr(dict, "grpcProtoSchema", ".proto Schema")}</span>
            <div className="flex items-center gap-1.5">
              <label className="px-2 py-1 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-slate-100 inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3 h-3" /><span>{tr(dict, "grpcUploadProto", "Load .proto")}</span>
                <input type="file" accept=".proto,.txt" onChange={handleFileChange} className="hidden" />
              </label>
              <button type="button" onClick={() => void handleParse()} className="px-2.5 py-1 text-[11px] rounded bg-indigo-500/90 hover:bg-indigo-500 text-white font-medium cursor-pointer">{tr(dict, "grpcParseProto", "Parse")}</button>
            </div>
          </div>
          <textarea value={protoSource} onChange={(e) => setProtoSource(e.target.value)} rows={7} spellCheck={false} className="w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-y" />
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-300">{tr(dict, "grpcRequestJson", "Request JSON")}</span>
            <button type="button" onClick={() => { try { setRequestJson(JSON.stringify(JSON.parse(requestJson), null, 2)); } catch { onNotify(dict.jsonInvalid); } }} className="px-2 py-0.5 text-[11px] rounded border border-slate-700 text-slate-300 hover:text-slate-100 cursor-pointer">{dict.beautifyJson}</button>
          </div>
          <textarea value={requestJson} onChange={(e) => setRequestJson(e.target.value)} rows={6} spellCheck={false} className="flex-1 min-h-24 w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
        </div>

        <div className="flex flex-col min-h-0 p-3 gap-2">
          {!response ? (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-500 text-center px-6">{tr(dict, "grpcNoResponse", "Parse a .proto schema, choose an RPC method, and click Invoke.")}</div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-xs">
                  <span className={`px-2 py-0.5 rounded-full font-mono font-semibold border ${response.grpcStatus === 0 ? "bg-emerald-950 text-emerald-400 border-emerald-500/40" : "bg-rose-950 text-rose-400 border-rose-500/40"}`}>gRPC {response.grpcStatus} {response.grpcMessage}</span>
                  <span className="text-slate-400 font-mono">HTTP {response.httpStatus} · {response.durationMs}ms · {response.sizeBytes}B</span>
                </div>
                <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded border border-slate-800 text-[11px]">
                  {(["json", "trailers", "hex"] as const).map((tab) => (
                    <button key={tab} type="button" onClick={() => setRespTab(tab)} className={`px-2 py-0.5 rounded cursor-pointer ${respTab === tab ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>
                      {tab === "json" ? tr(dict, "grpcResponseTab", "Response") : tab === "trailers" ? tr(dict, "grpcTrailersTab", "Trailers") : dict.proxyHexView}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex-1 min-h-0 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3">
                {respTab === "json" && <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap">{response.responseJson}</pre>}
                {respTab === "hex" && <pre className="text-xs font-mono text-indigo-300 whitespace-pre-wrap break-all">{response.rawHex || "(empty)"}</pre>}
                {respTab === "trailers" && (
                  <div className="space-y-1 text-xs font-mono">
                    {response.responseHeaders.map((h, idx) => (
                      <div key={idx} className="flex gap-2 border-b border-slate-800/60 pb-1"><span className="text-indigo-400">{h.key}:</span><span className="text-slate-200 break-all">{h.value}</span></div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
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
  const activeIdRef = useRef<string | null>(null);

  useEffect(() => () => { if (activeIdRef.current) void socketDisconnect(activeIdRef.current).catch(() => undefined); }, []);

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

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
            {(["tcp", "tls", "udp"] as const).map((p) => (
              <button key={p} type="button" disabled={Boolean(sessionId) || connecting} onClick={() => setProtocol(p)} className={`px-2.5 py-1 text-xs font-mono uppercase rounded-md disabled:opacity-60 cursor-pointer ${protocol === p ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>{p}</button>
            ))}
          </div>
          <input value={host} onChange={(e) => setHost(e.target.value)} disabled={Boolean(sessionId) || connecting} placeholder={tr(dict, "socketHostPlaceholder", "Host (e.g. 127.0.0.1)")} className="h-9 flex-1 min-w-40 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60" />
          <input value={port} onChange={(e) => setPort(e.target.value)} disabled={Boolean(sessionId) || connecting} placeholder={tr(dict, "socketPortPlaceholder", "Port")} className="h-9 w-24 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-60" />
          {protocol === "tls" && <input value={tlsServerName} onChange={(e) => setTlsServerName(e.target.value)} disabled={Boolean(sessionId) || connecting} placeholder={tr(dict, "socketSniPlaceholder", "TLS Server Name (optional)")} className="h-9 w-48 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-200 outline-none focus:border-indigo-500 disabled:opacity-60" />}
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
