import {
  FileCode2, Play, Radio, RefreshCw, Save, Send, Square, Trash2, Upload,
} from "lucide-react";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { grpcInvokeUnary, grpcParseProto } from "../../services/protocolBridge";
import { extractErrorMessage } from "../../services/tauriBridge";
import {
  deleteWorkspaceAsset, grpcInvokeStream, grpcReflectServices, listWorkspaceAssets, saveWorkspaceAsset,
} from "../../services/v028Bridge";
import {
  grpcStreamClose, grpcStreamHalfClose, grpcStreamOpen, grpcStreamSend,
} from "../../services/v029Bridge";
import type { EnvVariable, KeyValueItem } from "../../types/api";
import type { GrpcInvokeResponse, ProtoSchema } from "../../types/protocols";
import type { GrpcStreamFrame, SavedGrpcSpec } from "../../types/v028";
import { interpolateTemplate } from "../../utils/interpolation";
import { KeyValueEditor } from "../KeyValueEditor";
import { GrpcProControls } from "./GrpcProControls";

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
  const [protoImports, setProtoImports] = useState<Record<string, string>>({});
  const [schema, setSchema] = useState<ProtoSchema | null>(null);
  const [serviceName, setServiceName] = useState("");
  const [methodName, setMethodName] = useState("");
  const [metadata, setMetadata] = useState<KeyValueItem[]>([]);
  const [showMeta, setShowMeta] = useState(false);
  const [requestJson, setRequestJson] = useState('{\n  "name": "ApiForge",\n  "count": 1\n}');
  const [streamMode, setStreamMode] = useState(false);
  const [invoking, setInvoking] = useState(false);
  const [reflecting, setReflecting] = useState(false);
  const [response, setResponse] = useState<GrpcInvokeResponse | null>(null);
  const [streamFrames, setStreamFrames] = useState<GrpcStreamFrame[]>([]);
  const [respTab, setRespTab] = useState<"json" | "frames" | "trailers" | "hex">("json");
  const [savedList, setSavedList] = useState<SavedGrpcSpec[]>([]);
  const [activeSavedId, setActiveSavedId] = useState("");
  const [bidiSessionId, setBidiSessionId] = useState<string | null>(null);
  const [bidiHalfClosed, setBidiHalfClosed] = useState(false);
  const bidiRef = useRef<string | null>(null);

  useEffect(() => {
    void listWorkspaceAssets<SavedGrpcSpec>("grpc").then(setSavedList).catch(() => undefined);
    return () => { if (bidiRef.current) void grpcStreamClose(bidiRef.current); };
  }, []);

  const activeService = schema?.services.find((s) => s.name === serviceName) ?? null;

  const applyParsedSchema = (parsed: ProtoSchema) => {
    setSchema(parsed);
    const firstSvc = parsed.services[0];
    const firstMethod = firstSvc?.methods[0];
    setServiceName(firstSvc?.name ?? "");
    setMethodName(firstMethod?.name ?? "");
    if (firstMethod) {
      setStreamMode(Boolean(firstMethod.serverStreaming || firstMethod.clientStreaming));
      setRequestJson(buildInputStub(parsed, firstMethod.inputType));
    }
  };

  const handleParse = async (src: string = protoSource) => {
    try { applyParsedSchema(await grpcParseProto(src)); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleReflect = async () => {
    if (!endpoint.trim() || reflecting) return;
    setReflecting(true);
    try {
      const parsed = await grpcReflectServices({
        endpoint: interpolateTemplate(endpoint.trim(), envVariables),
        metadata: metadata.map((m) => ({ ...m, key: interpolateTemplate(m.key, envVariables), value: interpolateTemplate(m.value, envVariables) })),
        timeoutMs: 15000, verifyTls: true,
      });
      applyParsedSchema(parsed);
      onNotify(tr(dict, "grpcReflectOk", "Reflected gRPC services from server"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setReflecting(false); }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    void Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))).then((loaded) => {
      const primary = loaded[0]!;
      const nextImports: Record<string, string> = { ...protoImports };
      for (const extra of loaded.slice(1)) nextImports[extra.name] = extra.text;
      setProtoImports(nextImports);
      setProtoSource(primary.text);
      void handleParse(primary.text);
    });
    e.target.value = "";
  };

  const handleInvoke = async () => {
    if (!endpoint.trim() || !serviceName || !methodName) return;
    setInvoking(true);
    setStreamFrames([]);
    try {
      const fullService = schema?.package ? `${schema.package}.${serviceName}` : serviceName;
      const resolvedMeta = metadata.map((m) => ({
        ...m, key: interpolateTemplate(m.key, envVariables), value: interpolateTemplate(m.value, envVariables),
      }));
      const resolvedJson = interpolateTemplate(requestJson, envVariables);
      if (streamMode) {
        let msgs: string[] = [resolvedJson];
        try {
          const parsed: unknown = JSON.parse(resolvedJson);
          if (Array.isArray(parsed)) msgs = parsed.map((item) => JSON.stringify(item));
        } catch { /* send as single payload */ }
        const res = await grpcInvokeStream(
          { endpoint: interpolateTemplate(endpoint.trim(), envVariables), protoSource, protoImports, serviceName: fullService, methodName, messagesJson: msgs, metadata: resolvedMeta, timeoutMs: 30000, verifyTls: true },
          (frame) => setStreamFrames((prev) => [...prev, frame])
        );
        setResponse(res);
      } else {
        const res = await grpcInvokeUnary({
          endpoint: interpolateTemplate(endpoint.trim(), envVariables),
          protoSource, serviceName: fullService, methodName, requestJson: resolvedJson,
          metadata: resolvedMeta, timeoutMs: 15000, verifyTls: true,
        });
        setResponse(res);
      }
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setInvoking(false); }
  };

  const handleBidiOpen = async () => {
    if (!endpoint.trim() || !serviceName || !methodName || bidiSessionId) return;
    setStreamFrames([]); setRespTab("frames");
    try {
      const fullService = schema?.package ? `${schema.package}.${serviceName}` : serviceName;
      const resolvedMeta = metadata.map((m) => ({ ...m, key: interpolateTemplate(m.key, envVariables), value: interpolateTemplate(m.value, envVariables) }));
      const sid = await grpcStreamOpen(
        { endpoint: interpolateTemplate(endpoint.trim(), envVariables), protoSource, protoImports, serviceName: fullService, methodName, metadata: resolvedMeta, verifyTls: true },
        (frame) => setStreamFrames((prev) => [...prev, frame])
      );
      bidiRef.current = sid; setBidiSessionId(sid); setBidiHalfClosed(false);
      onNotify(tr(dict, "grpcBidiOpened", "Bidirectional gRPC stream opened"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };
  const handleBidiSend = async () => {
    if (!bidiSessionId) return;
    try { await grpcStreamSend({ sessionId: bidiSessionId, messageJson: interpolateTemplate(requestJson, envVariables) }); onNotify(tr(dict, "grpcBidiSent", "Message pushed to gRPC stream")); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };
  const handleBidiHalfClose = async () => {
    if (!bidiSessionId) return;
    try { await grpcStreamHalfClose(bidiSessionId); setBidiHalfClosed(true); } catch (err) { onNotify(extractErrorMessage(err)); }
  };
  const handleBidiClose = async () => {
    if (!bidiSessionId) return;
    const sid = bidiSessionId; bidiRef.current = null; setBidiSessionId(null); setBidiHalfClosed(false);
    await grpcStreamClose(sid).catch(() => undefined);
  };

  const handleSavePreset = async () => {
    const id = activeSavedId || `grpc-${Date.now().toString(36)}`;
    const spec: SavedGrpcSpec = {
      id, name: serviceName && methodName ? `${serviceName}.${methodName}` : endpoint,
      endpoint, protoSource, protoImports, serviceName, methodName, requestJson, metadata, updatedAt: Date.now(),
    };
    try {
      await saveWorkspaceAsset("grpc", id, spec);
      setActiveSavedId(id);
      setSavedList((prev) => [spec, ...prev.filter((x) => x.id !== id)]);
      onNotify(tr(dict, "grpcPresetSaved", "Saved gRPC spec to workspace YAML"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleLoadPreset = (id: string) => {
    setActiveSavedId(id);
    const found = savedList.find((x) => x.id === id);
    if (!found) return;
    setEndpoint(found.endpoint); setProtoSource(found.protoSource); setProtoImports(found.protoImports ?? {});
    setServiceName(found.serviceName); setMethodName(found.methodName); setRequestJson(found.requestJson); setMetadata(found.metadata ?? []);
    if (found.protoSource.trim()) void grpcParseProto(found.protoSource).then(setSchema).catch(() => undefined);
  };

  const handleDeletePreset = async () => {
    if (!activeSavedId) return;
    try {
      await deleteWorkspaceAsset("grpc", activeSavedId);
      setSavedList((prev) => prev.filter((x) => x.id !== activeSavedId));
      setActiveSavedId("");
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <select aria-label={tr(dict, "grpcSavedPresets", "Saved gRPC")} value={activeSavedId} onChange={(e) => handleLoadPreset(e.target.value)} className="h-9 max-w-44 px-2 rounded-lg border border-slate-700 bg-slate-950 text-xs text-slate-200">
            <option value="">{tr(dict, "grpcSavedPresets", "Saved gRPC")} ({savedList.length})</option>
            {savedList.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder={tr(dict, "grpcEndpointPlaceholder", "https://127.0.0.1:50051")} className="h-9 flex-1 min-w-48 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500" />
          <button type="button" disabled={reflecting} onClick={() => void handleReflect()} className="h-9 px-2.5 rounded-lg border border-indigo-500/40 bg-indigo-950/50 text-xs text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-1 cursor-pointer">
            <RefreshCw className={`w-3.5 h-3.5 ${reflecting ? "animate-spin" : ""}`} /><span>{tr(dict, "grpcReflectBtn", "Reflect")}</span>
          </button>
          <select aria-label={tr(dict, "grpcServiceLabel", "Service")} value={serviceName} onChange={(e) => {
            const svc = schema?.services.find((s) => s.name === e.target.value);
            setServiceName(e.target.value);
            const m = svc?.methods[0];
            setMethodName(m?.name ?? "");
            if (schema && m) { setStreamMode(Boolean(m.serverStreaming || m.clientStreaming)); setRequestJson(buildInputStub(schema, m.inputType)); }
          }} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-200">
            <option value="">{tr(dict, "grpcServiceLabel", "Service")}</option>
            {(schema?.services ?? []).map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
          </select>
          <select aria-label={tr(dict, "grpcMethodLabel", "RPC Method")} value={methodName} onChange={(e) => {
            setMethodName(e.target.value);
            const m = activeService?.methods.find((item) => item.name === e.target.value);
            if (schema && m) { setStreamMode(Boolean(m.serverStreaming || m.clientStreaming)); setRequestJson(buildInputStub(schema, m.inputType)); }
          }} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-indigo-300">
            <option value="">{tr(dict, "grpcMethodLabel", "RPC Method")}</option>
            {(activeService?.methods ?? []).map((m) => <option key={m.name} value={m.name}>{m.name}{m.serverStreaming || m.clientStreaming ? " (stream)" : ""}</option>)}
          </select>
          <button type="button" onClick={() => setStreamMode((v) => !v)} className={`h-9 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1 cursor-pointer ${streamMode ? "border-emerald-500/50 bg-emerald-950/60 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-400"}`}>
            <Radio className="w-3.5 h-3.5" /><span>{tr(dict, "grpcStreamMode", "Stream")}</span>
          </button>
          <button type="button" onClick={() => setShowMeta((v) => !v)} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs text-slate-300 cursor-pointer">
            {tr(dict, "grpcMetadataLabel", "Metadata")} ({metadata.length})
          </button>
          <button type="button" onClick={() => void handleSavePreset()} className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer" title={dict.saveChanges}><Save className="w-3.5 h-3.5 text-indigo-400" /></button>
          {activeSavedId && <button type="button" onClick={() => void handleDeletePreset()} className="h-9 px-2 rounded-lg border border-slate-700 bg-slate-950 text-slate-400 hover:text-rose-400 cursor-pointer" aria-label={dict.deleteRequest}><Trash2 className="w-3.5 h-3.5" /></button>}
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
            <span className="text-xs font-medium text-slate-300 inline-flex items-center gap-1.5"><FileCode2 className="w-3.5 h-3.5 text-indigo-400" />{tr(dict, "grpcProtoSchema", ".proto Schema")}{Object.keys(protoImports).length > 0 && <span className="text-[10px] font-mono text-indigo-400">+{Object.keys(protoImports).length} imports</span>}</span>
            <div className="flex items-center gap-1.5">
              <label className="px-2 py-1 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-slate-100 inline-flex items-center gap-1 cursor-pointer">
                <Upload className="w-3 h-3" /><span>{tr(dict, "grpcUploadProto", "Load .proto")}</span>
                <input type="file" multiple accept=".proto,.txt" onChange={handleFileChange} className="hidden" />
              </label>
              <button type="button" onClick={() => void handleParse()} className="px-2.5 py-1 text-[11px] rounded bg-indigo-500/90 hover:bg-indigo-500 text-white font-medium cursor-pointer">{tr(dict, "grpcParseProto", "Parse")}</button>
            </div>
          </div>
          <textarea value={protoSource} onChange={(e) => setProtoSource(e.target.value)} rows={7} spellCheck={false} className="w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-y" />
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-medium text-slate-300">{tr(dict, "grpcRequestJson", "Request JSON")}</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {!bidiSessionId ? (
                <button type="button" disabled={!serviceName || !methodName} onClick={() => void handleBidiOpen()} className="px-2 py-0.5 text-[11px] rounded border border-emerald-500/40 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-600 hover:text-white disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                  <Radio className="w-3 h-3" /><span>{tr(dict, "grpcBidiOpen", "Open Bidi")}</span>
                </button>
              ) : (
                <>
                  <button type="button" disabled={bidiHalfClosed} onClick={() => void handleBidiSend()} className="px-2 py-0.5 text-[11px] rounded bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white inline-flex items-center gap-1 cursor-pointer"><Send className="w-3 h-3" /><span>{tr(dict, "grpcBidiSend", "Push Msg")}</span></button>
                  <button type="button" disabled={bidiHalfClosed} onClick={() => void handleBidiHalfClose()} className="px-2 py-0.5 text-[11px] rounded border border-amber-500/40 bg-amber-950/60 text-amber-300 disabled:opacity-40 cursor-pointer">{tr(dict, "grpcBidiHalfClose", "Half-Close")}</button>
                  <button type="button" onClick={() => void handleBidiClose()} className="px-2 py-0.5 text-[11px] rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 inline-flex items-center gap-1 cursor-pointer"><Square className="w-3 h-3" /><span>{tr(dict, "grpcBidiClose", "Close")}</span></button>
                </>
              )}
              <button type="button" onClick={() => { try { setRequestJson(JSON.stringify(JSON.parse(requestJson), null, 2)); } catch { onNotify(dict.jsonInvalid); } }} className="px-2 py-0.5 text-[11px] rounded border border-slate-700 text-slate-300 hover:text-slate-100 cursor-pointer">{dict.beautifyJson}</button>
            </div>
          </div>
          <textarea value={requestJson} onChange={(e) => setRequestJson(e.target.value)} rows={6} spellCheck={false} className="flex-1 min-h-24 w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
          <GrpcProControls dict={dict} metadataText={metadata.map((m) => `${m.key}: ${m.value}`).join("\n")} onApplyMetadata={(txt) => setMetadata(txt.split(/\r?\n/).filter((l) => l.includes(":")).map((l) => { const [k, ...v] = l.split(":"); return { key: (k ?? "").trim(), value: v.join(":").trim(), enabled: true }; }))} onRefreshReflection={() => void handleReflect()} onSendTick={() => void handleBidiSend()} connected={Boolean(bidiSessionId && !bidiHalfClosed)} onNotify={onNotify} />
        </div>

        <div className="flex flex-col min-h-0 p-3 gap-2">
          {!response && streamFrames.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-500 text-center px-6">{tr(dict, "grpcNoResponse", "Parse a .proto schema, choose an RPC method, and click Invoke.")}</div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                {response && (
                  <div className="flex items-center gap-2 text-xs">
                    <span className={`px-2 py-0.5 rounded-full font-mono font-semibold border ${response.grpcStatus === 0 ? "bg-emerald-950 text-emerald-400 border-emerald-500/40" : "bg-rose-950 text-rose-400 border-rose-500/40"}`}>gRPC {response.grpcStatus} {response.grpcMessage}</span>
                    <span className="text-slate-400 font-mono">HTTP {response.httpStatus} · {response.durationMs}ms · {response.sizeBytes}B</span>
                  </div>
                )}
                <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded border border-slate-800 text-[11px]">
                  {(["json", "frames", "trailers", "hex"] as const).map((tab) => (
                    <button key={tab} type="button" onClick={() => setRespTab(tab)} className={`px-2 py-0.5 rounded cursor-pointer ${respTab === tab ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>
                      {tab === "json" ? tr(dict, "grpcResponseTab", "Response") : tab === "frames" ? `Frames (${streamFrames.length})` : tab === "trailers" ? tr(dict, "grpcTrailersTab", "Trailers") : dict.proxyHexView}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex-1 min-h-0 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3">
                {respTab === "json" && <pre className="text-xs font-mono text-slate-200 whitespace-pre-wrap">{response?.responseJson ?? ""}</pre>}
                {respTab === "frames" && (
                  <div className="space-y-2 text-xs font-mono">
                    {streamFrames.map((f) => (
                      <div key={f.index} className="p-2 rounded border border-slate-800 bg-slate-900/70">
                        <div className="text-[10px] text-indigo-400 mb-1">#{f.index + 1} · {f.sizeBytes} B</div>
                        <pre className="text-slate-200 whitespace-pre-wrap">{f.payloadJson}</pre>
                      </div>
                    ))}
                  </div>
                )}
                {respTab === "hex" && <pre className="text-xs font-mono text-indigo-300 whitespace-pre-wrap break-all">{response?.rawHex || "(empty)"}</pre>}
                {respTab === "trailers" && (
                  <div className="space-y-1 text-xs font-mono">
                    {(response?.responseHeaders ?? []).map((h, idx) => (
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
