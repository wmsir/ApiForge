import { Check, Copy, Cpu, Loader2, Play, Shield } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { dubboInvoke, kafkaExecuteAction } from "../../services/v030Bridge";
import type { DubboInvokeRequest, DubboInvokeResponse, KafkaAction, KafkaActionResponse } from "../../types/v030";

const INPUT_CLS =
  "w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

const KAFKA_MODES: readonly { id: KafkaAction; labelKey: string; fallback: string }[] = [
  { id: "metadata", labelKey: "kafkaModeMetadata", fallback: "Metadata" },
  { id: "produce", labelKey: "kafkaModeProduce", fallback: "Produce" },
  { id: "consume", labelKey: "kafkaModeConsume", fallback: "Consume" },
];

function useCopyWithFeedback(dict: I18nDict, onNotify: (msg: string) => void) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  const copy = (text: string) => {
    if (!text) return;
    void copyTextToClipboard(text)
      .then(() => {
        setCopied(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopied(false), 1500);
        onNotify(dict.copied);
      })
      .catch((err) => onNotify(extractErrorMessage(err)));
  };
  return { copied, copy };
}

export interface DevToolsKafkaPanelProps {
  dict: I18nDict;
  host: string;
  port: number;
  onNotify: (msg: string) => void;
}

export function DevToolsKafkaPanel({ dict, host, port, onNotify }: DevToolsKafkaPanelProps) {
  const [action, setAction] = useState<KafkaAction>("metadata");
  const [useTls, setUseTls] = useState(false);
  const [verifyTls, setVerifyTls] = useState(true);
  const [topic, setTopic] = useState("sample-events");
  const [partition, setPartition] = useState(0);
  const [key, setKey] = useState("");
  const [payload, setPayload] = useState('{"event":"ping","source":"apiforge"}');
  const [offset, setOffset] = useState(-2);
  const [maxMessages, setMaxMessages] = useState(50);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<KafkaActionResponse | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const { copied, copy } = useCopyWithFeedback(dict, onNotify);

  const handleExecute = async () => {
    if (busy || !host.trim()) return;
    if ((action === "produce" || action === "consume") && !topic.trim()) return;
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await kafkaExecuteAction({
        host: host.trim(),
        port: Math.min(65535, Math.max(1, port || (useTls ? 9093 : 9092))),
        action,
        topic: topic.trim() || undefined,
        partition: Math.max(0, partition),
        key: action === "produce" ? key : undefined,
        payload: action === "produce" ? payload : undefined,
        offset: action === "consume" ? offset : undefined,
        maxMessages: action === "consume" ? Math.min(500, Math.max(1, maxMessages || 50)) : undefined,
        useTls,
        verifyTls,
      });
      setResult(res);
      if (!res.ok && res.error) setErrMsg(res.error);
      else if (res.summary) onNotify(res.summary);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const metadataJson = result
    ? JSON.stringify({ brokers: result.brokers ?? [], topics: result.topics ?? [], baseOffset: result.baseOffset ?? null }, null, 2)
    : "";
  const copyPayload = result ? (result.messages.length > 0 ? JSON.stringify(result.messages, null, 2) : metadataJson) : "";

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
          {KAFKA_MODES.map((m) => (
            <button key={m.id} type="button" onClick={() => setAction(m.id)} className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${action === m.id ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>
              {tr(dict, m.labelKey, m.fallback)}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input type="checkbox" checked={useTls} onChange={(e) => setUseTls(e.target.checked)} className="accent-indigo-500" />
            <Shield className="w-3.5 h-3.5 text-emerald-400" /><span>TLS</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input type="checkbox" checked={verifyTls} disabled={!useTls} onChange={(e) => setVerifyTls(e.target.checked)} className="accent-indigo-500 disabled:opacity-40" />
            <span>{dict.reqVerifyTls}</span>
          </label>
        </div>
      </div>

      {action === "produce" && (
        <div className="space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <label className="sm:col-span-6 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "kafkaTopic", "Topic")}</span><input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="orders.events" className={INPUT_CLS} /></label>
            <label className="sm:col-span-2 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "kafkaPartition", "Partition")}</span><input type="number" min={0} value={partition} onChange={(e) => setPartition(Number(e.target.value) || 0)} className={INPUT_CLS} /></label>
            <label className="sm:col-span-4 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "kafkaKeyOptional", "Key (optional)")}</span><input value={key} onChange={(e) => setKey(e.target.value)} placeholder="order-1001" className={INPUT_CLS} /></label>
          </div>
          <label className="block space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "kafkaPayload", "Payload")}</span><textarea rows={3} value={payload} onChange={(e) => setPayload(e.target.value)} className={`${INPUT_CLS} resize-y`} /></label>
        </div>
      )}

      {action === "consume" && (
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <label className="sm:col-span-5 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "kafkaTopic", "Topic")}</span><input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="orders.events" className={INPUT_CLS} /></label>
          <label className="sm:col-span-2 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "kafkaPartition", "Partition")}</span><input type="number" min={0} value={partition} onChange={(e) => setPartition(Number(e.target.value) || 0)} className={INPUT_CLS} /></label>
          <label className="sm:col-span-3 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "kafkaOffset", "Offset (-2 earliest / -1 latest)")}</span><input type="number" value={offset} onChange={(e) => setOffset(Number(e.target.value))} className={INPUT_CLS} /></label>
          <label className="sm:col-span-2 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "kafkaMaxMessages", "Max Msgs")}</span><input type="number" min={1} max={500} value={maxMessages} onChange={(e) => setMaxMessages(Number(e.target.value) || 50)} className={INPUT_CLS} /></label>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <button type="button" disabled={busy || !host.trim() || ((action === "produce" || action === "consume") && !topic.trim())} onClick={() => void handleExecute()} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "dbExecuteBtn", "Execute")}</span>
        </button>
        {result && (
          <div className="flex items-center gap-2 font-mono text-[11px] flex-wrap">
            <span className={`px-1.5 py-0.5 rounded border font-semibold ${result.ok ? "bg-emerald-950 text-emerald-400 border-emerald-500/40" : "bg-rose-950 text-rose-400 border-rose-500/40"}`}>{result.ok ? dict.passed : dict.failed}</span>
            <span className="text-slate-300 truncate max-w-60">{result.summary}</span>
            {result.baseOffset !== null && result.baseOffset !== undefined && <span className="px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-500/30">offset: {result.baseOffset}</span>}
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-indigo-300">{result.durationMs} ms</span>
          </div>
        )}
      </div>

      {errMsg && <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}

      {result && (
        <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
          <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-[11px]">
            <span className="font-semibold text-slate-300">
              {result.messages.length > 0 ? `${tr(dict, "kafkaMessages", "Messages")} (${result.messages.length})` : tr(dict, "kafkaResult", "Kafka Result")}
            </span>
            <button type="button" onClick={() => copy(copyPayload)} className="text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer">
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copied ? dict.copied : dict.copyCode}</span>
            </button>
          </div>
          {result.messages.length > 0 ? (
            <div className="overflow-auto max-h-56">
              <table className="w-full text-left border-collapse text-[11px] font-mono">
                <thead><tr className="bg-slate-900 border-b border-slate-800 text-indigo-300"><th className="px-2.5 py-1.5">Offset</th><th className="px-2.5 py-1.5">Key</th><th className="px-2.5 py-1.5">Value</th><th className="px-2.5 py-1.5 text-right">Size</th></tr></thead>
                <tbody>
                  {result.messages.map((m, idx) => (
                    <tr key={`${m.offset}-${idx}`} className="border-b border-slate-800/60 hover:bg-slate-900/60 text-slate-200">
                      <td className="px-2.5 py-1 text-indigo-300">{m.offset}</td>
                      <td className="px-2.5 py-1 text-slate-400 max-w-32 truncate">{m.key || "-"}</td>
                      <td className="px-2.5 py-1 text-emerald-300 max-w-80 truncate">{m.value}</td>
                      <td className="px-2.5 py-1 text-right text-slate-400">{m.sizeBytes} B</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <pre className="p-3 text-[11px] font-mono text-emerald-300 overflow-auto max-h-56 whitespace-pre-wrap break-all">{metadataJson}</pre>
          )}
        </div>
      )}
    </div>
  );
}

export interface DevToolsDubboPanelProps {
  dict: I18nDict;
  host: string;
  port: number;
  onNotify: (msg: string) => void;
}

export function DevToolsDubboPanel({ dict, host, port, onNotify }: DevToolsDubboPanelProps) {
  const [service, setService] = useState("com.example.UserService");
  const [version, setVersion] = useState("1.0.0");
  const [method, setMethod] = useState("getUser");
  const [paramTypes, setParamTypes] = useState("Ljava/lang/String;");
  const [argsJson, setArgsJson] = useState('["u-1001"]');
  const [attachmentsJson, setAttachmentsJson] = useState("{}");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DubboInvokeResponse | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const { copied, copy } = useCopyWithFeedback(dict, onNotify);

  const handleInvoke = async () => {
    if (busy || !host.trim() || !service.trim() || !method.trim()) return;
    setBusy(true);
    setErrMsg(null);
    const req: DubboInvokeRequest = {
      host: host.trim(),
      port: Math.min(65535, Math.max(1, port || 20880)),
      service: service.trim(),
      version: version.trim() || undefined,
      method: method.trim(),
      paramTypes: paramTypes.trim() || undefined,
      argsJson: argsJson.trim() || "[]",
      attachmentsJson: attachmentsJson.trim() || "{}",
    };
    try {
      const res = await dubboInvoke(req);
      setResult(res);
      if (!res.ok && res.error) setErrMsg(res.error);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const outputText = result ? result.rawText || JSON.stringify(result.result, null, 2) : "";

  return (
    <div className="space-y-3 text-xs">
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
        <label className="sm:col-span-6 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "dubboService", "Service Interface")}</span><input value={service} onChange={(e) => setService(e.target.value)} placeholder="com.example.UserService" className={INPUT_CLS} /></label>
        <label className="sm:col-span-2 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "dubboVersion", "Version")}</span><input value={version} onChange={(e) => setVersion(e.target.value)} placeholder="1.0.0" className={INPUT_CLS} /></label>
        <label className="sm:col-span-4 space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "dubboMethod", "Method")}</span><input value={method} onChange={(e) => setMethod(e.target.value)} placeholder="getUser" className={INPUT_CLS} /></label>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "dubboParamTypes", "Param Types")}</span><input value={paramTypes} onChange={(e) => setParamTypes(e.target.value)} placeholder="Ljava/lang/String;" className={INPUT_CLS} /></label>
        <label className="space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "dubboAttachments", "Attachments JSON (optional)")}</span><input value={attachmentsJson} onChange={(e) => setAttachmentsJson(e.target.value)} placeholder="{}" className={INPUT_CLS} /></label>
      </div>
      <label className="block space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "dubboArgsJson", "Args JSON")}</span><textarea rows={2} value={argsJson} onChange={(e) => setArgsJson(e.target.value)} placeholder='["u-1001"]' className={`${INPUT_CLS} resize-y`} /></label>

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <button type="button" disabled={busy || !host.trim() || !service.trim() || !method.trim()} onClick={() => void handleInvoke()} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}<span>{tr(dict, "grpcInvoke", "Invoke")}</span>
        </button>
        {result && (
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span className={`px-1.5 py-0.5 rounded border font-semibold ${result.ok ? "bg-emerald-950 text-emerald-400 border-emerald-500/40" : "bg-rose-950 text-rose-400 border-rose-500/40"}`}>{result.ok ? dict.passed : dict.failed} · {result.statusCode}</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-indigo-300">{result.durationMs} ms</span>
          </div>
        )}
      </div>

      {errMsg && <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}

      {result && (
        <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
          <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-[11px]">
            <span className="font-semibold text-slate-300">{tr(dict, "dubboResponse", "Dubbo Response")}</span>
            <button type="button" onClick={() => copy(outputText)} className="text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer">
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copied ? dict.copied : dict.copyCode}</span>
            </button>
          </div>
          <pre className="p-3 text-[11px] font-mono text-emerald-300 overflow-auto max-h-56 whitespace-pre-wrap break-all">{outputText || dict.emptyValue}</pre>
        </div>
      )}
    </div>
  );
}
