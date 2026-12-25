import { Copy, Download, Plus, RefreshCw, Save, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { fmt, type I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import type { CaCertInfo, ReverseProxyRule, ReverseProxyRuntimeStatus, UpstreamProxyConfig } from "../../types/api";
import { generateQrSvg } from "../../utils/qrCode";
import { ProxyTerminalEnvCard } from "./ProxyTerminalEnvCard";
import { ProxyUpstreamSection } from "./ProxyUpstreamSection";

export function ProxyReverseTab({
  dict,
  rules,
  statuses,
  onChange,
  onSync,
  onNotify,
}: {
  dict: I18nDict;
  rules: ReverseProxyRule[];
  statuses: ReverseProxyRuntimeStatus[];
  onChange: (next: ReverseProxyRule[]) => void;
  onSync: () => void;
  onNotify: (msg: string) => void;
}) {
  const add = () =>
    onChange([
      {
        id: `rev-${Date.now()}`,
        name: `Reverse #${rules.length + 1}`,
        enabled: true,
        listenPort: 9100 + rules.length,
        targetUrl: "https://httpbin.org",
        rewriteHost: true,
        enableCors: true,
      },
      ...rules,
    ]);
  const upd = (id: string, patch: Partial<ReverseProxyRule>) =>
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-slate-400">{dict.proxyReverseHint}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={add}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.proxyAddRule}</span>
          </button>
          <button
            type="button"
            onClick={onSync}
            className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{dict.proxyApplyRules}</span>
          </button>
        </div>
      </div>

      {rules.length === 0 ? (
        <div className="p-8 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
          {dict.proxyNoRules}
        </div>
      ) : (
        rules.map((r) => {
          const st = statuses.find((s) => s.id === r.id);
          const localUrl = `http://127.0.0.1:${r.listenPort}`;
          return (
            <div key={r.id} className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <input type="checkbox" checked={r.enabled} onChange={(e) => upd(r.id, { enabled: e.target.checked })} className="accent-indigo-500 cursor-pointer" />
                <input value={r.name} onChange={(e) => upd(r.id, { name: e.target.value })} className="w-32 px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100" />
                <span className="text-slate-400 font-mono">127.0.0.1:</span>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={r.listenPort}
                  onChange={(e) => upd(r.id, { listenPort: Number(e.target.value) || 9100 })}
                  className="w-20 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-indigo-300"
                />
                <span className="text-slate-500">→</span>
                <input
                  value={r.targetUrl}
                  onChange={(e) => upd(r.id, { targetUrl: e.target.value })}
                  placeholder="https://api.example.com"
                  className="flex-1 min-w-44 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-emerald-300"
                />
                <label className="inline-flex items-center gap-1 text-[11px] text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={r.enableCors} onChange={(e) => upd(r.id, { enableCors: e.target.checked })} className="accent-indigo-500" />
                  <span>CORS</span>
                </label>
                <button
                  type="button"
                  onClick={() => void copyTextToClipboard(localUrl).then(() => onNotify(dict.copied))}
                  className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  <span>{localUrl}</span>
                </button>
                <button type="button" onClick={() => onChange(rules.filter((x) => x.id !== r.id))} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              {st && (
                <div className="flex items-center gap-2 text-[11px] font-mono">
                  <span className={st.running ? "text-emerald-400" : "text-rose-400"}>
                    {st.running ? `● LIVE :${st.listenPort} (${st.requestCount} reqs)` : `✕ ${st.error ?? "Stopped"}`}
                  </span>
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}

export function ProxyCertAndMobileTab({
  dict,
  caInfo,
  proxyPort,
  lanEnabled,
  upstreamProxy,
  onUpstreamChange,
  onSaveUpstream,
  onInstallCa,
  onRegenerate,
  onNotify,
}: {
  dict: I18nDict;
  caInfo: CaCertInfo | null;
  proxyPort: number;
  lanEnabled: boolean;
  upstreamProxy: UpstreamProxyConfig;
  onUpstreamChange: (next: UpstreamProxyConfig) => void;
  onSaveUpstream: () => void;
  onInstallCa: () => Promise<void>;
  onRegenerate: () => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const qrDataUri = useMemo(() => {
    if (!caInfo) return "";
    const svg = generateQrSvg(caInfo.downloadUrl, 5, 3);
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  }, [caInfo]);

  const handleExportPem = async () => {
    if (!caInfo) return;
    try {
      const saved = await saveTextWithDialog("ApiForge-Root-CA.crt", caInfo.pem);
      if (saved) onNotify(fmt(dict.toastSavedFile, { file: saved }));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  if (!caInfo) {
    return <div className="p-6 text-xs text-slate-500">{dict.loading}</div>;
  }

  const winCmd = `certutil -user -addstore Root "${caInfo.certPath}"`;
  const macCmd = `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "${caInfo.certPath}"`;
  const linuxCmd = `sudo cp "${caInfo.certPath}" /usr/local/share/ca-certificates/apiforge-ca.crt && sudo update-ca-certificates`;

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 font-semibold text-slate-100">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>{dict.proxyCertTitle}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => void onInstallCa()}
              className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{dict.proxyCertInstallBtn}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportPem()}
              className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{dict.proxyCertExport}</span>
            </button>
            <button
              type="button"
              onClick={() => void onRegenerate()}
              className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-amber-500/60 hover:text-amber-300 inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{dict.proxyCertRegen}</span>
            </button>
          </div>
        </div>

        <div className="space-y-1.5 font-mono text-[11px] p-3 rounded-lg bg-slate-950 border border-slate-800">
          <div><span className="text-slate-500">CN:</span> <span className="text-slate-200">{caInfo.commonName}</span></div>
          <div className="break-all"><span className="text-slate-500">SHA-256:</span> <span className="text-emerald-400">{caInfo.sha256Fingerprint}</span></div>
          <div className="break-all"><span className="text-slate-500">Path:</span> <span className="text-slate-300">{caInfo.certPath}</span></div>
        </div>

        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-slate-400">{dict.proxyCertInstallCmds}</div>
          {[
            { label: "Windows", cmd: winCmd },
            { label: "macOS", cmd: macCmd },
            { label: "Linux", cmd: linuxCmd },
          ].map((item) => (
            <div key={item.label} className="p-2 rounded border border-slate-800 bg-slate-950 flex items-center gap-2">
              <span className="w-16 shrink-0 text-[11px] font-semibold text-indigo-400">{item.label}</span>
              <code className="flex-1 font-mono text-[11px] text-slate-300 truncate">{item.cmd}</code>
              <button
                type="button"
                onClick={() => void copyTextToClipboard(item.cmd).then(() => onNotify(dict.copied))}
                className="p-1 text-slate-400 hover:text-indigo-300 cursor-pointer shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3 flex flex-col">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Smartphone className="w-4 h-4 text-indigo-400" />
          <span>{dict.proxyMobileQrTitle}</span>
        </div>
        <p className="text-slate-400 leading-relaxed">{dict.proxyMobileQrHint}</p>

        <div className="flex items-center gap-4 flex-wrap">
          {qrDataUri && (
            <img
              src={qrDataUri}
              alt="CA Download QR Code"
              className="w-40 h-40 rounded-lg border border-slate-700 bg-white p-1.5 shrink-0"
            />
          )}
          <div className="space-y-2 flex-1 min-w-48 font-mono text-[11px]">
            <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950">
              <div className="text-slate-500">Wi-Fi HTTP Proxy</div>
              <div className="text-indigo-300 text-xs font-bold mt-0.5">
                {caInfo.lanIp}:{proxyPort}
              </div>
              {!lanEnabled && (
                <div className="text-amber-400 font-sans text-[11px] mt-1">{dict.proxyLanWarn}</div>
              )}
            </div>
            <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 flex items-center justify-between gap-2">
              <span className="truncate text-emerald-400">{caInfo.downloadUrl}</span>
              <button
                type="button"
                onClick={() => void copyTextToClipboard(caInfo.downloadUrl).then(() => onNotify(dict.copied))}
                className="p-1 text-slate-400 hover:text-indigo-300 cursor-pointer shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
      </div>
      <ProxyTerminalEnvCard dict={dict} proxyPort={proxyPort} caCertPath={caInfo.certPath} onNotify={onNotify} />
      <ProxyUpstreamSection dict={dict} config={upstreamProxy} onChange={onUpstreamChange} onSave={onSaveUpstream} />
    </div>
  );
}
