import {
  Activity, Check, ChevronDown, ChevronRight, Copy, Globe, Loader2, Play,
  ShieldAlert, ShieldCheck, ShieldOff, Smartphone, Square,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import {
  http3ProbeEndpoint, proxySslPinningGuide,
  transparentProxyStart, transparentProxyStatus, transparentProxyStop,
} from "../../services/v040Bridge";
import type { Http3ProbeResponse, SslPinningGuide, TransparentProxyStatus } from "../../types/v040";

export interface ProxyAdvancedNetTabProps {
  dict: I18nDict;
  proxyPort: number;
  lanIp?: string;
  excludeHosts: string[];
  onAddExcludeHost?: (host: string) => void;
  onNotify: (msg: string) => void;
}

const INP = "px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function ProxyAdvancedNetTab({ dict, proxyPort, lanIp, excludeHosts, onAddExcludeHost, onNotify }: ProxyAdvancedNetTabProps) {
  const [tpStatus, setTpStatus] = useState<TransparentProxyStatus | null>(null);
  const [tpPort, setTpPort] = useState(18899);
  const [tpProcs, setTpProcs] = useState("");
  const [tpBusy, setTpBusy] = useState(false);
  const [showScripts, setShowScripts] = useState(false);
  const [h3Url, setH3Url] = useState("https://cloudflare.com");
  const [h3Busy, setH3Busy] = useState(false);
  const [h3Res, setH3Res] = useState<Http3ProbeResponse | null>(null);
  const [pinHost, setPinHost] = useState("api.example.com");
  const [pinBusy, setPinBusy] = useState(false);
  const [pinGuide, setPinGuide] = useState<SslPinningGuide | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void transparentProxyStatus().then((st) => {
      setTpStatus(st);
      if (st.listenPort > 0) setTpPort(st.listenPort);
      if (st.includeProcesses.length > 0) setTpProcs(st.includeProcesses.join(", "));
    }).catch(() => undefined);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, []);

  useEffect(() => {
    if (!tpStatus?.running) return;
    const id = setInterval(() => { void transparentProxyStatus().then(setTpStatus).catch(() => undefined); }, 3000);
    return () => clearInterval(id);
  }, [tpStatus?.running]);

  const handleCopy = (key: string, text: string) => {
    if (!text) return;
    void copyTextToClipboard(text).then(() => {
      setCopiedKey(key);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiedKey(null), 1500);
      onNotify(dict.copied);
    }).catch((err) => onNotify(extractErrorMessage(err)));
  };

  const handleToggleTp = async () => {
    if (tpBusy) return;
    setTpBusy(true);
    try {
      if (tpStatus?.running) {
        setTpStatus(await transparentProxyStop());
        onNotify(tr(dict, "proxyTpStopped", "Transparent interceptor stopped"));
      } else {
        const procs = tpProcs.split(",").map((s) => s.trim()).filter(Boolean);
        const safePort = Number.isFinite(tpPort) && tpPort >= 1024 ? Math.min(65535, Math.floor(tpPort)) : 18899;
        setTpStatus(await transparentProxyStart({ listenPort: safePort, includeProcesses: procs, excludeHosts, mitmEnabled: true }));
        onNotify(tr(dict, "proxyTpStarted", "Transparent interceptor started"));
      }
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setTpBusy(false); }
  };

  const handleProbeH3 = async () => {
    if (h3Busy || !h3Url.trim()) return;
    setH3Busy(true);
    try { setH3Res(await http3ProbeEndpoint({ url: h3Url.trim(), timeoutMs: 8000, verifyTls: true })); }
    catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setH3Busy(false); }
  };

  const handleDiagnosePin = async () => {
    if (pinBusy || !pinHost.trim()) return;
    setPinBusy(true);
    try { setPinGuide(await proxySslPinningGuide(pinHost.trim())); }
    catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setPinBusy(false); }
  };

  const safeProxyPort = Number.isFinite(proxyPort) && proxyPort > 0 ? Math.min(65535, Math.floor(proxyPort)) : 8899;
  const companionUrl = `http://${lanIp || "127.0.0.1"}:${safeProxyPort}/mobile`;
  const pinPattern = pinGuide?.excludePattern || pinGuide?.host || "";
  const alreadyExcluded = Boolean(pinPattern && excludeHosts.includes(pinPattern));

  return (
    <div className="flex-1 overflow-y-auto p-4 text-xs">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 font-semibold text-slate-100"><Activity className="w-4 h-4 text-indigo-400" /><span>{tr(dict, "proxyTpTitle", "Transparent / TUN Interceptor")}</span></div>
            <div className="flex items-center gap-1.5 font-mono text-[10px]">
              <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300">{tpStatus?.interceptedCount ?? 0} {tr(dict, "proxyTpIntercepted", "intercepted")}</span>
              <span className={`px-2 py-0.5 rounded border ${tpStatus?.elevated ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-amber-500/40 bg-amber-950 text-amber-300"}`}>{tpStatus?.elevated ? tr(dict, "proxyTpElevated", "Elevated") : tr(dict, "proxyTpStandard", "Standard")}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <input type="number" min={1024} max={65535} disabled={Boolean(tpStatus?.running)} value={tpPort} onChange={(e) => setTpPort(Number(e.target.value) || 18899)} aria-label={tr(dict, "proxyTpPort", "Transparent Listen Port")} className={`${INP} w-24 font-mono`} />
            <input value={tpProcs} disabled={Boolean(tpStatus?.running)} onChange={(e) => setTpProcs(e.target.value)} placeholder={tr(dict, "proxyTpProcPh", "Process filter (e.g. curl, node, app)")} aria-label={tr(dict, "proxyTpProcPh", "Process filter")} className={`${INP} flex-1 min-w-40 font-mono`} />
            <button type="button" disabled={tpBusy} onClick={() => void handleToggleTp()} className={`px-3 py-1.5 rounded-md font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer ${tpStatus?.running ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"}`}>
              {tpBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : tpStatus?.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{tpStatus?.running ? dict.stopProxy : dict.startProxy}</span>
            </button>
          </div>
          <div className="rounded-lg border border-slate-800 bg-slate-950/70">
            <button type="button" aria-expanded={showScripts} onClick={() => setShowScripts((v) => !v)} className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-medium text-slate-300 hover:text-indigo-300 cursor-pointer">
              <span className="inline-flex items-center gap-1.5">{showScripts ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyTpScripts", "OS Transparent Route Setup & Teardown Scripts")}</span></span>
              {tpStatus?.platform && <span className="font-mono text-[10px] text-slate-500">{tpStatus.platform}</span>}
            </button>
            {showScripts && (
              <div className="px-3 pb-3 space-y-2 border-t border-slate-800 pt-2">
                {[{ key: "tp-setup", label: tr(dict, "proxyTpSetup", "Route Setup"), code: tpStatus?.routeSetupScript || "" }, { key: "tp-down", label: tr(dict, "proxyTpTeardown", "Route Teardown"), code: tpStatus?.routeTeardownScript || "" }].map((blk) => (
                  <div key={blk.key} className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span className="font-semibold uppercase tracking-wide">{blk.label}</span>
                      <button type="button" disabled={!blk.code} onClick={() => handleCopy(blk.key, blk.code)} className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 disabled:opacity-40 cursor-pointer">{copiedKey === blk.key ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copiedKey === blk.key ? dict.copied : dict.copyCode}</span></button>
                    </div>
                    <pre className="p-2 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-emerald-300 overflow-x-auto whitespace-pre-wrap">{blk.code || "--"}</pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-slate-100"><Globe className="w-4 h-4 text-emerald-400" /><span>{tr(dict, "proxyH3Title", "HTTP/3 (QUIC) Prober")}</span></div>
          <div className="flex items-center gap-2">
            <input value={h3Url} onChange={(e) => setH3Url(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleProbeH3(); } }} placeholder="https://example.com" aria-label={tr(dict, "proxyH3UrlLabel", "Target HTTPS URL")} className={`${INP} flex-1 font-mono`} />
            <button type="button" disabled={h3Busy || !h3Url.trim()} onClick={() => void handleProbeH3()} className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
              {h3Busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyH3ProbeBtn", "Probe")}</span>
            </button>
          </div>
          {h3Res ? (
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 flex-wrap font-mono text-[11px]">
                <span className={`px-2 py-0.5 rounded border ${h3Res.supportsH3 ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-400"}`}>HTTP/3: {h3Res.supportsH3 ? "Supported" : "No"}</span>
                <span className={`px-2 py-0.5 rounded border ${h3Res.quicReachable ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-rose-500/40 bg-rose-950 text-rose-300"}`}>QUIC: {h3Res.quicReachable ? "Reachable" : "Blocked"}</span>
                <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300">Ver: {h3Res.quicVersion || "N/A"}</span>
                <span className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-950 text-amber-300">RTT: {h3Res.quicRttMs != null ? `${h3Res.quicRttMs} ms` : "--"}</span>
              </div>
              <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1">
                <div className="truncate"><span className="text-slate-500">Alt-Svc:</span> <span className="text-indigo-300">{h3Res.altSvc || "None"}</span></div>
                <div className="text-slate-300 font-sans">{h3Res.summary}</div>
                {h3Res.error && <div className="text-rose-400 break-all">{h3Res.error}</div>}
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-lg border border-dashed border-slate-800 text-slate-500 text-center">{tr(dict, "proxyH3Empty", "Probe any HTTPS endpoint to inspect Alt-Svc advertisement, UDP QUIC handshake reachability, and RTT.")}</div>
          )}
        </section>

        <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-slate-100"><Smartphone className="w-4 h-4 text-indigo-400" /><span>{tr(dict, "proxyMobileCompTitle", "Mobile Companion Capture App")}</span></div>
          <p className="text-[11px] text-slate-400 leading-relaxed">{tr(dict, "proxyMobileCompHint", "Open this URL on Android, iOS, or HarmonyOS browsers on the same Wi-Fi for 1-tap Root CA install, PAC auto-config, live traffic feed, and MITM ping verification.")}</p>
          <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-between gap-2 font-mono text-[11px]">
            <code className="text-emerald-300 truncate">{companionUrl}</code>
            <button type="button" onClick={() => handleCopy("mobile", companionUrl)} aria-label={dict.copyCode} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 shrink-0 cursor-pointer">
              {copiedKey === "mobile" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copiedKey === "mobile" ? dict.copied : dict.copyCode}</span>
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            {[tr(dict, "proxyMobFeatCa", "1-Tap Root CA Install"), tr(dict, "proxyMobFeatPac", "Auto-PAC Setup"), tr(dict, "proxyMobFeatFeed", "Live Mobile Traffic Feed"), tr(dict, "proxyMobFeatPing", "MITM Ping Self-Test")].map((feat) => (
              <div key={feat} className="px-2.5 py-1.5 rounded-md border border-slate-800 bg-slate-950/60 text-slate-300 inline-flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" /><span className="truncate">{feat}</span></div>
            ))}
          </div>
          {!lanIp && <div className="text-[11px] text-amber-400">{tr(dict, "proxyMobLanWarn", "Enable LAN capture mode in the Proxy toolbar so mobile devices can reach this host.")}</div>}
        </section>

        <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-slate-100"><ShieldAlert className="w-4 h-4 text-amber-400" /><span>{tr(dict, "proxyPinTitle", "SSL Pinning Diagnostic & Bypass Helper")}</span></div>
          <div className="flex items-center gap-2">
            <input value={pinHost} onChange={(e) => setPinHost(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleDiagnosePin(); } }} placeholder="api.example.com" aria-label={tr(dict, "proxyPinHostLabel", "Pinned Hostname")} className={`${INP} flex-1 font-mono`} />
            <button type="button" disabled={pinBusy || !pinHost.trim()} onClick={() => void handleDiagnosePin()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0">
              {pinBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldAlert className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyPinDiagBtn", "Diagnose")}</span>
            </button>
          </div>
          {pinGuide ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] text-slate-300">{pinGuide.summary}</span>
                {onAddExcludeHost && (
                  <button type="button" disabled={alreadyExcluded || !pinPattern} onClick={() => { onAddExcludeHost(pinPattern); onNotify(tr(dict, "proxyPinExcludedToast", "Host added to MITM exclude list")); }} className="px-2.5 py-1 rounded-md border border-amber-500/40 bg-amber-950/70 text-amber-200 hover:bg-amber-600 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1 cursor-pointer">
                    <ShieldOff className="w-3.5 h-3.5" /><span>{alreadyExcluded ? tr(dict, "proxyPinBypassed", "Bypassed") : tr(dict, "proxyPinBypassBtn", "Bypass Host (Exclude from MITM)")}</span>
                  </button>
                )}
              </div>
              <div className="p-2 rounded-lg border border-slate-800 bg-slate-950 text-[11px] text-slate-300"><span className="font-semibold text-indigo-300">iOS ATS: </span>{pinGuide.iosHint}</div>
              {[{ key: "pin-android", label: "Android network_security_config.xml", code: pinGuide.androidXml }, { key: "pin-frida", label: "Frida Unpinning Snippet", code: pinGuide.fridaSnippet }].map((blk) => (
                <div key={blk.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-slate-400">
                    <span className="font-semibold font-mono">{blk.label}</span>
                    <button type="button" onClick={() => handleCopy(blk.key, blk.code)} className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 cursor-pointer">{copiedKey === blk.key ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copiedKey === blk.key ? dict.copied : dict.copyCode}</span></button>
                  </div>
                  <pre className="p-2 rounded bg-slate-950 border border-slate-800 font-mono text-[10px] text-emerald-300 overflow-x-auto max-h-28 whitespace-pre">{blk.code}</pre>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-4 rounded-lg border border-dashed border-slate-800 text-slate-500 text-center">{tr(dict, "proxyPinEmpty", "Enter a hostname failing HTTPS handshake to generate Android XML, iOS ATS guidance, Frida script, or MITM bypass.")}</div>
          )}
        </section>
      </div>
    </div>
  );
}
