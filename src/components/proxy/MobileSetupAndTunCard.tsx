import { Check, Copy, Globe, Loader2, Network, RefreshCw, Shield, Smartphone, Terminal, Zap } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import {
  detectTunCapabilities,
  listLocalLanIps,
  probeQuicHandshake,
  provisionSimulatorCert,
} from "../../services/v070Bridge";
import type {
  LanInterfaceInfo,
  QuicHandshakeReport,
  SimulatorCertResult,
  TunDriverCapabilities,
} from "../../types/v070";

export interface MobileSetupAndTunCardProps {
  dict: I18nDict;
  proxyPort: number;
  caCertPath?: string;
  defaultProbeHost?: string;
  onSelectLanIp?: (ip: string) => void;
  onNotify: (msg: string) => void;
}

type MobileOsTab = "ios" | "android" | "harmonyos";
const INP = "px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function MobileSetupAndTunCard({
  dict,
  proxyPort,
  caCertPath = "",
  defaultProbeHost = "cloudflare.com",
  onSelectLanIp,
  onNotify,
}: MobileSetupAndTunCardProps) {
  const [nics, setNics] = useState<LanInterfaceInfo[]>([]);
  const [selectedIp, setSelectedIp] = useState("127.0.0.1");
  const [osTab, setOsTab] = useState<MobileOsTab>("ios");
  const [dryRun, setDryRun] = useState(false);
  const [simRes, setSimRes] = useState<SimulatorCertResult | null>(null);
  const [tunCap, setTunCap] = useState<TunDriverCapabilities | null>(null);
  const [probeHost, setProbeHost] = useState(defaultProbeHost);
  const [probePort, setProbePort] = useState(443);
  const [quicRes, setQuicRes] = useState<QuicHandshakeReport | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const safePort = Number.isFinite(proxyPort) && proxyPort > 0 ? Math.min(65535, Math.floor(proxyPort)) : 8899;

  const refreshEnv = useCallback(async () => {
    setBusy("refresh");
    try {
      const [ips, tun] = await Promise.all([listLocalLanIps(), detectTunCapabilities()]);
      setNics(ips);
      setTunCap(tun);
      const primary = ips.find((x) => x.isPrimary) ?? ips[0];
      if (primary) {
        setSelectedIp(primary.ip);
        onSelectLanIp?.(primary.ip);
      }
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }, [onNotify, onSelectLanIp]);

  useEffect(() => { void refreshEnv(); }, [refreshEnv]);

  const handleSelectIp = (ip: string) => {
    setSelectedIp(ip);
    onSelectLanIp?.(ip);
  };

  const handleCopyEndpoint = async () => {
    try {
      await copyTextToClipboard(`${selectedIp}:${safePort}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* ignore */ }
  };

  const handleProvision = async (target: "ios_simulator" | "android_emulator") => {
    if (busy) return;
    setBusy(target);
    try {
      const res = await provisionSimulatorCert({
        target,
        caCertPath: caCertPath.trim() || "apiforge-ca.pem",
        proxyHost: selectedIp,
        proxyPort: safePort,
        dryRun,
      });
      setSimRes(res);
      onNotify(res.summary || res.error || target);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleProbeQuic = async () => {
    if (busy || !probeHost.trim()) return;
    setBusy("quic");
    try {
      const res = await probeQuicHandshake(probeHost.trim(), Math.max(1, Math.min(65535, Math.floor(probePort) || 443)));
      setQuicRes(res);
      onNotify(res.quicReachable ? `QUIC reachable (${res.rttMs} ms)` : res.error || "QUIC unreachable");
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const certUrl = `http://${selectedIp}:${safePort}/ssl`;
  const wizardSteps: Record<MobileOsTab, string[]> = {
    ios: [
      `Settings → Wi-Fi → (i) → Configure Proxy → Manual: ${selectedIp} : ${safePort}`,
      `Open Safari and visit ${certUrl} to download the Root CA profile.`,
      `Settings → General → VPN & Device Management → Install profile, then Settings → General → About → Certificate Trust Settings → Enable full trust.`,
    ],
    android: [
      `Settings → Wi-Fi → Long-press network → Modify → Proxy: Manual (${selectedIp} : ${safePort}).`,
      `Open browser and visit ${certUrl} to download the CA certificate.`,
      `Settings → Security → Encryption & Credentials → Install a certificate → CA certificate.`,
    ],
    harmonyos: [
      `Settings → WLAN → Current network → Proxy: Manual → Host ${selectedIp}, Port ${safePort}.`,
      `Open Browser and visit ${certUrl} to save the CA certificate file.`,
      `Settings → Privacy & Security → More Settings → Encryption & Credentials → Install from storage → CA certificate.`,
    ],
  };

  return (
    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-4 text-xs xl:col-span-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Smartphone className="w-4 h-4 text-indigo-400" />
          <span>{tr(dict, "proxyMobileTunTitle", "Mobile, Simulator & Native TUN Setup")}</span>
          <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 font-mono text-[10px]">
            {selectedIp}:{safePort}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={() => void handleCopyEndpoint()} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{tr(dict, "copy", "Copy")}</span>
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void refreshEnv()} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
            <RefreshCw className={`w-3 h-3 text-indigo-400 ${busy === "refresh" ? "animate-spin" : ""}`} />
            <span>{tr(dict, "refresh", "Refresh")}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-7 rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
              <Network className="w-3.5 h-3.5 text-sky-400" />
              <span>{tr(dict, "proxyLanNicSelector", "LAN Interface")}</span>
            </span>
            <select value={selectedIp} onChange={(e) => handleSelectIp(e.target.value)} className={`${INP} font-mono`}>
              {nics.length === 0 ? (
                <option value={selectedIp} className="bg-slate-900">{selectedIp}</option>
              ) : (
                nics.map((n) => (
                  <option key={`${n.name}-${n.ip}`} value={n.ip} className="bg-slate-900">
                    {n.ip} ({n.name}{n.isPrimary ? " · primary" : ""})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex items-center gap-1 border-b border-slate-800 pb-1.5">
            {([["ios", "iOS"], ["android", "Android"], ["harmonyos", "HarmonyOS"]] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setOsTab(id)}
                className={`px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer ${
                  osTab === id ? "bg-indigo-950 text-indigo-200 border border-indigo-500/40" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <ol className="space-y-1.5 text-[11px] text-slate-300 list-decimal list-inside">
            {wizardSteps[osTab].map((step, idx) => <li key={idx} className="leading-relaxed">{step}</li>)}
          </ol>

          <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button type="button" disabled={busy !== null} onClick={() => void handleProvision("ios_simulator")} className="px-2.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                {busy === "ios_simulator" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Terminal className="w-3.5 h-3.5" />}
                <span>{tr(dict, "proxySimIosCa", "iOS Simulator CA")}</span>
              </button>
              <button type="button" disabled={busy !== null} onClick={() => void handleProvision("android_emulator")} className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-600 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1 cursor-pointer">
                {busy === "android_emulator" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Terminal className="w-3.5 h-3.5" />}
                <span>{tr(dict, "proxySimAndroidCa", "Android Emulator CA")}</span>
              </button>
            </div>
            <label className="inline-flex items-center gap-1 text-[11px] text-slate-400 cursor-pointer">
              <input type="checkbox" checked={dryRun} onChange={(e) => setDryRun(e.target.checked)} className="accent-indigo-500" />
              <span>{tr(dict, "proxySimDryRun", "Dry Run")}</span>
            </label>
          </div>

          {simRes && (
            <div className="p-2 rounded border border-slate-800 bg-slate-900 font-mono text-[10px] space-y-1">
              <div className={simRes.ok ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>
                [{simRes.target}] {simRes.summary}
              </div>
              <div className="text-slate-400 break-all">$ {simRes.executedCommand}</div>
              {simRes.error && <div className="text-rose-400 break-all">{simRes.error}</div>}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 space-y-3">
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-emerald-400" />
                <span>{tr(dict, "proxyTunDriverCard", "Native TUN Driver")}</span>
              </span>
              {tunCap && (
                <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${
                  tunCap.supported && tunCap.driverPresent
                    ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-300"
                    : "border-amber-500/40 bg-amber-950/60 text-amber-300"
                }`}>
                  {tunCap.driverName} · {tunCap.elevated ? "Admin" : "User"}
                </span>
              )}
            </div>
            {tunCap ? (
              <div className="space-y-1.5 text-[11px]">
                <div className="text-slate-300">{tunCap.summary}</div>
                {tunCap.guidance && <div className="text-amber-300/90 text-[10px]">{tunCap.guidance}</div>}
                {tunCap.helperTools.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap pt-0.5">
                    {tunCap.helperTools.map((tool) => (
                      <span key={tool} className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-slate-400">{tool}</span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="text-slate-500 text-[11px]">{tr(dict, "loading", "Detecting TUN capabilities...")}</div>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2">
            <div className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-violet-400" />
              <span>{tr(dict, "proxyQuicProbeTitle", "HTTP/3 QUIC Probe")}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <input value={probeHost} onChange={(e) => setProbeHost(e.target.value)} placeholder="cloudflare.com" className={`${INP} flex-1 font-mono`} />
              <input type="number" min={1} max={65535} value={probePort} onChange={(e) => setProbePort(Number(e.target.value))} className={`${INP} w-20 font-mono`} />
              <button type="button" disabled={busy !== null || !probeHost.trim()} onClick={() => void handleProbeQuic()} className="px-2.5 py-1.5 rounded-md bg-violet-600 hover:bg-violet-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0">
                {busy === "quic" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                <span>{tr(dict, "proxyProbeBtn", "Probe")}</span>
              </button>
            </div>
            {quicRes && (
              <div className="p-2 rounded border border-slate-800 bg-slate-900 font-mono text-[10px] space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className={quicRes.quicReachable ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>
                    {quicRes.quicReachable ? "QUIC Reachable" : "QUIC Unreachable"}
                  </span>
                  <span className="text-indigo-300">{quicRes.rttMs} ms · {quicRes.wireBytesSent}B / {quicRes.wireBytesReceived}B</span>
                </div>
                {quicRes.supportedVersions.length > 0 && <div className="text-slate-300">Versions: {quicRes.supportedVersions.join(", ")}</div>}
                {quicRes.altSvcH3 && <div className="text-slate-400 truncate">Alt-Svc: {quicRes.altSvcH3}</div>}
                {quicRes.error && <div className="text-rose-400 break-all">{quicRes.error}</div>}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
