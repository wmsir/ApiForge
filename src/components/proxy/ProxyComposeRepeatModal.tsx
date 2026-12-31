import { Activity, Check, Copy, Loader2, Play, Repeat, Send, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { executeProxyCompose, executeProxyRepeatAdvanced } from "../../services/v070Bridge";
import type { KeyValueItem, ProxyTrafficEntry } from "../../types/api";
import type { ProxyComposeRequest, ProxyRepeatSummary, ProxyReplayResult } from "../../types/v070";
import { formatBytes, formatMs, statusBadgeClass } from "../../utils/format";
import { WaterfallTimingBar } from "./ProxyWaterfallAndFocusBar";

export interface ProxyComposeRepeatModalProps {
  open: boolean;
  entry: ProxyTrafficEntry | null;
  initialTab?: "compose" | "repeat";
  dict: I18nDict;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
const INP = "px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function headersToText(headers: KeyValueItem[]): string {
  return headers.filter((h) => h.enabled !== false && h.key.trim()).map((h) => `${h.key}: ${h.value}`).join("\n");
}

function textToHeaders(raw: string): KeyValueItem[] {
  const out: KeyValueItem[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key) out.push({ key, value, enabled: true });
  }
  return out;
}

function statusBarColor(codeStr: string): string {
  const code = Number(codeStr);
  if (code >= 200 && code < 300) return "bg-emerald-500";
  if (code >= 300 && code < 400) return "bg-sky-500";
  if (code >= 400 && code < 500) return "bg-amber-500";
  return "bg-rose-500";
}

export function ProxyComposeRepeatModal({
  open,
  entry,
  initialTab = "compose",
  dict,
  onClose,
  onNotify,
}: ProxyComposeRepeatModalProps) {
  const titleId = useId();
  const [tab, setTab] = useState<"compose" | "repeat">(initialTab);
  const [method, setMethod] = useState("GET");
  const [url, setUrl] = useState("");
  const [headersText, setHeadersText] = useState("");
  const [body, setBody] = useState("");
  const [verifyTls, setVerifyTls] = useState(true);
  const [respTab, setRespTab] = useState<"body" | "headers">("body");
  const [count, setCount] = useState(20);
  const [concurrency, setConcurrency] = useState(4);
  const [delayMs, setDelayMs] = useState(0);
  const [busy, setBusy] = useState<"compose" | "repeat" | null>(null);
  const [replayRes, setReplayRes] = useState<ProxyReplayResult | null>(null);
  const [repeatRes, setRepeatRes] = useState<ProxyRepeatSummary | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setReplayRes(null);
    setRepeatRes(null);
    setErrMsg(null);
    if (entry) {
      setMethod((entry.method || "GET").toUpperCase());
      setUrl(entry.url || "");
      setHeadersText(headersToText(entry.requestHeaders || []));
      setBody(entry.requestBodyPreview || "");
    }
  }, [open, entry, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const buildRequest = (): ProxyComposeRequest => ({
    method: method.trim().toUpperCase() || "GET",
    url: url.trim(),
    headers: textToHeaders(headersText),
    body: body || undefined,
    timeoutMs: 15000,
    verifyTls,
  });

  const handleReplay = async () => {
    if (!url.trim() || busy) return;
    setBusy("compose");
    setErrMsg(null);
    try {
      const res = await executeProxyCompose(buildRequest());
      setReplayRes(res);
      if (!res.ok && res.error) setErrMsg(res.error);
      onNotify?.(res.ok ? `Replayed ${method} (${res.status})` : res.error || "Replay failed");
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRepeat = async () => {
    if (!url.trim() || busy) return;
    setBusy("repeat");
    setErrMsg(null);
    try {
      const res = await executeProxyRepeatAdvanced({
        request: buildRequest(),
        count: Math.max(1, Math.min(200, Math.floor(count) || 1)),
        concurrency: Math.max(1, Math.min(32, Math.floor(concurrency) || 1)),
        delayMs: Math.max(0, Math.floor(delayMs) || 0),
      });
      setRepeatRes(res);
      if (!res.ok && res.error) setErrMsg(res.error);
      onNotify?.(`Repeat completed: ${res.succeeded}/${res.total} ok (p95 ${formatMs(res.p95Ms)})`);
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const statusEntries = useMemo(() => {
    if (!repeatRes) return [];
    return Object.entries(repeatRes.statusCounts).sort((a, b) => Number(a[0]) - Number(b[0]));
  }, [repeatRes]);

  const handleCopyBody = async () => {
    if (!replayRes) return;
    try {
      await copyTextToClipboard(replayRes.body);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* ignore */ }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-3xl max-h-[88vh] rounded-xl border border-slate-700 bg-slate-900 shadow-2xl flex flex-col text-xs overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Send className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">
              {tr(dict, "proxyComposeRepeatTitle", "Compose & Repeat Advanced")}
            </h3>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setTab("compose")}
              className={`px-2.5 py-1 rounded-md border font-medium inline-flex items-center gap-1 cursor-pointer ${
                tab === "compose" ? "border-indigo-500 bg-indigo-950/70 text-indigo-200" : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
              }`}
            >
              <Send className="w-3 h-3" /><span>{tr(dict, "proxyComposeTab", "Compose & Replay")}</span>
            </button>
            <button
              type="button"
              onClick={() => setTab("repeat")}
              className={`px-2.5 py-1 rounded-md border font-medium inline-flex items-center gap-1 cursor-pointer ${
                tab === "repeat" ? "border-indigo-500 bg-indigo-950/70 text-indigo-200" : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
              }`}
            >
              <Repeat className="w-3 h-3" /><span>{tr(dict, "proxyRepeatAdvTab", "Repeat Advanced")}</span>
            </button>
            <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          <div className="flex items-center gap-2">
            <select value={method} onChange={(e) => setMethod(e.target.value)} className={`${INP} font-mono font-bold w-28 shrink-0`}>
              {METHODS.map((m) => <option key={m} value={m} className="bg-slate-900">{m}</option>)}
            </select>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/v1/resource" className={`${INP} flex-1 font-mono`} />
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-400 shrink-0 cursor-pointer">
              <input type="checkbox" checked={verifyTls} onChange={(e) => setVerifyTls(e.target.checked)} className="accent-indigo-500" />
              <span>TLS</span>
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <label className="space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "headers", "Headers")} (Key: Value)</span>
              <textarea value={headersText} onChange={(e) => setHeadersText(e.target.value)} rows={5} className={`${INP} w-full font-mono resize-y`} />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "body", "Request Body")}</span>
              <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} className={`${INP} w-full font-mono resize-y`} />
            </label>
          </div>

          {tab === "compose" ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <button type="button" disabled={busy !== null || !url.trim()} onClick={() => void handleReplay()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                  {busy === "compose" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{tr(dict, "proxySendReplay", "Send Replay")}</span>
                </button>
                {replayRes && (
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span className={`px-1.5 py-0.5 rounded border font-bold ${statusBadgeClass(replayRes.status)}`}>{replayRes.status}</span>
                    <span className="text-slate-300">{formatMs(replayRes.durationMs)}</span>
                    <span className="text-slate-400">{formatBytes(replayRes.sizeBytes)}</span>
                  </div>
                )}
              </div>

              {replayRes && (
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2">
                  {replayRes.waterfall && <WaterfallTimingBar durationMs={replayRes.durationMs} timing={replayRes.waterfall} />}
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                    <div className="flex items-center gap-1.5">
                      <button type="button" onClick={() => setRespTab("body")} className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${respTab === "body" ? "bg-indigo-950 text-indigo-200" : "text-slate-400 hover:text-slate-200"}`}>
                        {tr(dict, "responseBody", "Body")}
                      </button>
                      <button type="button" onClick={() => setRespTab("headers")} className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${respTab === "headers" ? "bg-indigo-950 text-indigo-200" : "text-slate-400 hover:text-slate-200"}`}>
                        {tr(dict, "headers", "Headers")} ({replayRes.headers.length})
                      </button>
                    </div>
                    <button type="button" onClick={() => void handleCopyBody()} className="px-2 py-0.5 rounded border border-slate-700 text-slate-300 hover:border-indigo-500 inline-flex items-center gap-1 text-[10px] cursor-pointer">
                      {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                      <span>{copied ? tr(dict, "copied", "Copied") : tr(dict, "copy", "Copy")}</span>
                    </button>
                  </div>
                  {respTab === "body" ? (
                    <pre className="max-h-52 overflow-auto font-mono text-[11px] text-slate-200 whitespace-pre-wrap break-all">{replayRes.body || "(empty body)"}</pre>
                  ) : (
                    <div className="max-h-52 overflow-auto divide-y divide-slate-800/60 font-mono text-[11px]">
                      {replayRes.headers.map((h, i) => (
                        <div key={`${h.key}-${i}`} className="py-1 flex gap-2"><span className="text-indigo-300 shrink-0">{h.key}:</span><span className="text-slate-300 break-all">{h.value}</span></div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2.5 items-end">
                <label className="space-y-1">
                  <span className="block text-[11px] text-slate-400">{tr(dict, "proxyRepeatCount", "Count (1-200)")}</span>
                  <input type="number" min={1} max={200} value={count} onChange={(e) => setCount(Number(e.target.value))} className={`${INP} w-full font-mono`} />
                </label>
                <label className="space-y-1">
                  <span className="block text-[11px] text-slate-400">{tr(dict, "proxyRepeatConcurrency", "Concurrency (1-32)")}</span>
                  <input type="number" min={1} max={32} value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))} className={`${INP} w-full font-mono`} />
                </label>
                <label className="space-y-1">
                  <span className="block text-[11px] text-slate-400">{tr(dict, "proxyRepeatDelayMs", "Delay (ms)")}</span>
                  <input type="number" min={0} max={60000} value={delayMs} onChange={(e) => setDelayMs(Number(e.target.value))} className={`${INP} w-full font-mono`} />
                </label>
              </div>
              <button type="button" disabled={busy !== null || !url.trim()} onClick={() => void handleRepeat()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                {busy === "repeat" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
                <span>{tr(dict, "proxyRunRepeat", "Run Concurrent Repeat")}</span>
              </button>

              {repeatRes && (
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-3">
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 font-mono">
                    {[
                      ["MIN", formatMs(repeatRes.minMs), "text-slate-200"],
                      ["P50", formatMs(repeatRes.p50Ms), "text-emerald-300"],
                      ["P95", formatMs(repeatRes.p95Ms), "text-amber-300"],
                      ["P99", formatMs(repeatRes.p99Ms), "text-orange-300"],
                      ["MAX", formatMs(repeatRes.maxMs), "text-rose-300"],
                      ["ERRORS", String(repeatRes.errorCount), repeatRes.errorCount > 0 ? "text-rose-400" : "text-emerald-400"],
                    ].map(([label, val, cls]) => (
                      <div key={label} className="p-2 rounded border border-slate-800 bg-slate-900/70">
                        <div className="text-[10px] text-slate-500">{label}</div>
                        <div className={`text-xs font-bold ${cls}`}>{val}</div>
                      </div>
                    ))}
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-slate-400 font-medium">
                      {tr(dict, "proxyStatusDistribution", "Status Distribution")} ({repeatRes.succeeded}/{repeatRes.total})
                    </div>
                    {statusEntries.map(([code, cnt]) => {
                      const pct = repeatRes.total > 0 ? Math.round((cnt / repeatRes.total) * 100) : 0;
                      return (
                        <div key={code} className="flex items-center gap-2 font-mono text-[11px]">
                          <span className="w-10 text-slate-300 shrink-0">{code}</span>
                          <div className="flex-1 h-2 rounded-full bg-slate-800 overflow-hidden">
                            <div className={`h-full rounded-full ${statusBarColor(code)}`} style={{ width: `${Math.max(2, pct)}%` }} />
                          </div>
                          <span className="w-16 text-right text-slate-400 shrink-0">{cnt} ({pct}%)</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {errMsg && <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}
        </div>
      </div>
    </div>
  );
}
