import {
  Activity, Check, ChevronDown, ChevronRight, Compass, Copy, Globe, KeyRound, Loader2, Play,
  Send, ShieldAlert, ShieldCheck, ShieldOff, Smartphone, Square,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import {
  http3ProbeEndpoint, proxySslPinningGuide,
  transparentProxyStart, transparentProxyStatus, transparentProxyStop,
} from "../../services/v040Bridge";
import {
  http3SendRequest, launchIsolatedProxyBrowser, proxySetSocksAuth,
} from "../../services/v050Bridge";
import type { Http3ProbeResponse, SslPinningGuide, TransparentProxyStatus } from "../../types/v040";
import type { BrowserLaunchResult, Http3ResponseData } from "../../types/v050";
import { DeviceQaPanel } from "./DeviceQaPanel";
import { LanCompanionSyncPanel } from "./LanCompanionSyncPanel";
import { MobileSetupAndTunCard } from "./MobileSetupAndTunCard";
import { ProxyDnsHostsTab } from "./ProxyDnsHostsTab";
import { RealHttp3Panel } from "./RealHttp3Panel";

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
const H3_METHODS = ["GET", "POST", "HEAD", "PUT", "DELETE"] as const;

export function ProxyAdvancedNetTab({ dict, proxyPort, lanIp, excludeHosts, onAddExcludeHost, onNotify }: ProxyAdvancedNetTabProps) {
  const [tpStatus, setTpStatus] = useState<TransparentProxyStatus | null>(null);
  const [tpPort, setTpPort] = useState(18899);
  const [tpProcs, setTpProcs] = useState("");
  const [tpBusy, setTpBusy] = useState(false);
  const [showScripts, setShowScripts] = useState(false);
  const [h3Url, setH3Url] = useState("https://cloudflare.com");
  const [h3Method, setH3Method] = useState<string>("GET");
  const [h3Body, setH3Body] = useState("");
  const [h3Busy, setH3Busy] = useState<"probe" | "send" | null>(null);
  const [h3Probe, setH3Probe] = useState<Http3ProbeResponse | null>(null);
  const [h3Run, setH3Run] = useState<Http3ResponseData | null>(null);
  const [pinHost, setPinHost] = useState("api.example.com");
  const [pinBusy, setPinBusy] = useState(false);
  const [pinGuide, setPinGuide] = useState<SslPinningGuide | null>(null);
  const [socksUser, setSocksUser] = useState("");
  const [socksPass, setSocksPass] = useState("");
  const [socksActive, setSocksActive] = useState(false);
  const [socksBusy, setSocksBusy] = useState(false);
  const [browserKind, setBrowserKind] = useState("chrome");
  const [browserUrl, setBrowserUrl] = useState("");
  const [browserBusy, setBrowserBusy] = useState(false);
  const [browserRes, setBrowserRes] = useState<BrowserLaunchResult | null>(null);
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
    setH3Busy("probe");
    try { setH3Probe(await http3ProbeEndpoint({ url: h3Url.trim(), timeoutMs: 8000, verifyTls: true })); }
    catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setH3Busy(null); }
  };

  const handleSendH3 = async () => {
    if (h3Busy || !h3Url.trim()) return;
    setH3Busy("send");
    try {
      setH3Run(await http3SendRequest({
        url: h3Url.trim(),
        method: h3Method,
        headers: [],
        body: h3Method === "POST" || h3Method === "PUT" ? h3Body : undefined,
        timeoutMs: 12000,
        verifyTls: true,
      }));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setH3Busy(null); }
  };

  const handleSaveSocks = async (clear: boolean) => {
    if (socksBusy) return;
    setSocksBusy(true);
    try {
      const u = clear ? "" : socksUser.trim();
      const p = clear ? "" : socksPass;
      await proxySetSocksAuth(u, p);
      if (clear) { setSocksUser(""); setSocksPass(""); }
      setSocksActive(Boolean(u));
      onNotify(u ? tr(dict, "proxySocksAuthSaved", "SOCKS5 authentication enabled") : tr(dict, "proxySocksAuthCleared", "SOCKS5 authentication disabled"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setSocksBusy(false); }
  };

  const handleLaunchBrowser = async () => {
    if (browserBusy) return;
    setBrowserBusy(true);
    try {
      const res = await launchIsolatedProxyBrowser({
        proxyPort: safeProxyPort,
        browser: browserKind,
        startUrl: browserUrl.trim(),
        ignoreCertErrors: true,
      });
      setBrowserRes(res);
      onNotify(res.summary || res.error || tr(dict, "proxyBrowserLaunched", "Browser launched"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setBrowserBusy(false); }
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
              {tpBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : tpStatus?.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}<span>{tpStatus?.running ? dict.stopProxy : dict.startProxy}</span>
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
          <div className="flex items-center gap-2 font-semibold text-slate-100"><Globe className="w-4 h-4 text-emerald-400" /><span>{tr(dict, "proxyH3RunnerTitle", "HTTP/3 (QUIC) Prober & Request Runner")}</span></div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <select value={h3Method} onChange={(e) => setH3Method(e.target.value)} aria-label="HTTP/3 Method" className={`${INP} w-22 font-mono text-indigo-300`}>{H3_METHODS.map((m) => <option key={m} value={m} className="bg-slate-900">{m}</option>)}</select>
            <input value={h3Url} onChange={(e) => setH3Url(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleSendH3(); } }} placeholder="https://cloudflare.com" aria-label={tr(dict, "proxyH3UrlLabel", "Target HTTPS URL")} className={`${INP} flex-1 min-w-36 font-mono`} />
            <button type="button" disabled={h3Busy !== null || !h3Url.trim()} onClick={() => void handleProbeH3()} className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/70 hover:bg-emerald-600 text-emerald-200 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1 cursor-pointer">{h3Busy === "probe" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyH3ProbeBtn", "Probe")}</span></button>
            <button type="button" disabled={h3Busy !== null || !h3Url.trim()} onClick={() => void handleSendH3()} className="px-2.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">{h3Busy === "send" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyH3SendBtn", "Send H3")}</span></button>
          </div>
          {(h3Method === "POST" || h3Method === "PUT") && <input value={h3Body} onChange={(e) => setH3Body(e.target.value)} placeholder='{"hello":"http3"}' className={`${INP} w-full font-mono`} />}
          {h3Run && (
            <div className="space-y-2 p-2.5 rounded-lg border border-indigo-500/30 bg-slate-950 font-mono text-[11px]">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className={`px-1.5 py-0.5 rounded border ${h3Run.ok ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-rose-500/40 bg-rose-950 text-rose-300"}`}>{h3Run.status} {h3Run.statusText}</span>
                <span className="px-1.5 py-0.5 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300">Proto: {h3Run.negotiatedProtocol}</span>
                <span className="px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-950 text-amber-300">QUIC RTT: {h3Run.quicRttMs != null ? `${h3Run.quicRttMs} ms` : "--"}</span>
                <span className="px-1.5 py-0.5 rounded border border-sky-500/40 bg-sky-950 text-sky-300">QPACK: {h3Run.h3FrameBytes} B</span>
                <span className="text-slate-400">{h3Run.durationMs} ms</span>
              </div>
              <div className="truncate text-[10px]"><span className="text-slate-500">Alt-Svc:</span> <span className="text-indigo-300">{h3Run.altSvc || "None"}</span></div>
              {h3Run.error ? <div className="text-rose-400 break-all">{h3Run.error}</div> : <pre className="p-2 rounded bg-slate-900 border border-slate-800 text-[10px] text-emerald-300 max-h-24 overflow-auto whitespace-pre-wrap break-all">{h3Run.body || dict.emptyValue}</pre>}
            </div>
          )}
          {h3Probe && (
            <div className="flex items-center gap-1.5 flex-wrap font-mono text-[10px] pt-1">
              <span className={`px-2 py-0.5 rounded border ${h3Probe.supportsH3 ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-400"}`}>H3: {h3Probe.supportsH3 ? "Yes" : "No"}</span>
              <span className={`px-2 py-0.5 rounded border ${h3Probe.quicReachable ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-rose-500/40 bg-rose-950 text-rose-300"}`}>QUIC: {h3Probe.quicReachable ? "OK" : "Blocked"}</span>
              <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300">{h3Probe.quicVersion || "N/A"}</span>
              <span className="text-slate-400 truncate">{h3Probe.altSvc || h3Probe.summary}</span>
            </div>
          )}
        </section>

        <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-slate-100"><KeyRound className="w-4 h-4 text-amber-400" /><span>{tr(dict, "proxySocksAuthTitle", "SOCKS5 Auth Credentials (RFC 1929)")}</span></div>
            <span className={`px-2 py-0.5 rounded border font-mono text-[10px] ${socksActive ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-400"}`}>{socksActive ? tr(dict, "proxySocksActive", "Auth Active") : tr(dict, "proxySocksOpen", "Open")}</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input value={socksUser} onChange={(e) => setSocksUser(e.target.value)} placeholder={tr(dict, "proxySocksUserPh", "Username")} className={`${INP} font-mono`} />
            <input type="password" value={socksPass} onChange={(e) => setSocksPass(e.target.value)} placeholder={tr(dict, "proxySocksPassPh", "Password")} className={`${INP} font-mono`} />
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button type="button" disabled={socksBusy || !socksUser.trim()} onClick={() => void handleSaveSocks(false)} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">{tr(dict, "proxySocksSaveBtn", "Enable Auth")}</button>
            <button type="button" disabled={socksBusy} onClick={() => void handleSaveSocks(true)} className="px-3 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-300 disabled:opacity-40 cursor-pointer">{tr(dict, "proxySocksClearBtn", "Disable Auth")}</button>
          </div>
          <div className="pt-2 border-t border-slate-800 space-y-2">
            <div className="flex items-center gap-2 font-semibold text-slate-100"><Compass className="w-4 h-4 text-sky-400" /><span>{tr(dict, "proxyIsolatedBrowserTitle", "Isolated Proxy Browser Launcher")}</span></div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <select value={browserKind} onChange={(e) => setBrowserKind(e.target.value)} className={`${INP} w-24`}><option value="auto" className="bg-slate-900">Auto</option><option value="chrome" className="bg-slate-900">Chrome</option><option value="edge" className="bg-slate-900">Edge</option><option value="firefox" className="bg-slate-900">Firefox</option></select>
              <input value={browserUrl} onChange={(e) => setBrowserUrl(e.target.value)} placeholder={companionUrl} className={`${INP} flex-1 min-w-36 font-mono`} />
              <button type="button" disabled={browserBusy} onClick={() => void handleLaunchBrowser()} className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">{browserBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Compass className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyLaunchBtn", "Launch")}</span></button>
            </div>
            {browserRes && <div className={`px-2.5 py-1.5 rounded border font-mono text-[10px] ${browserRes.ok ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300" : "border-amber-500/40 bg-amber-950/40 text-amber-300"}`}>{browserRes.summary}{browserRes.pid ? ` (PID ${browserRes.pid})` : ""}</div>}
          </div>
        </section>

        <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-slate-100"><Smartphone className="w-4 h-4 text-indigo-400" /><span>{tr(dict, "proxyMobileCompTitle", "Mobile Companion & SSL Pinning")}</span></div>
          <div className="p-2 rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-between gap-2 font-mono text-[11px]">
            <code className="text-emerald-300 truncate">{companionUrl}</code>
            <button type="button" onClick={() => handleCopy("mobile", companionUrl)} aria-label={dict.copyCode} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 shrink-0 cursor-pointer">{copiedKey === "mobile" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copiedKey === "mobile" ? dict.copied : dict.copyCode}</span></button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            {[tr(dict, "proxyMobFeatCa", "1-Tap Root CA Install"), tr(dict, "proxyMobFeatPac", "Auto-PAC Setup"), tr(dict, "proxyMobFeatFeed", "Live Mobile Traffic Feed"), tr(dict, "proxyMobFeatPing", "MITM Ping Self-Test")].map((feat) => (
              <div key={feat} className="px-2 py-1 rounded-md border border-slate-800 bg-slate-950/60 text-slate-300 inline-flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" /><span className="truncate">{feat}</span></div>
            ))}
          </div>
          <div className="pt-2 border-t border-slate-800 space-y-2">
            <div className="flex items-center gap-2">
              <input value={pinHost} onChange={(e) => setPinHost(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleDiagnosePin(); } }} placeholder="api.example.com" aria-label={tr(dict, "proxyPinHostLabel", "Pinned Hostname")} className={`${INP} flex-1 font-mono`} />
              <button type="button" disabled={pinBusy || !pinHost.trim()} onClick={() => void handleDiagnosePin()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0">{pinBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldAlert className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyPinDiagBtn", "Diagnose Pinning")}</span></button>
            </div>
            {pinGuide && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] text-slate-300">{pinGuide.summary}</span>
                  {onAddExcludeHost && (
                    <button type="button" disabled={alreadyExcluded || !pinPattern} onClick={() => { onAddExcludeHost(pinPattern); onNotify(tr(dict, "proxyPinExcludedToast", "Host added to MITM exclude list")); }} className="px-2 py-1 rounded border border-amber-500/40 bg-amber-950/70 text-amber-200 hover:bg-amber-600 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1 cursor-pointer"><ShieldOff className="w-3 h-3" /><span>{alreadyExcluded ? tr(dict, "proxyPinBypassed", "Bypassed") : tr(dict, "proxyPinBypassBtn", "Bypass Host")}</span></button>
                  )}
                </div>
                <div className="p-2 rounded border border-slate-800 bg-slate-950 text-[10px] text-slate-300"><span className="font-semibold text-indigo-300">iOS ATS: </span>{pinGuide.iosHint}</div>
                <div className="flex items-center gap-2 text-[10px]">
                  <button type="button" onClick={() => handleCopy("pin-android", pinGuide.androidXml)} className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-indigo-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">{copiedKey === "pin-android" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>Android XML</span></button>
                  <button type="button" onClick={() => handleCopy("pin-frida", pinGuide.fridaSnippet)} className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-indigo-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">{copiedKey === "pin-frida" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>Frida Snippet</span></button>
                </div>
              </div>
            )}
          </div>
        </section>

        <DeviceQaPanel dict={dict} proxyPort={safeProxyPort} lanIp={lanIp} onNotify={onNotify} />
        <MobileSetupAndTunCard dict={dict} proxyPort={safeProxyPort} onNotify={onNotify} />
        <RealHttp3Panel dict={dict} onNotify={onNotify} />
        <LanCompanionSyncPanel dict={dict} onNotify={onNotify} />
        <div className="xl:col-span-2">
          <ProxyDnsHostsTab dict={dict} proxyPort={safeProxyPort} onNotify={onNotify} />
        </div>
      </div>
    </div>
  );
}
