import { Check, Copy, Loader2, Radio, Send, Shield, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { mqttExecuteAction } from "../../services/v029Bridge";
import type { MqttActionResponse, MqttMessageItem } from "../../types/v029";

export interface DevToolsMqttTabProps {
  dict: I18nDict;
  onNotify: (msg: string) => void;
}

const INPUT_CLS =
  "w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

function formatTime(tsMs: number): string {
  try {
    return new Date(tsMs).toLocaleTimeString();
  } catch {
    return String(tsMs);
  }
}

export function DevToolsMqttTab({ dict, onNotify }: DevToolsMqttTabProps) {
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState(1883);
  const [useTls, setUseTls] = useState(false);
  const [clientId, setClientId] = useState("apiforge-mqtt");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [topic, setTopic] = useState("apiforge/demo");
  const [payload, setPayload] = useState('{"event":"ping","source":"apiforge"}');
  const [listenMs, setListenMs] = useState(3000);
  const [busyAction, setBusyAction] = useState<"publish" | "subscribe" | null>(null);
  const [lastResult, setLastResult] = useState<MqttActionResponse | null>(null);
  const [messages, setMessages] = useState<MqttMessageItem[]>([]);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleToggleTls = (checked: boolean) => {
    setUseTls(checked);
    if (checked && port === 1883) setPort(8883);
    else if (!checked && port === 8883) setPort(1883);
  };

  const runAction = async (action: "publish" | "subscribe") => {
    if (busyAction || !host.trim() || !topic.trim()) return;
    setBusyAction(action);
    setErrMsg(null);
    try {
      const res = await mqttExecuteAction({
        host: host.trim(),
        port: Math.min(65535, Math.max(1, port || (useTls ? 8883 : 1883))),
        useTls,
        clientId: clientId.trim() || undefined,
        username: username.trim() || undefined,
        password: password || undefined,
        action,
        topic: topic.trim(),
        payload: action === "publish" ? payload : undefined,
        listenMs: Math.min(15000, Math.max(200, listenMs || 3000)),
      });
      setLastResult(res);
      if (res.messages.length > 0) {
        setMessages((prev) => [...res.messages, ...prev].slice(0, 100));
      }
      if (!res.ok && res.error) setErrMsg(res.error);
      else onNotify(res.summary || (action === "publish" ? tr(dict, "mqttPublishedToast", "MQTT message published") : tr(dict, "mqttSubscribedToast", "MQTT listen completed")));
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyPayload = (idx: number, text: string) => {
    void copyTextToClipboard(text)
      .then(() => {
        setCopiedIdx(idx);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopiedIdx(null), 1500);
        onNotify(dict.copied);
      })
      .catch((err) => onNotify(extractErrorMessage(err)));
  };

  const disabled = busyAction !== null || !host.trim() || !topic.trim();

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Radio className="w-4 h-4 text-indigo-400" />
          <span>{tr(dict, "mqttTitle", "MQTT 3.1.1 Publish & Subscribe")}</span>
        </div>
        <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={useTls}
            onChange={(e) => handleToggleTls(e.target.checked)}
            className="accent-indigo-500 cursor-pointer"
          />
          <Shield className="w-3.5 h-3.5 text-emerald-400" />
          <span>{tr(dict, "mqttTlsToggle", "TLS (MQTTS)")}</span>
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
        <label className="sm:col-span-5 space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "dbHostLabel", "Host")}</span>
          <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="127.0.0.1" className={INPUT_CLS} />
        </label>
        <label className="sm:col-span-2 space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "dbPortLabel", "Port")}</span>
          <input type="number" min={1} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value) || 0)} className={INPUT_CLS} />
        </label>
        <label className="sm:col-span-5 space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "mqttClientIdLabel", "Client ID")}</span>
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="apiforge-mqtt" className={INPUT_CLS} />
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "proxyUpstreamUser", "Username (optional)")}</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder={dict.authUsername} className={INPUT_CLS} />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "proxyUpstreamPass", "Password (optional)")}</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={dict.authPassword} className={INPUT_CLS} />
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
        <label className="sm:col-span-9 space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "mqttTopicLabel", "Topic")}</span>
          <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="sensors/+/temperature" className={INPUT_CLS} />
        </label>
        <label className="sm:col-span-3 space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "mqttListenMsLabel", "Listen (ms)")}</span>
          <input type="number" min={200} max={15000} step={200} value={listenMs} onChange={(e) => setListenMs(Number(e.target.value) || 0)} className={INPUT_CLS} />
        </label>
      </div>

      <label className="block space-y-1">
        <span className="block text-[11px] text-slate-400">{tr(dict, "mqttPayloadLabel", "Publish Payload")}</span>
        <textarea
          rows={3}
          value={payload}
          onChange={(e) => setPayload(e.target.value)}
          placeholder='{"status":"ok"}'
          className={`${INPUT_CLS} resize-y`}
        />
      </label>

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={disabled}
            onClick={() => void runAction("publish")}
            className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {busyAction === "publish" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>{tr(dict, "mqttPublishBtn", "Publish")}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => void runAction("subscribe")}
            className="px-3.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-600 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {busyAction === "subscribe" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radio className="w-3.5 h-3.5" />}
            <span>{tr(dict, "mqttSubscribeBtn", "Subscribe")}</span>
          </button>
        </div>

        {lastResult && (
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span className={`px-1.5 py-0.5 rounded border font-semibold ${lastResult.ok ? "bg-emerald-950 text-emerald-400 border-emerald-500/40" : "bg-rose-950 text-rose-400 border-rose-500/40"}`}>
              {lastResult.ok ? dict.passed : dict.failed}
            </span>
            <span className="text-slate-300 truncate max-w-52">{lastResult.summary}</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-indigo-300">{lastResult.durationMs} ms</span>
          </div>
        )}
      </div>

      {errMsg && (
        <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">
          {errMsg}
        </div>
      )}

      <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
        <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-[11px]">
          <span className="font-semibold text-slate-300">
            {tr(dict, "mqttMessagesTitle", "Received Messages")} ({messages.length})
          </span>
          {messages.length > 0 && (
            <button type="button" onClick={() => setMessages([])} aria-label={tr(dict, "mqttClearMessages", "Clear messages")} className="text-slate-400 hover:text-rose-400 inline-flex items-center gap-1 cursor-pointer">
              <Trash2 className="w-3 h-3" /><span>{dict.clearFrames}</span>
            </button>
          )}
        </div>
        <div className="p-2.5 space-y-2 max-h-56 overflow-y-auto">
          {messages.length === 0 ? (
            <div className="py-5 text-center text-slate-500">
              {tr(dict, "mqttNoMessages", "Click Subscribe to listen on a topic and inspect incoming MQTT frames.")}
            </div>
          ) : (
            messages.map((msg, idx) => (
              <div key={`${msg.timestampMs}-${idx}`} className="rounded-md border border-slate-800 bg-slate-900/70 p-2 space-y-1">
                <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-500/30 truncate">{msg.topic}</span>
                  <div className="flex items-center gap-2 text-slate-400 shrink-0">
                    <span>{msg.sizeBytes} B</span>
                    <span>{formatTime(msg.timestampMs)}</span>
                    <button type="button" onClick={() => handleCopyPayload(idx, msg.payload)} aria-label={dict.copyValue} className="text-indigo-400 hover:text-indigo-300 cursor-pointer">
                      {copiedIdx === idx ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
                <pre className="text-[11px] font-mono text-emerald-300 whitespace-pre-wrap break-all">{msg.payload || dict.emptyValue}</pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
