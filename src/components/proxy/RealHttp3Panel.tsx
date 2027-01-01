import { Check, Copy, Globe, Loader2, Send, ShieldCheck, ShieldOff } from "lucide-react";
import { useId, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { executeRealHttp3Request } from "../../services/v080Bridge";
import type { KeyValueItem } from "../../types/api";
import type { RealHttp3Response } from "../../types/v080";

export interface RealHttp3PanelProps {
  dict: I18nDict;
  defaultUrl?: string;
  onNotify?: (msg: string) => void;
}

const H3_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
const INP = "px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function parseHeaderLines(raw: string): KeyValueItem[] {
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

function formatBodyPreview(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return body;
    }
  }
  return body;
}

export function RealHttp3Panel({
  dict,
  defaultUrl = "https://cloudflare.com",
  onNotify,
}: RealHttp3PanelProps) {
  const uid = useId();
  const [method, setMethod] = useState<string>("GET");
  const [url, setUrl] = useState<string>(defaultUrl);
  const [verifyTls, setVerifyTls] = useState<boolean>(true);
  const [showExtra, setShowExtra] = useState<boolean>(false);
  const [headersRaw, setHeadersRaw] = useState<string>("");
  const [body, setBody] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [result, setResult] = useState<RealHttp3Response | null>(null);
  const [respTab, setRespTab] = useState<"body" | "headers">("body");
  const [copied, setCopied] = useState<boolean>(false);

  const supportsBody = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";

  const handleSend = async () => {
    if (busy || !url.trim()) return;
    setBusy(true);
    try {
      const headers = parseHeaderLines(headersRaw);
      const res = await executeRealHttp3Request({
        url: url.trim(),
        method,
        headers,
        body: supportsBody && body.trim() ? body : null,
        timeoutMs: 15000,
        verifyTls,
      });
      setResult(res);
      if (res.error && !res.ok) {
        onNotify?.(res.error);
      } else {
        onNotify?.(
          res.fallbackUsed
            ? `${res.status} (${tr(dict, "h3FallbackNotice", "Fallback")}: ${res.negotiatedProtocol})`
            : `${res.status} HTTP/3 (${res.durationMs} ms)`
        );
      }
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyBody = () => {
    if (!result?.body) return;
    void copyTextToClipboard(result.body).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
      onNotify?.(tr(dict, "copied", "Copied"));
    }).catch((err) => onNotify?.(extractErrorMessage(err)));
  };

  const isNativeH3 = Boolean(result && !result.fallbackUsed && result.negotiatedProtocol.toLowerCase().startsWith("h3"));
  const statusTone =
    !result || !result.ok
      ? "border-rose-500/40 bg-rose-950/70 text-rose-300"
      : result.status >= 200 && result.status < 300
        ? "border-emerald-500/40 bg-emerald-950/70 text-emerald-300"
        : "border-amber-500/40 bg-amber-950/70 text-amber-300";

  return (
    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Globe className="w-4 h-4 text-emerald-400" />
          <span>{tr(dict, "realHttp3Title", "HTTP/3 (QUIC) Request Client")}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={showExtra}
            onClick={() => setShowExtra((v) => !v)}
            className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-[11px] text-slate-300 hover:border-indigo-500/60 cursor-pointer"
          >
            {tr(dict, "h3HeadersBodyToggle", "Headers & Body")}
          </button>
          <label htmlFor={`${uid}-tls`} className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
            <input
              id={`${uid}-tls`}
              type="checkbox"
              checked={verifyTls}
              onChange={(e) => setVerifyTls(e.target.checked)}
              className="accent-indigo-500"
            />
            {verifyTls ? <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" /> : <ShieldOff className="w-3.5 h-3.5 text-amber-400" />}
            <span>{tr(dict, "verifyTls", "Verify TLS")}</span>
          </label>
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        <select
          aria-label={tr(dict, "httpMethodLabel", "HTTP Method")}
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          className={`${INP} w-24 font-mono font-bold text-indigo-300`}
        >
          {H3_METHODS.map((m) => (
            <option key={m} value={m} className="bg-slate-900">{m}</option>
          ))}
        </select>
        <input
          aria-label={tr(dict, "requestUrlLabel", "Target HTTPS URL")}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSend();
            }
          }}
          placeholder="https://cloudflare.com"
          className={`${INP} flex-1 min-w-44 font-mono`}
        />
        <button
          type="button"
          disabled={busy || !url.trim()}
          onClick={() => void handleSend()}
          className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          <span>{tr(dict, "send", "Send")}</span>
        </button>
      </div>

      {(showExtra || supportsBody) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[11px] text-slate-400">{tr(dict, "h3CustomHeaders", "Headers (Key: Value per line)")}</span>
            <textarea rows={2} value={headersRaw} onChange={(e) => setHeadersRaw(e.target.value)} placeholder="Accept: application/json" className={`${INP} w-full font-mono resize-y`} />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-slate-400">{tr(dict, "h3RequestBody", "Request Body (optional)")}</span>
            <textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder='{"hello":"http3"}' className={`${INP} w-full font-mono resize-y`} />
          </label>
        </div>
      )}

      {result && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/90 p-3 space-y-2.5" aria-live="polite">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap font-mono text-[10px]">
              <span className={`px-2 py-0.5 rounded border font-semibold ${isNativeH3 ? "border-emerald-500/50 bg-emerald-950/80 text-emerald-300" : "border-amber-500/50 bg-amber-950/80 text-amber-300"}`}>
                {isNativeH3 ? "h3" : `${result.negotiatedProtocol || "fallback"} (fallback)`}
              </span>
              <span className={`px-2 py-0.5 rounded border font-semibold ${statusTone}`}>
                {result.status} {result.statusText}
              </span>
              <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300">
                QUIC: {result.quicHandshakeMs != null ? `${result.quicHandshakeMs} ms` : "--"}
              </span>
              <span className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300">
                Total: {result.durationMs} ms · {result.sizeBytes} B
              </span>
              <span className="px-2 py-0.5 rounded border border-sky-500/40 bg-sky-950/60 text-sky-300">
                ALPN: {result.alpn || "--"}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <div className="flex items-center gap-0.5 bg-slate-900 p-0.5 rounded border border-slate-800 text-[11px]">
                <button type="button" onClick={() => setRespTab("body")} className={`px-2 py-0.5 rounded cursor-pointer ${respTab === "body" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                  {tr(dict, "body", "Body")}
                </button>
                <button type="button" onClick={() => setRespTab("headers")} className={`px-2 py-0.5 rounded cursor-pointer ${respTab === "headers" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                  {tr(dict, "tabHeaders", "Headers")} ({result.headers.length})
                </button>
              </div>
              <button type="button" disabled={!result.body} onClick={handleCopyBody} aria-label={tr(dict, "copy", "Copy response body")} className="p-1 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:text-indigo-300 disabled:opacity-40 cursor-pointer">
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {result.error && (
            <div className="px-2.5 py-1.5 rounded border border-amber-500/40 bg-amber-950/40 text-amber-200 font-mono text-[10px] break-all">
              {result.error}
            </div>
          )}

          {respTab === "body" ? (
            <pre className="p-2.5 rounded border border-slate-800 bg-slate-900 font-mono text-[11px] text-emerald-300 max-h-48 overflow-auto whitespace-pre-wrap break-all">
              {formatBodyPreview(result.body) || tr(dict, "emptyValue", "(empty)")}
            </pre>
          ) : (
            <div className="max-h-48 overflow-auto rounded border border-slate-800 bg-slate-900 p-2 font-mono text-[11px] space-y-1">
              {result.headers.length === 0 ? (
                <div className="text-slate-500 text-center py-2">{tr(dict, "emptyValue", "(empty)")}</div>
              ) : (
                result.headers.map((h, i) => (
                  <div key={`${h.key}-${i}`} className="flex gap-2 border-b border-slate-800/70 pb-1 last:border-b-0">
                    <span className="text-indigo-400 shrink-0">{h.key}:</span>
                    <span className="text-slate-200 break-all">{h.value}</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
