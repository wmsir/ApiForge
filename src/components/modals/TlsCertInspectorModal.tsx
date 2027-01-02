import {
  AlertTriangle, Check, Clock, Copy, Globe, Lock, RefreshCw, ShieldAlert, ShieldCheck, X,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { inspectTlsCertificate } from "../../services/v100Bridge";
import type { TlsCertDetail, TlsInspectResult } from "../../types/v100";

export interface TlsCertInspectorModalProps {
  dict: I18nDict;
  initialUrl?: string;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const INP = "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

function isValidHost(host: string): boolean {
  const h = host.trim();
  return Boolean(h) && h.length <= 253 && !h.includes("{{") && !h.includes("}}") && /^[a-zA-Z0-9._:-]+$/.test(h) && /[a-zA-Z0-9]/.test(h);
}

function parseInitialTarget(raw?: string): { host: string; port: string; nonHttps: boolean } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return { host: "", port: "443", nonHttps: false };
  try {
    const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
    const parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    const scheme = parsed.protocol.toLowerCase();
    const nonHttps = hasScheme && (scheme === "http:" || scheme === "ws:");
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    if (!isValidHost(host)) return { host: "", port: "443", nonHttps };
    const port = parsed.port && !(nonHttps && parsed.port === "80") ? parsed.port : "443";
    return { host, port, nonHttps };
  } catch {
    return { host: "", port: "443", nonHttps: false };
  }
}

function getCertRole(cert: TlsCertDetail, idx: number, total: number, dict: I18nDict): { label: string; cls: string } {
  if (idx === 0) return { label: tr(dict, "tlsInspectRoleLeaf", "Leaf"), cls: "border-indigo-500/40 bg-indigo-950/70 text-indigo-300" };
  if (cert.isCa && (idx === total - 1 || cert.subject === cert.issuer)) {
    return { label: tr(dict, "tlsInspectRoleRoot", "Root CA"), cls: "border-emerald-500/40 bg-emerald-950/70 text-emerald-300" };
  }
  return { label: tr(dict, "tlsInspectRoleIntermediate", "Intermediate"), cls: "border-sky-500/40 bg-slate-800 text-sky-300" };
}

function getExpiryPill(cert: TlsCertDetail, dict: I18nDict): { label: string; cls: string } {
  const d = cert.daysRemaining;
  if (cert.expired || (d !== null && d <= 0)) {
    const suffix = d !== null && d < 0 ? ` (${Math.abs(d)}d)` : "";
    return { label: `${tr(dict, "tlsInspectExpired", "Expired")}${suffix}`, cls: "border-rose-500/40 bg-rose-950/70 text-rose-300" };
  }
  if (d !== null && d <= 30) return { label: `${d}${tr(dict, "tlsInspectDaysLeft", "d left")}`, cls: "border-amber-500/40 bg-amber-950/70 text-amber-300" };
  if (d !== null) return { label: `${d}${tr(dict, "tlsInspectDaysLeft", "d left")}`, cls: "border-emerald-500/40 bg-emerald-950/70 text-emerald-300" };
  return { label: tr(dict, "tlsInspectValidUnknown", "Valid"), cls: "border-slate-700 bg-slate-800 text-slate-300" };
}

export function TlsCertInspectorModal({ dict, initialUrl, onNotify, onClose }: TlsCertInspectorModalProps) {
  const titleId = useId();
  const initialTarget = parseInitialTarget(initialUrl);
  const [host, setHost] = useState(initialTarget.host);
  const [port, setPort] = useState(initialTarget.port);
  const [sni, setSni] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<TlsInspectResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

  const reqSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const backdropDownRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("keydown", onKey);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, [onClose]);

  const runInspect = useCallback(async (targetHost: string, targetPort: string, targetSni: string) => {
    const cleanHost = targetHost.trim();
    if (!isValidHost(cleanHost)) { setResult(null); setError(tr(dict, "tlsInspectInvalidHost", "Enter a valid hostname or IP address.")); return; }
    const parsedPort = targetPort.trim() ? Number(targetPort.trim()) : 443;
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setResult(null); setError(tr(dict, "tlsInspectInvalidPort", "Port must be between 1 and 65535.")); return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await inspectTlsCertificate({ host: cleanHost, port: parsedPort, sni: targetSni.trim() || null });
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      setResult(res);
      if (!res.ok) setError(res.error || tr(dict, "tlsInspectFailed", "TLS certificate inspection failed."));
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      setResult(null);
      setError(extractErrorMessage(err));
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false);
    }
  }, [dict]);

  useEffect(() => {
    const parsed = parseInitialTarget(initialUrl);
    if (isValidHost(parsed.host)) void runInspect(parsed.host, parsed.port, "");
  }, [initialUrl, runInspect]);

  const handleSubmit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    void runInspect(host, port, sni);
  };

  const handleCopyFp = async (idx: number, fp: string) => {
    try {
      await copyTextToClipboard(fp);
      setCopiedIdx(idx);
      onNotify?.(tr(dict, "tlsInspectCopiedFp", "SHA-256 fingerprint copied"));
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => { copyTimerRef.current = null; setCopiedIdx(null); }, 1500);
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const summary = result?.ok
    ? [
        [tr(dict, "tlsInspectVersion", "TLS Version"), result.tlsVersion || "—"],
        [tr(dict, "tlsInspectCipher", "Cipher Suite"), result.cipherSuite || "—"],
        [tr(dict, "tlsInspectAlpn", "ALPN"), result.alpn || "none"],
        [tr(dict, "tlsInspectHandshake", "Handshake"), `${result.handshakeMs} ms`],
        [tr(dict, "tlsInspectChainDepth", "Chain"), `${result.chain.length} ${tr(dict, "tlsInspectCertsUnit", "certs")}`],
      ]
    : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onPointerDown={(e) => { backdropDownRef.current = e.target === e.currentTarget; }}
      onPointerUp={(e) => { if (backdropDownRef.current && e.target === e.currentTarget) onClose(); backdropDownRef.current = false; }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[86vh]">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Lock className="w-4 h-4 text-indigo-400 shrink-0" aria-hidden="true" />
            <h2 id={titleId} className="text-sm font-semibold text-slate-100 truncate">{tr(dict, "tlsInspectTitle", "TLS Certificate Inspector")}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 rounded text-slate-400 hover:text-slate-100 cursor-pointer">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="px-4 py-3 border-b border-slate-800 bg-slate-950/60 space-y-2">
          <div className="grid grid-cols-12 gap-2 items-end">
            <label className="col-span-5 space-y-1">
              <span className="block text-[11px] font-medium text-slate-400">{tr(dict, "tlsInspectHost", "Host")}</span>
              <input type="text" autoFocus value={host} onChange={(e) => setHost(e.target.value)} placeholder="api.example.com" className={INP} />
            </label>
            <label className="col-span-2 space-y-1">
              <span className="block text-[11px] font-medium text-slate-400">{tr(dict, "tlsInspectPort", "Port")}</span>
              <input type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} placeholder="443" className={INP} />
            </label>
            <label className="col-span-3 space-y-1">
              <span className="block text-[11px] font-medium text-slate-400">{tr(dict, "tlsInspectSni", "SNI (Optional)")}</span>
              <input type="text" value={sni} onChange={(e) => setSni(e.target.value)} placeholder={host || "api.example.com"} className={INP} />
            </label>
            <div className="col-span-2">
              <button type="submit" disabled={loading || !host.trim()} className="w-full px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer">
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
                <span>{loading ? tr(dict, "tlsInspectLoading", "Inspecting...") : tr(dict, "tlsInspectBtn", "Inspect TLS")}</span>
              </button>
            </div>
          </div>
          {initialTarget.nonHttps && (
            <div className="text-[11px] text-amber-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{tr(dict, "tlsInspectNonHttpsHint", "Non-HTTPS URL detected; defaulted port to 443 for TLS inspection.")}</span>
            </div>
          )}
        </form>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-3 text-xs">
          {error && (
            <div role="alert" className="p-3 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" aria-hidden="true" />
              <div className="font-mono break-all leading-relaxed">{error}</div>
            </div>
          )}

          {result?.ok && (
            <>
              <div className="flex flex-wrap gap-2">
                {summary.map(([k, v]) => (
                  <div key={k} className="px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-950/80 flex items-center gap-1.5">
                    <span className="text-[10px] uppercase tracking-wide text-slate-400">{k}</span>
                    <span className="font-mono font-semibold text-indigo-400">{v}</span>
                  </div>
                ))}
              </div>

              {result.chain.length === 0 ? (
                <div className="p-3 rounded-lg border border-slate-800 bg-slate-950/60 text-slate-400">
                  {tr(dict, "tlsInspectNoChain", "Handshake succeeded, but no peer certificates were returned.")}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {result.chain.map((cert, idx) => {
                    const role = getCertRole(cert, idx, result.chain.length, dict);
                    const expiry = getExpiryPill(cert, dict);
                    const isCopied = copiedIdx === idx;
                    const fields: Array<[string, string]> = [
                      [tr(dict, "tlsInspectSubject", "Subject"), cert.subject || "—"],
                      [tr(dict, "tlsInspectIssuer", "Issuer"), cert.issuer || "—"],
                      [tr(dict, "tlsInspectValidFrom", "Valid From"), cert.notBefore || "—"],
                      [tr(dict, "tlsInspectValidUntil", "Valid Until"), cert.notAfter || "—"],
                      [tr(dict, "tlsInspectSigAlg", "Signature Algorithm"), cert.signatureAlgorithm || "—"],
                      [tr(dict, "tlsInspectSerial", "Serial Hex"), cert.serialHex || "—"],
                    ];
                    return (
                      <section key={`${cert.serialHex || idx}-${idx}`} className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 min-w-0">
                            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
                            <span className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${role.cls}`}>#{idx + 1} {role.label}</span>
                            <span className="font-mono text-slate-200 truncate" title={cert.subject}>{cert.subject || "—"}</span>
                          </div>
                          <span className={`px-2 py-0.5 rounded-full border text-[11px] font-mono inline-flex items-center gap-1 ${expiry.cls}`}>
                            <Clock className="w-3 h-3" aria-hidden="true" />
                            <span>{expiry.label}</span>
                          </span>
                        </div>

                        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-[11px]">
                          {fields.map(([label, val]) => (
                            <div key={label}>
                              <dt className="text-slate-500">{label}</dt>
                              <dd className="font-mono text-slate-200 break-all">{val}</dd>
                            </div>
                          ))}
                        </dl>

                        {cert.sans.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[11px] text-slate-500 flex items-center gap-1">
                              <Globe className="w-3 h-3" aria-hidden="true" />
                              <span>{tr(dict, "tlsInspectSans", "SANs")} ({cert.sans.length})</span>
                            </div>
                            <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto">
                              {cert.sans.map((san) => (
                                <span key={san} className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-indigo-300">{san}</span>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[10px] text-slate-500 mr-1.5">{tr(dict, "tlsInspectSha256", "SHA-256")}:</span>
                            <code className="text-[10px] font-mono text-slate-300 break-all">{cert.sha256Fingerprint || "—"}</code>
                          </div>
                          {cert.sha256Fingerprint && (
                            <button type="button" onClick={() => void handleCopyFp(idx, cert.sha256Fingerprint)} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-indigo-500/60 text-slate-300 text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer">
                              {isCopied ? <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" /> : <Copy className="w-3 h-3" aria-hidden="true" />}
                              <span>{isCopied ? dict.copied : dict.copyCode}</span>
                            </button>
                          )}
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {!loading && !error && !result && (
            <div className="py-10 text-center text-slate-500">{tr(dict, "tlsInspectEmptyHint", "Enter a hostname and click Inspect TLS to inspect its certificate chain.")}</div>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-slate-800 flex justify-end">
          <button type="button" onClick={onClose} className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 hover:text-slate-100 cursor-pointer">{dict.close}</button>
        </div>
      </div>
    </div>
  );
}
