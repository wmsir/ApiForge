import {
  AlertTriangle, Check, CheckCircle2, Cookie, Copy, Cpu, FileCode2, Layers, Loader2, Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { decodeCapturedGrpcBody, syncCookiesFromProxyTraffic } from "../../services/v090Bridge";
import type { KeyValueItem, ProxyTrafficEntry } from "../../types/api";
import type { GrpcCaptureDecodeResult, ProxyCookieSyncResult } from "../../types/v090";

export interface ProxyGrpcDecodeCardProps {
  dict: I18nDict;
  entry: ProxyTrafficEntry;
  allEntries?: ProxyTrafficEntry[];
  onNotify?: (msg: string) => void;
}

const INP = "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function findHeader(headers: KeyValueItem[], name: string): string {
  const low = name.toLowerCase();
  return headers.find((h) => h.enabled !== false && h.key.trim().toLowerCase() === low)?.value.trim() ?? "";
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i] ?? 0);
  return btoa(bin);
}

function payloadToBase64(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const hexStripped = trimmed.replace(/0x/gi, "").replace(/[\s:,-]/g, "");
  if (hexStripped.length >= 2 && hexStripped.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(hexStripped)) {
    const out = new Uint8Array(hexStripped.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hexStripped.slice(i * 2, i * 2 + 2), 16);
    return bytesToBase64(out);
  }
  const b64Clean = trimmed.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (b64Clean.length >= 4 && /^[A-Za-z0-9+/]+={0,2}$/.test(b64Clean)) {
    const padded = b64Clean + "=".repeat((4 - (b64Clean.length % 4)) % 4);
    try { atob(padded); return padded; } catch { /* fall through */ }
  }
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) > 255) return bytesToBase64(new TextEncoder().encode(raw));
  }
  const rawBytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) rawBytes[i] = raw.charCodeAt(i) & 0xff;
  return bytesToBase64(rawBytes);
}

function countEntryCookieHeaders(entry: ProxyTrafficEntry): number {
  let count = 0;
  for (const h of entry.responseHeaders ?? []) {
    if (h.enabled !== false && h.key.trim().toLowerCase() === "set-cookie") count += 1;
  }
  for (const h of entry.requestHeaders ?? []) {
    if (h.enabled !== false && h.key.trim().toLowerCase() === "cookie") count += 1;
  }
  return count;
}

export function ProxyGrpcDecodeCard({ dict, entry, allEntries, onNotify }: ProxyGrpcDecodeCardProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [side, setSide] = useState<"response" | "request">(() => (entry.responseBodyPreview ? "response" : "request"));
  const [protoSource, setProtoSource] = useState("");
  const [messageType, setMessageType] = useState("");
  const [decodeBusy, setDecodeBusy] = useState(false);
  const [decodeRes, setDecodeRes] = useState<GrpcCaptureDecodeResult | null>(null);
  const [cookieBusy, setCookieBusy] = useState<"single" | "all" | null>(null);
  const [cookieRes, setCookieRes] = useState<ProxyCookieSyncResult | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setSide(entry.responseBodyPreview ? "response" : "request");
    setDecodeRes(null);
    setCookieRes(null);
  }, [entry.id, entry.responseBodyPreview]);

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

  const activeBody = side === "response" ? entry.responseBodyPreview : entry.requestBodyPreview;
  const activeHeaders = side === "response" ? entry.responseHeaders : entry.requestHeaders;
  const detectedEncoding = useMemo(
    () => findHeader(activeHeaders, "grpc-encoding") || findHeader(activeHeaders, "content-encoding") || "",
    [activeHeaders]
  );
  const entryCookieHeaders = useMemo(() => countEntryCookieHeaders(entry), [entry]);
  const totalCaptured = allEntries?.length ?? 0;

  const handleDecode = async () => {
    if (decodeBusy) return;
    const bodyBase64 = payloadToBase64(activeBody || "");
    if (!bodyBase64) {
      onNotify?.(tr(dict, "proxyGrpcEmptyBody", "Selected traffic payload is empty"));
      return;
    }
    setDecodeBusy(true);
    try {
      const res = await decodeCapturedGrpcBody({
        bodyBase64,
        contentEncoding: detectedEncoding || null,
        protoSource: protoSource.trim() || null,
        messageType: messageType.trim() || null,
      });
      setDecodeRes(res);
      if (res.ok) onNotify?.(`${tr(dict, "proxyGrpcDecodedOk", "Decoded gRPC frames")}: ${res.frameCount}`);
      else if (res.error) onNotify?.(res.error);
    } catch (err) { onNotify?.(extractErrorMessage(err)); }
    finally { setDecodeBusy(false); }
  };

  const handleCopyJson = () => {
    if (!decodeRes?.prettyJson) return;
    void copyTextToClipboard(decodeRes.prettyJson).then(() => {
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1400);
      onNotify?.(tr(dict, "copied", "Copied"));
    }).catch((err) => onNotify?.(extractErrorMessage(err)));
  };

  const handleSyncCookies = async (scope: "single" | "all") => {
    if (cookieBusy) return;
    const targets = scope === "all" && allEntries && allEntries.length > 0 ? allEntries : [entry];
    setCookieBusy(scope);
    try {
      const res = await syncCookiesFromProxyTraffic(targets);
      setCookieRes(res);
      onNotify?.(res.summary || tr(dict, "proxyCookieSyncDone", "Synced cookies to Cookie Jar"));
    } catch (err) { onNotify?.(extractErrorMessage(err)); }
    finally { setCookieBusy(null); }
  };

  return (
    <div className="space-y-3 text-xs">
      <section className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <Cpu className="w-4 h-4 text-indigo-400" />
            <span>{tr(dict, "proxyGrpcDecoderTitle", "gRPC / Protobuf Binary Frame Decoder")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="flex items-center gap-0.5 bg-slate-950 p-0.5 rounded border border-slate-800 text-[10px]">
              {(["response", "request"] as const).map((s) => (
                <button key={s} type="button" onClick={() => setSide(s)} className={`px-2 py-0.5 rounded font-medium cursor-pointer ${side === s ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                  {s === "response" ? tr(dict, "proxyTabResponse", "Response") : tr(dict, "proxyTabRequest", "Request")}
                </button>
              ))}
            </div>
            <input ref={fileRef} type="file" accept=".proto,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setProtoSource); e.target.value = ""; }} />
            <button type="button" onClick={() => fileRef.current?.click()} className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 text-[11px] cursor-pointer">
              <Upload className="w-3 h-3 text-indigo-400" /><span>{tr(dict, "proxyProtoLoad", "Load .proto")}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
          <label className="sm:col-span-8 space-y-1">
            <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
              <FileCode2 className="w-3 h-3 text-indigo-400" /><span>{tr(dict, "proxyGrpcMsgType", "Message Type (optional)")}</span>
            </span>
            <input value={messageType} onChange={(e) => setMessageType(e.target.value)} placeholder="e.g. UserReply" className={INP} />
          </label>
          <div className="sm:col-span-4 flex items-center justify-end">
            <button type="button" disabled={decodeBusy || !activeBody?.trim()} onClick={() => void handleDecode()} className="w-full sm:w-auto px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer">
              {decodeBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cpu className="w-3.5 h-3.5" />}<span>{tr(dict, "codecDecode", "Decode")}</span>
            </button>
          </div>
        </div>

        <textarea rows={3} value={protoSource} onChange={(e) => setProtoSource(e.target.value)} placeholder={tr(dict, "proxyProtoSchemaPh", "Optional .proto schema (maps field numbers to names)")} className={`${INP} resize-y`} />

        {detectedEncoding && (
          <div className="text-[10px] font-mono text-slate-400">Encoding header: <span className="text-sky-300">{detectedEncoding}</span></div>
        )}

        {decodeRes && (
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap font-mono text-[10px]">
                <span className={`px-1.5 py-0.5 rounded border font-semibold ${decodeRes.compressed ? "border-amber-500/40 bg-amber-950/70 text-amber-300" : "border-slate-700 bg-slate-900 text-slate-300"}`}>
                  {decodeRes.compressed ? tr(dict, "proxyGrpcCompressed", "Compressed") : tr(dict, "proxyGrpcRaw", "Uncompressed")}
                </span>
                <span className="px-1.5 py-0.5 rounded border border-indigo-500/40 bg-indigo-950/70 text-indigo-300 inline-flex items-center gap-1">
                  <Layers className="w-3 h-3" /><span>{decodeRes.frameCount} {tr(dict, "proxyGrpcFrames", "frame(s)")}</span>
                </span>
                <span className="px-1.5 py-0.5 rounded border border-slate-800 bg-slate-900 text-slate-400">{decodeRes.totalBytes} B</span>
              </div>
              <button type="button" disabled={!decodeRes.prettyJson} onClick={handleCopyJson} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-indigo-300 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 text-[10px] cursor-pointer">
                {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copied ? tr(dict, "copied", "Copied") : tr(dict, "copyCode", "Copy JSON")}</span>
              </button>
            </div>

            {decodeRes.warnings.map((w, idx) => (
              <div key={idx} className="text-[11px] text-amber-300 flex items-start gap-1">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" /><span>{w}</span>
              </div>
            ))}

            {decodeRes.error && !decodeRes.ok ? (
              <div className="p-2 rounded border border-rose-500/40 bg-rose-950/50 text-rose-300 font-mono text-[11px] break-all">{decodeRes.error}</div>
            ) : (
              <pre className="p-2 rounded border border-slate-800 bg-slate-900/90 font-mono text-[11px] text-sky-300 max-h-56 overflow-auto whitespace-pre-wrap break-all">
                {decodeRes.prettyJson || tr(dict, "emptyValue", "(empty)")}
              </pre>
            )}
          </div>
        )}
      </section>

      <section className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <Cookie className="w-4 h-4 text-amber-400" />
            <span>{tr(dict, "proxyCookieSyncTitle", "Sync Captured Cookies to Cookie Jar")}</span>
          </div>
          <span className="px-2 py-0.5 rounded-full border border-slate-700 bg-slate-950 font-mono text-[10px] text-slate-400">
            {entryCookieHeaders} {tr(dict, "proxyCookieHeadersCount", "cookie header(s)")}
          </span>
        </div>

        <p className="text-[11px] text-slate-400 leading-relaxed">
          {tr(dict, "proxyCookieSyncDesc", "Extract Set-Cookie and Cookie headers from captured traffic directly into your local Cookie Jar for immediate replay.")}
        </p>

        <div className="flex items-center gap-2 flex-wrap">
          <button type="button" disabled={cookieBusy !== null} onClick={() => void handleSyncCookies("single")} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            {cookieBusy === "single" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cookie className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyCookieSyncCurrent", "Sync Current Entry")}</span>
          </button>
          {totalCaptured > 0 && (
            <button type="button" disabled={cookieBusy !== null} onClick={() => void handleSyncCookies("all")} className="px-3 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-600 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              {cookieBusy === "all" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cookie className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyCookieSyncAll", "Sync All Captured")} ({totalCaptured})</span>
            </button>
          )}
        </div>

        {cookieRes && (
          <div className="p-2.5 rounded-lg border border-emerald-500/35 bg-emerald-950/30 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /><span>{cookieRes.summary}</span>
              </span>
              <span className="font-mono text-[10px] text-slate-300">{cookieRes.extractedCount} / {cookieRes.scannedEntries} req(s)</span>
            </div>
            {cookieRes.cookies.length > 0 && (
              <div className="max-h-32 overflow-auto rounded border border-slate-800 bg-slate-950/90 divide-y divide-slate-800/70 font-mono text-[10px]">
                {cookieRes.cookies.map((c) => (
                  <div key={c.id} className="px-2 py-1 flex items-center justify-between gap-2">
                    <div className="min-w-0 truncate">
                      <span className="text-indigo-300 font-semibold">{c.name}</span>
                      <span className="text-slate-500"> @ {c.domain}{c.path}</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {c.secure && <span className="px-1 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30">Secure</span>}
                      {c.httpOnly && <span className="px-1 rounded bg-sky-950 text-sky-300 border border-sky-500/30">HttpOnly</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
